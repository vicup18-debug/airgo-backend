const crypto = require('crypto');
const PromoCampaign = require('../models/promoCampaign');
const { splitFare } = require('../utils/welcomeOfferMath');

// Airgo welcome offer: a new customer's first rides and deliveries are cheaper (10% off by default,
// capped per trip). Customers pay drivers directly, so the customer pays the driver the reduced price and
// Airgo credits the difference to the driver's wallet after the trip — drivers still earn the full fare.
//
// Guarding against abuse:
//  - App only (the phone's install id is required), once per account, phone number AND phone: new
//    accounts on the same phone or with the same number share the same 3 trips.
//  - Only completed trips count; a cancelled trip gives its slot back and nothing is paid.
//  - The driver is only credited when Drive's location trail shows the trip happened (reached the pickup,
//    started, and got near the drop-off). Anything unusual is held for an admin to approve.
//  - Caps: per trip, customers in total, and an overall budget, all set by the admin.

const KEY = 'welcome';
const DEFAULTS = { enabled: true, percent: 10, maxTrips: 3, windowDays: 30, maxDiscountPerTrip: 1000, maxCustomers: 1000, budget: 0 };
// Statuses that use one of the customer's offer trips.
const COUNTED = ['reserved', 'held', 'credited', 'withheld'];
const SPENT = ['reserved', 'held', 'credited'];
const COMPLETED = ['Completed', 'Trip Ended'];
const NEAR_METRES = 300;
const MIN_TRIP_MS = 2 * 60 * 1000;
const DRIVER_DAILY_LIMIT = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_MS = 60 * 1000;

let cached = null;
async function getCampaign({ fresh = false } = {}) {
    if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.campaign;
    let campaign = await PromoCampaign.findOne({ key: KEY }).lean();
    if (!campaign) {
        try {
            campaign = (await PromoCampaign.create({ key: KEY, ...DEFAULTS, startsAt: new Date() })).toObject();
        } catch (error) {
            if (error?.code !== 11000) throw error;
            campaign = await PromoCampaign.findOne({ key: KEY }).lean();
        }
    }
    cached = { campaign, at: Date.now() };
    return campaign;
}
function forgetCampaign() { cached = null; }

const hash = (value) => value ? crypto.createHash('sha256').update(`airgo-welcome:${value}`).digest('hex').slice(0, 32) : '';
function phoneKey(value) {
    const digits = String(value || '').replace(/\D/g, '');
    const national = digits.startsWith('234') ? digits.slice(3) : digits.startsWith('0') ? digits.slice(1) : digits;
    return /^\d{10}$/.test(national) ? `+234${national}` : '';
}
const cleanDeviceId = (value) => {
    const id = String(value || '').trim();
    return /^[A-Za-z0-9._:-]{6,100}$/.test(id) ? id : '';
};

function offerWindow(user, campaign) {
    const signedUp = user?.createdAt ? new Date(user.createdAt).getTime() : Date.now();
    const start = Math.max(signedUp, new Date(campaign.startsAt || 0).getTime());
    return { start: new Date(start), end: new Date(start + campaign.windowDays * DAY_MS) };
}

/**
 * Can this customer use the offer on their next ride or delivery?
 * Returns { eligible, reason?, percent, maxDiscount, maxTrips, tripsUsed, tripsLeft, expiresAt }.
 */
async function offerStatus(user, deviceId, { now = new Date() } = {}) {
    const Booking = require('../models/booking');
    const campaign = await getCampaign();
    const base = {
        eligible: false, percent: campaign.percent, maxDiscount: campaign.maxDiscountPerTrip,
        maxTrips: campaign.maxTrips, tripsUsed: 0, tripsLeft: 0, expiresAt: null
    };
    if (!campaign.enabled) return { ...base, reason: 'OFFER_ENDED' };
    if (!user || !['client', 'user'].includes(user.role)) return { ...base, reason: 'CUSTOMERS_ONLY' };
    const device = cleanDeviceId(deviceId);
    if (!device) return { ...base, reason: 'APP_ONLY' };

    const window = offerWindow(user, campaign);
    base.expiresAt = window.end;
    const identities = [{ userId: String(user._id) }, { 'welcomeOffer.deviceHash': hash(device) }];
    const phone = phoneKey(user.phoneNumber);
    if (phone) identities.push({ 'welcomeOffer.phoneHash': hash(phone) });
    const tripsUsed = await Booking.countDocuments({ 'welcomeOffer.status': { $in: COUNTED }, $or: identities });
    const tripsLeft = Math.max(0, campaign.maxTrips - tripsUsed);
    const status = { ...base, tripsUsed, tripsLeft };
    if (now > window.end) return { ...status, tripsLeft: 0, reason: 'EXPIRED' };
    if (!tripsLeft) return { ...status, reason: 'USED_UP' };

    // Limits for starting the offer: only checked for someone who has not used it yet.
    if (tripsUsed === 0) {
        if (campaign.maxCustomers > 0) {
            const customers = await Booking.distinct('userId', { 'welcomeOffer.status': { $in: COUNTED } });
            if (customers.length >= campaign.maxCustomers) return { ...status, tripsLeft: 0, reason: 'FULL' };
        }
    }
    if (campaign.budget > 0) {
        const [spent] = await Booking.aggregate([
            { $match: { 'welcomeOffer.status': { $in: SPENT } } },
            { $group: { _id: null, total: { $sum: '$welcomeOffer.discount' } } }
        ]);
        if ((spent?.total || 0) >= campaign.budget) return { ...status, tripsLeft: 0, reason: 'FULL' };
    }
    return { ...status, eligible: true };
}

/** Puts the offer on a ride/delivery booking that is being created, if the customer can use it. Does not save. */
async function attachWelcomeOffer(booking, { deviceId } = {}) {
    try {
        if (!booking?.rideRequestId || booking.itemType !== 'car' || booking.welcomeOffer?.status) return null;
        const User = require('../models/user');
        const user = await User.findById(booking.userId).select('role phoneNumber createdAt').lean();
        const status = await offerStatus(user, deviceId);
        if (!status.eligible) return null;
        const phone = phoneKey(user.phoneNumber);
        const split = splitFare(booking.totalPrice, status.percent, status.maxDiscount);
        booking.welcomeOffer = {
            percent: status.percent,
            maxDiscount: status.maxDiscount,
            tripNumber: status.tripsUsed + 1,
            status: 'reserved',
            discount: split.discount,
            customerPays: split.customerPays,
            deviceHash: hash(cleanDeviceId(deviceId)),
            phoneHash: phone ? hash(phone) : undefined
        };
        return booking.welcomeOffer;
    } catch (error) {
        console.error('Welcome offer check failed:', error.message);
        return null; // the ride goes ahead at the normal price
    }
}

function metresBetween([lon1, lat1], [lon2, lat2]) {
    const rad = Math.PI / 180;
    const h = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 +
        Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
    return 6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}
const validPoint = (point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite) && !(point[0] === 0 && point[1] === 0);

/** Why the driver's credit needs an admin's look, or '' when the trip clearly happened. */
async function holdReason(booking) {
    const Booking = require('../models/booking');
    const User = require('../models/user');
    const trail = await Booking.findById(booking._id)
        .select('reachedPickupAt driverArrivedAt tripStartedAt closestToDropoffMeters pickupCoords dropoffCoords driverId userId updatedAt').lean();
    const ride = trail || booking;
    if (!ride.tripStartedAt) return 'The trip was never started in the app.';
    const endedAt = new Date(ride.updatedAt || Date.now()).getTime();
    if (endedAt - new Date(ride.tripStartedAt).getTime() < MIN_TRIP_MS) return 'The trip was ended less than 2 minutes after it started.';
    if (!ride.reachedPickupAt && !ride.driverArrivedAt) return 'The driver never reached the pickup point.';

    const pickup = validPoint(ride.pickupCoords?.coordinates) ? ride.pickupCoords.coordinates : null;
    const dropoff = validPoint(ride.dropoffCoords?.coordinates) ? ride.dropoffCoords.coordinates : null;
    if (pickup && dropoff && metresBetween(pickup, dropoff) > 2 * NEAR_METRES) {
        let reached = Number.isFinite(ride.closestToDropoffMeters) && ride.closestToDropoffMeters <= NEAR_METRES;
        if (!reached) {
            const driver = await User.findById(ride.driverId).select('currentLocation locationUpdatedAt').lean();
            const here = validPoint(driver?.currentLocation?.coordinates) ? driver.currentLocation.coordinates : null;
            const fresh = driver?.locationUpdatedAt && Date.now() - new Date(driver.locationUpdatedAt).getTime() < 30 * 60 * 1000;
            reached = Boolean(here && fresh && metresBetween(here, dropoff) <= NEAR_METRES);
        }
        if (!reached) return "Drive's location never showed the driver at the drop-off.";
    }

    // The driver booking their own ride with the customer app.
    const [driver, customer] = await Promise.all([
        User.findById(ride.driverId).select('phoneNumber').lean(),
        User.findById(ride.userId).select('phoneNumber').lean()
    ]);
    const driverPhone = phoneKey(driver?.phoneNumber);
    if (driverPhone && driverPhone === phoneKey(customer?.phoneNumber)) return 'The driver and the customer have the same phone number.';

    // Unusual patterns: many offer trips for one driver in a day, or the same customer again.
    const recent = await Booking.countDocuments({
        _id: { $ne: ride._id }, driverId: String(ride.driverId), 'welcomeOffer.status': { $in: ['credited', 'held'] },
        'welcomeOffer.decidedAt': { $gte: new Date(Date.now() - DAY_MS) }
    });
    if (recent >= DRIVER_DAILY_LIMIT) return `The driver already had ${recent} welcome-offer trips in the last 24 hours.`;
    const repeat = await Booking.exists({
        _id: { $ne: ride._id }, driverId: String(ride.driverId), userId: String(ride.userId), 'welcomeOffer.status': { $in: ['credited', 'held'] }
    });
    if (repeat) return 'This driver already had a welcome-offer trip with this customer.';
    return '';
}

/** Pays Airgo's share into the driver's bonus wallet, once (idempotent by reference). */
async function creditDriver(booking, decidedBy = 'auto') {
    const Booking = require('../models/booking');
    const { creditBonus } = require('../utils/driverWallet');
    const amount = Math.round(Number(booking.welcomeOffer?.discount) || 0);
    const route = String(booking.itemName || '').split(': ').slice(1).join(': ').replace(/\s*➔\s*/g, ' to ') || 'trip';
    if (amount > 0) {
        const entry = await creditBonus(booking.driverId, amount, {
            reference: `PROMO-${booking._id}`, description: `Airgo welcome offer · ${route}`,
            createdBy: decidedBy === 'auto' ? '' : decidedBy
        });
        if (entry) {
            const { sendPushNotification } = require('../utils/firebase');
            sendPushNotification(String(booking.driverId), `₦${amount.toLocaleString('en-NG')} added to your bonus wallet`,
                `Airgo paid its welcome-offer share for ${route}. Move it to your main wallet any time from Wallet.`,
                { bookingId: String(booking._id), type: 'welcome_offer_credit', targetApp: 'vehicle', click_action: '/driver' }).catch(() => undefined);
        }
    }
    await Booking.updateOne({ _id: booking._id }, { $set: {
        'welcomeOffer.status': 'credited', 'welcomeOffer.creditedAt': new Date(), 'welcomeOffer.decidedAt': new Date(), 'welcomeOffer.decidedBy': decidedBy
    } });
}

/** After every save of a booking with a reserved offer: release it on cancel, settle it when the trip ends. */
async function syncWelcomeOffer(booking) {
    const Booking = require('../models/booking');
    if (booking.status === 'Cancelled' || booking.offerStatus === 'Rejected') {
        await Booking.updateOne({ _id: booking._id, 'welcomeOffer.status': 'reserved' }, { $set: { 'welcomeOffer.status': 'released', 'welcomeOffer.decidedAt': new Date() } });
        return 'released';
    }
    if (!COMPLETED.includes(booking.status)) return null;
    // Claim it so two saves at once can't both pay.
    const claimed = await Booking.findOneAndUpdate(
        { _id: booking._id, 'welcomeOffer.status': 'reserved' },
        { $set: { 'welcomeOffer.status': 'held', 'welcomeOffer.decidedAt': new Date() } },
        { returnDocument: 'after' }
    ).lean();
    if (!claimed) return null;
    const reason = await holdReason(claimed);
    if (reason) {
        await Booking.updateOne({ _id: booking._id }, { $set: { 'welcomeOffer.note': reason } });
        return 'held';
    }
    await creditDriver(claimed);
    return 'credited';
}

/** Admin decision on a held credit: approve pays the driver, reject keeps the money with Airgo. */
async function decideHeld(bookingId, approve, admin, note = '') {
    const Booking = require('../models/booking');
    const booking = await Booking.findOne({ _id: bookingId, 'welcomeOffer.status': 'held' }).lean();
    if (!booking) return null;
    const by = admin?.email || String(admin?._id || 'admin');
    if (approve) {
        await creditDriver(booking, by);
    } else {
        await Booking.updateOne({ _id: bookingId, 'welcomeOffer.status': 'held' }, { $set: {
            'welcomeOffer.status': 'withheld', 'welcomeOffer.decidedBy': by, 'welcomeOffer.decidedAt': new Date(),
            ...(note ? { 'welcomeOffer.note': String(note).slice(0, 300) } : {})
        } });
    }
    return Booking.findById(bookingId).lean();
}

/** Numbers for the admin page. */
async function campaignStats() {
    const Booking = require('../models/booking');
    const rows = await Booking.aggregate([
        { $match: { 'welcomeOffer.status': { $exists: true } } },
        { $group: { _id: '$welcomeOffer.status', trips: { $sum: 1 }, amount: { $sum: '$welcomeOffer.discount' } } }
    ]);
    const by = Object.fromEntries(rows.map(row => [row._id, { trips: row.trips, amount: row.amount }]));
    const customers = (await Booking.distinct('userId', { 'welcomeOffer.status': { $in: COUNTED } })).length;
    return {
        customers,
        reserved: by.reserved || { trips: 0, amount: 0 },
        held: by.held || { trips: 0, amount: 0 },
        credited: by.credited || { trips: 0, amount: 0 },
        withheld: by.withheld || { trips: 0, amount: 0 },
        released: by.released || { trips: 0, amount: 0 }
    };
}

module.exports = {
    DEFAULTS, KEY, getCampaign, forgetCampaign, offerStatus, attachWelcomeOffer, syncWelcomeOffer, decideHeld, campaignStats,
    cleanDeviceId, phoneKey
};
