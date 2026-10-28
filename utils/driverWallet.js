const { dateKey, onlineMinutesToday } = require('./driverMetrics');

/** Drivers are taken offline once their wallet gets down to this amount. */
const MIN_ONLINE_BALANCE = Number(process.env.DRIVER_MIN_ONLINE_BALANCE) || 300;
/** Smallest top-up a driver can make. */
const MIN_TOP_UP = Number(process.env.DRIVER_MIN_TOP_UP) || 1000;
const MAX_TOP_UP = 1000000;

const walletBalance = (driver) => Math.max(0, Number(driver?.driverWalletBalance) || 0);
const canGoOnline = (driver) => walletBalance(driver) > MIN_ONLINE_BALANCE;

/** Validates a top-up amount in naira; returns the whole-naira amount or null. */
function topUpAmount(value) {
    const amount = Number(value);
    if (!Number.isInteger(amount) || amount < MIN_TOP_UP || amount > MAX_TOP_UP) return null;
    return amount;
}

/** Switches a driver on/offline and keeps the "online today" minutes correct. Does not save. */
function applyAvailability(driver, isOnline, now = new Date()) {
    const todayKey = dateKey(now);
    if (driver.onlineMinutesDate !== todayKey) {
        driver.onlineMinutesToday = 0;
        driver.onlineMinutesDate = todayKey;
    }
    if (driver.isOnline && !isOnline && driver.onlineSince) {
        driver.onlineMinutesToday = onlineMinutesToday(driver, now);
        driver.onlineSince = undefined;
    } else if (!driver.isOnline && isOnline) driver.onlineSince = now;
    driver.isOnline = isOnline;
    return driver;
}

/**
 * Credits a successful Paystack top-up exactly once (status poll and webhook can both call this)
 * and puts the driver online automatically once the balance reaches the minimum.
 * paidKobo is what Paystack says was charged. It must cover the amount the driver chose; it can be
 * higher when Paystack fees are passed on to the payer (common for bank transfers).
 */
async function creditTopUp(reference, paidKobo) {
    const User = require('../models/user');
    const DriverWalletTransaction = require('../models/driverWalletTransaction');
    const pending = await DriverWalletTransaction.findOne({ reference, type: 'topup' });
    if (!pending) return { credited: false, reason: 'not_found' };
    if (pending.status === 'success') return { credited: false, reason: 'already_credited', transaction: pending };
    if (!(Number(paidKobo) >= Math.round(pending.amount * 100))) return { credited: false, reason: 'amount_mismatch' };

    // A confirmed Paystack success wins even if an earlier check marked the top-up failed.
    const claimed = await DriverWalletTransaction.findOneAndUpdate(
        { _id: pending._id, status: { $in: ['pending', 'failed'] } },
        { $set: { status: 'success', completedAt: new Date() } },
        { new: true });
    if (!claimed) return { credited: false, reason: 'already_credited', transaction: pending };

    const driver = await User.findByIdAndUpdate(claimed.driverId,
        { $inc: { driverWalletBalance: claimed.amount } }, { new: true });
    if (!driver) return { credited: false, reason: 'driver_not_found' };
    claimed.balanceAfter = walletBalance(driver);
    await claimed.save();
    if (!driver.isOnline && canGoOnline(driver)) {
        applyAvailability(driver, true);
        await driver.save();
    }
    return { credited: true, transaction: claimed, balance: walletBalance(driver), isOnline: driver.isOnline };
}

// Paystack reports "abandoned" (checkout opened, not paid yet) and "ongoing" while the driver is still
// paying, so only these mean the payment really did not go through.
const FAILED_PAYSTACK_STATUSES = ['failed', 'reversed'];

/**
 * Asks Paystack about one top-up and credits it if it was paid.
 * Returns { status: 'success' | 'failed' | 'pending' | 'amount_mismatch' | 'not_found', paystackStatus?, balance? }.
 */
async function verifyTopUp(reference) {
    const axios = require('axios');
    const DriverWalletTransaction = require('../models/driverWalletTransaction');
    const transaction = await DriverWalletTransaction.findOne({ reference, type: 'topup' });
    if (!transaction) return { status: 'not_found' };
    if (transaction.status === 'success') return { status: 'success' };
    const secret = (process.env.PAYSTACK_SECRET_KEY || '').trim();
    if (!secret) return { status: transaction.status };
    let data;
    try {
        const response = await axios.get(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
            { headers: { Authorization: `Bearer ${secret}` }, timeout: 10000 });
        data = response.data?.data;
    } catch (error) {
        // Paystack answers 400/404 until the driver has actually started paying.
        if (error.response?.status === 400 || error.response?.status === 404) return { status: 'pending' };
        throw error;
    }
    if (data?.status === 'success') {
        const credited = await creditTopUp(reference, data.requested_amount || data.amount);
        if (credited.reason === 'amount_mismatch') return { status: 'amount_mismatch', paystackStatus: data.status };
        return { status: 'success', paystackStatus: data.status, balance: credited.balance };
    }
    if (FAILED_PAYSTACK_STATUSES.includes(data?.status)) {
        await DriverWalletTransaction.updateOne({ _id: transaction._id, status: 'pending' }, { $set: { status: 'failed', completedAt: new Date() } });
        return { status: 'failed', paystackStatus: data.status };
    }
    return { status: 'pending', paystackStatus: data?.status };
}

/** Credits any of the driver's recent top-ups that were paid but never confirmed (app closed, webhook missed). */
async function reconcilePendingTopUps(driverId, { limit = 5, maxAgeHours = 48 } = {}) {
    const DriverWalletTransaction = require('../models/driverWalletTransaction');
    const since = new Date(Date.now() - maxAgeHours * 60 * 60 * 1000);
    const pending = await DriverWalletTransaction.find({ driverId, type: 'topup', status: 'pending', createdAt: { $gte: since } })
        .sort({ createdAt: -1 }).limit(limit).lean();
    let credited = 0;
    for (const transaction of pending) {
        try {
            if ((await verifyTopUp(transaction.reference)).status === 'success') credited += 1;
        } catch (error) {
            console.warn(`Could not check top up ${transaction.reference}:`, error.message);
        }
    }
    return credited;
}

/** Airgo's share of each ride, taken from the driver's wallet when the ride is accepted. */
const COMMISSION_RATE = 0.11;
// Rides created before the wallet went live keep the old escrow arrangement and are never charged.
// Override with DRIVER_WALLET_COMMISSION_START (an ISO date) to move the switch-over.
const WALLET_COMMISSION_START = new Date(process.env.DRIVER_WALLET_COMMISSION_START || '2026-10-05T00:00:00+01:00');
// A ride is "accepted" once it reaches any of these; 'Pending Escrow' is a counter-offer still being agreed.
const CHARGEABLE_STATUSES = new Set([
    'Accepted', 'Paid', 'Paid - Escrow Secured', 'Confirmed', 'Approved for Disbursement',
    'Trip Start Pending', 'Trip Started', 'Trip End Pending', 'Trip Ended', 'Completed',
    'Completed & Awaiting Disbursement', 'Completed & Disbursed', 'Paid Out'
]);

const fareOf = (booking) => Math.round(Number(String(booking?.totalPrice ?? '').replace(/[^0-9.]/g, '')) || 0);
const commissionFor = (fare) => Math.round(Math.max(0, Number(fare) || 0) * COMMISSION_RATE);
const rideCommission = (booking) => Number(booking.commissionAmount) > 0 ? Math.round(booking.commissionAmount) : commissionFor(fareOf(booking));

function isWalletRide(booking) {
    if (!booking || booking.itemType !== 'car' || !booking.rideRequestId || !booking.driverId) return false;
    const created = booking.createdAt ? new Date(booking.createdAt) : new Date();
    return created >= WALLET_COMMISSION_START;
}

function routeLabel(booking) {
    const route = String(booking.itemName || '').split(': ').slice(1).join(': ') || 'ride';
    return route.replace(/\s*➔\s*/g, ' to ');
}

/** Why a driver may not bid on / accept a ride at this fare, or null if their wallet covers it. */
function walletBlockReason(driver, fare) {
    const balance = walletBalance(driver);
    const commission = commissionFor(fare);
    if (canGoOnline(driver) && balance >= commission) return null;
    const topUp = Math.max(MIN_TOP_UP, commission - balance);
    return `Your wallet balance is too low to take this trip. Top up at least ₦${topUp.toLocaleString('en-NG')} to keep working.`;
}

async function moveBalance(driverId, change) {
    const User = require('../models/user');
    const driver = await User.findByIdAndUpdate(driverId, { $inc: { driverWalletBalance: change } }, { new: true });
    if (driver && driver.isOnline && !canGoOnline(driver)) {
        applyAvailability(driver, false);
        await driver.save();
    }
    return driver;
}

/** Records a wallet entry once per reference; returns null if it already exists. */
async function recordOnce(fields) {
    const DriverWalletTransaction = require('../models/driverWalletTransaction');
    try {
        return await DriverWalletTransaction.create({ ...fields, status: 'success', completedAt: new Date() });
    } catch (error) {
        if (error && error.code === 11000) return null;
        throw error;
    }
}

/** Takes Airgo's commission from the driver's wallet once per accepted ride. */
async function chargeRideCommission(booking) {
    const amount = rideCommission(booking);
    if (!isWalletRide(booking) || amount <= 0) return null;
    const entry = await recordOnce({
        driverId: booking.driverId, type: 'debit', amount, reference: `COM-${booking._id}`,
        description: `Commission · ${routeLabel(booking)}`
    });
    if (!entry) return null;
    const driver = await moveBalance(booking.driverId, -amount);
    entry.balanceAfter = walletBalance(driver);
    await entry.save();
    return entry;
}

// Rides are paid in cash or by transfer straight to the driver, so a cancellation alone does not prove the
// trip never happened. The commission taken at acceptance is refunded only in two cases:
//  1. Change of mind: the customer (or Airgo) cancels within 10 minutes of acceptance, before the driver
//     has marked arrival.
//  2. At the pickup: the driver has marked arrival and was still at the pickup when the ride was
//     cancelled, by either side. A driver cancelling (no-show) must have waited at least 5 minutes.
// Even then it is kept if Drive showed the driver at the drop-off after reaching the pickup, and a driver
// gets at most 3 automatic refunds in 7 days. Everything else keeps the commission; an admin can still
// credit a genuine case back from Driver wallets.
const CHANGE_OF_MIND_MS = 10 * 60 * 1000;
const NO_SHOW_WAIT_MS = 5 * 60 * 1000;
const NEAR_METRES = 300;
const MAX_REFUNDS_PER_WEEK = 3;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
// The last location must have been sent around or after arrival to count as "still at the pickup".
// (Drive only sends a location when the phone moves, so a driver waiting in place sends nothing new.)
const ARRIVAL_LOCATION_SLACK_MS = 5 * 60 * 1000;

const validPoint = (point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite) && !(point[0] === 0 && point[1] === 0);

function metresBetween([lon1, lat1], [lon2, lat2]) {
    const rad = Math.PI / 180;
    const h = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 +
        Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
    return 6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const pointsOf = (booking) => ({
    pickup: validPoint(booking.pickupCoords?.coordinates) ? booking.pickupCoords.coordinates : null,
    dropoff: validPoint(booking.dropoffCoords?.coordinates) ? booking.dropoffCoords.coordinates : null
});
// Pickup and drop-off far enough apart that "at the drop-off" can't just mean "still at the pickup".
const separated = ({ pickup, dropoff }) => Boolean(pickup && dropoff && metresBetween(pickup, dropoff) > 2 * NEAR_METRES);

/**
 * Called with each location Drive sends: remembers when the driver first reached the pickup of each ride
 * in progress, and how close they have come to its drop-off since then.
 */
async function trackRideLocation(driverId, coordinates, at = new Date()) {
    if (!validPoint(coordinates)) return;
    const Booking = require('../models/booking');
    const rides = await Booking.find({
        driverId: String(driverId), itemType: 'car', rideRequestId: { $exists: true, $nin: [null, ''] },
        status: { $in: ['Accepted', 'Confirmed', 'Trip Start Pending', 'Trip Started', 'Trip End Pending'] }
    }).select('pickupCoords dropoffCoords reachedPickupAt driverArrivedAt closestToDropoffMeters').lean();
    for (const ride of rides) {
        const points = pointsOf(ride);
        const update = {};
        if (!ride.reachedPickupAt && points.pickup && metresBetween(coordinates, points.pickup) <= NEAR_METRES) {
            update.$set = { reachedPickupAt: at };
        }
        const pickedUp = ride.reachedPickupAt || ride.driverArrivedAt || update.$set;
        if (pickedUp && separated(points)) {
            update.$min = { closestToDropoffMeters: Math.round(metresBetween(coordinates, points.dropoff)) };
        }
        if (Object.keys(update).length) await Booking.updateOne({ _id: ride._id }, update);
    }
}

/** Why Airgo keeps the commission on a cancelled ride, or null to refund it (rules above). */
async function refundWithheldReason(booking, charge) {
    if (booking.tripStartedAt) return 'The trip had already started.';
    const User = require('../models/user');
    const Booking = require('../models/booking');
    const DriverWalletTransaction = require('../models/driverWalletTransaction');
    // Re-read the trail recorded from Drive's location updates (the saved copy may predate them).
    const trail = await Booking.findById(booking._id).select('reachedPickupAt closestToDropoffMeters').lean().catch(() => null);
    const reachedPickupAt = trail?.reachedPickupAt || booking.reachedPickupAt;
    const closestToDropoff = trail?.closestToDropoffMeters ?? booking.closestToDropoffMeters;
    const driver = await User.findById(booking.driverId).select('currentLocation locationUpdatedAt').lean();
    const here = validPoint(driver?.currentLocation?.coordinates) ? driver.currentLocation.coordinates : null;
    const hereAt = driver?.locationUpdatedAt ? new Date(driver.locationUpdatedAt).getTime() : 0;
    const points = pointsOf(booking);
    const cancelledAt = new Date(booking.cancelledAt || booking.updatedAt || Date.now()).getTime();
    const arrivedAt = booking.driverArrivedAt ? new Date(booking.driverArrivedAt).getTime() : null;

    // The driver went from the pickup to the drop-off: the trip happened, whoever pressed cancel.
    const atDropoffNow = here && separated(points) && (reachedPickupAt || arrivedAt) && hereAt >= cancelledAt - 15 * 60 * 1000 &&
        metresBetween(here, points.dropoff) <= NEAR_METRES;
    if ((Number.isFinite(closestToDropoff) && closestToDropoff <= NEAR_METRES) || atDropoffNow) {
        return 'The driver reached the drop-off after picking up, so the trip took place.';
    }

    let refundable;
    if (arrivedAt) {
        const stillAtPickup = here && points.pickup && hereAt >= arrivedAt - ARRIVAL_LOCATION_SLACK_MS &&
            metresBetween(here, points.pickup) <= NEAR_METRES;
        if (!stillAtPickup) return 'The driver was no longer at the pickup when the trip was cancelled.';
        if (booking.cancelledBy === 'partner' && cancelledAt - arrivedAt < NO_SHOW_WAIT_MS) {
            return 'The driver cancelled less than 5 minutes after arriving at the pickup.';
        }
        refundable = true;
    } else {
        if (booking.cancelledBy === 'partner') return 'The driver cancelled the trip after accepting it.';
        const acceptedAt = new Date(charge?.completedAt || charge?.createdAt || cancelledAt).getTime();
        if (cancelledAt - acceptedAt > CHANGE_OF_MIND_MS) {
            return 'The trip was cancelled more than 10 minutes after the driver accepted it, before they arrived.';
        }
        refundable = true;
    }

    if (refundable && charge?.driverId) {
        const recent = await DriverWalletTransaction.countDocuments({
            driverId: charge.driverId, type: 'refund', reference: /^REF-/, createdAt: { $gte: new Date(Date.now() - WEEK_MS) }
        });
        if (recent >= MAX_REFUNDS_PER_WEEK) {
            return 'You have already had 3 cancellation refunds in the last 7 days. Contact Airgo support if this one should be refunded.';
        }
    }
    return null;
}

/** Gives the commission back when a ride it was taken for is cancelled (see refundWithheldReason). */
async function refundRideCommission(booking) {
    const DriverWalletTransaction = require('../models/driverWalletTransaction');
    const charge = await DriverWalletTransaction.findOne({ reference: `COM-${booking._id}`, status: 'success' });
    if (!charge) return null;
    if (await DriverWalletTransaction.exists({ reference: `REF-${booking._id}` })) return null;
    const withheld = await refundWithheldReason(booking, charge);
    if (withheld) {
        if (booking.commissionRefundWithheld !== withheld) {
            const Booking = require('../models/booking');
            await Booking.updateOne({ _id: booking._id }, { $set: { commissionRefundWithheld: withheld } });
            const { sendPushNotification } = require('./firebase');
            sendPushNotification(String(charge.driverId), 'Commission not refunded',
                `${withheld} The ₦${Number(charge.amount).toLocaleString('en-NG')} commission for ${routeLabel(booking)} stays with Airgo. Contact support if this is wrong.`,
                { bookingId: String(booking._id), type: 'commission_withheld', targetApp: 'vehicle', click_action: '/driver' }).catch(() => undefined);
        }
        return null;
    }
    const entry = await recordOnce({
        driverId: charge.driverId, type: 'refund', amount: charge.amount, reference: `REF-${booking._id}`,
        description: `Refund · cancelled ${routeLabel(booking)}`
    });
    if (!entry) return null;
    const driver = await moveBalance(charge.driverId, charge.amount);
    entry.balanceAfter = walletBalance(driver);
    await entry.save();
    return entry;
}

/**
 * Manual credit (positive amount) or debit (negative) by an Airgo admin, e.g. after a complaint.
 * Puts the driver online automatically when a credit lifts them above the minimum.
 */
async function adjustBalance(driverId, amount, reason, adminEmail) {
    const crypto = require('crypto');
    const value = Math.round(Number(amount));
    if (!Number.isFinite(value) || value === 0) throw new Error('Enter an amount other than zero.');
    const entry = await recordOnce({
        driverId, type: 'adjustment', amount: value, reference: `ADJ-${driverId}-${crypto.randomBytes(5).toString('hex')}`,
        description: `${value > 0 ? 'Credit' : 'Debit'} by Airgo · ${String(reason || 'Manual adjustment').slice(0, 120)}`,
        createdBy: adminEmail || ''
    });
    const driver = await moveBalance(driverId, value);
    if (!driver) throw new Error('Driver not found.');
    if (value > 0 && !driver.isOnline && canGoOnline(driver)) {
        applyAvailability(driver, true);
        await driver.save();
    }
    entry.balanceAfter = walletBalance(driver);
    await entry.save();
    return { entry, balance: walletBalance(driver), isOnline: driver.isOnline };
}

const bonusBalance = (driver) => Math.max(0, Number(driver?.driverBonusBalance) || 0);

/**
 * Adds an Airgo bonus (e.g. the welcome-offer share of a fare) to the driver's bonus wallet, once per reference.
 * Returns the ledger entry, or null when this reference was already paid.
 */
async function creditBonus(driverId, amount, { reference, description, createdBy = '' }) {
    const User = require('../models/user');
    const value = Math.round(Number(amount));
    if (!Number.isFinite(value) || value <= 0) return null;
    const entry = await recordOnce({ driverId, wallet: 'bonus', type: 'bonus', amount: value, reference, description, createdBy });
    if (!entry) return null;
    const driver = await User.findByIdAndUpdate(driverId, { $inc: { driverBonusBalance: value } }, { new: true });
    entry.balanceAfter = bonusBalance(driver);
    await entry.save();
    return entry;
}

/**
 * Moves money from the bonus wallet to the main wallet (all of it when no amount is given).
 * Puts the driver back online when the move lifts the main wallet above the minimum.
 */
async function moveBonusToMain(driverId, amount) {
    const crypto = require('crypto');
    const User = require('../models/user');
    const current = await User.findById(driverId).select('driverBonusBalance').lean();
    const available = bonusBalance(current);
    const value = amount === undefined || amount === null || amount === '' ? available : Math.round(Number(amount));
    if (!available) throw Object.assign(new Error('Your bonus wallet is empty.'), { status: 400 });
    if (!Number.isInteger(value) || value <= 0) throw Object.assign(new Error('Enter an amount to move.'), { status: 400 });
    if (value > available) throw Object.assign(new Error(`You can move up to ₦${available.toLocaleString('en-NG')}.`), { status: 400 });
    // One update on the driver, so the money can't be moved twice or lost half way.
    const driver = await User.findOneAndUpdate(
        { _id: driverId, driverBonusBalance: { $gte: value } },
        { $inc: { driverBonusBalance: -value, driverWalletBalance: value } },
        { new: true });
    if (!driver) throw Object.assign(new Error('Your bonus balance changed. Pull down to refresh and try again.'), { status: 409 });
    const id = crypto.randomBytes(5).toString('hex');
    await recordOnce({ driverId, wallet: 'bonus', type: 'transfer', amount: value, reference: `MOVE-${id}-OUT`,
        description: 'Moved to main wallet', balanceAfter: bonusBalance(driver) });
    await recordOnce({ driverId, wallet: 'main', type: 'transfer', amount: value, reference: `MOVE-${id}-IN`,
        description: 'Moved from bonus wallet', balanceAfter: walletBalance(driver) });
    if (!driver.isOnline && canGoOnline(driver)) {
        applyAvailability(driver, true);
        await driver.save();
    }
    return { moved: value, balance: walletBalance(driver), bonusBalance: bonusBalance(driver), isOnline: driver.isOnline };
}

/** Called after every booking save: charges on acceptance, refunds on cancellation. */
async function syncRideCommission(booking) {
    if (!isWalletRide(booking)) return null;
    if (booking.status === 'Cancelled') return refundRideCommission(booking);
    if (CHARGEABLE_STATUSES.has(booking.status)) return chargeRideCommission(booking);
    return null;
}

module.exports = {
    MIN_ONLINE_BALANCE, MIN_TOP_UP, MAX_TOP_UP, COMMISSION_RATE, WALLET_COMMISSION_START,
    walletBalance, bonusBalance, creditBonus, moveBonusToMain, canGoOnline, topUpAmount, applyAvailability, creditTopUp, verifyTopUp, reconcilePendingTopUps,
    fareOf, commissionFor, isWalletRide, walletBlockReason, adjustBalance, chargeRideCommission, refundRideCommission, syncRideCommission,
    refundWithheldReason, trackRideLocation
};
