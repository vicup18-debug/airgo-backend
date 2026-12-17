const express = require('express');
const router = express.Router();
const User = require('../../../models/user');
const Car = require('../../../models/cars');
const DriverProfile = require('../../../models/driverProfile');
const VehiclePartnerProfile = require('../../../models/vehiclePartnerProfile');
const Booking = require('../../../models/booking');
const RideRequest = require('../../../models/rideRequest');
const TripPayment = require('../../../models/tripPayment');
const Message = require('../../../models/message');
const Rating = require('../../../models/rating');
const { authMiddleware, requireAppAccess } = require('../../../middleware/auth');
const { periodStart, dateKey, onlineMinutesToday, payoutSummary, parseLimit } = require('../../../utils/driverMetrics');
const crypto = require('crypto');
const axios = require('axios');
const DriverWalletTransaction = require('../../../models/driverWalletTransaction');
const { saveRegistrationDocument } = require('../../../utils/registrationDocuments');
const { ratingSummary } = require('../../../utils/ratings');
const { mergeVehicleDetails } = require('../../../utils/vehicleDetails');
const { sendPushNotification } = require('../../../utils/firebase');
const { REQUEST_RADIUS_OPTIONS_KM, parseRequestRadius, requestRadiusKm } = require('../../../utils/requestRadius');
const { counterBlockReason, recordCounter } = require('../../../utils/negotiation');
const { hireAssignment, hireSchedule } = require('../../../utils/hireDriver');
const {
    MIN_ONLINE_BALANCE, MIN_TOP_UP, MAX_TOP_UP, COMMISSION_RATE, WALLET_COMMISSION_START,
    walletBalance, bonusBalance, moveBonusToMain, canGoOnline, topUpAmount, applyAvailability, creditTopUp, verifyTopUp, reconcilePendingTopUps, fareOf, commissionFor, walletBlockReason, trackRideLocation
} = require('../../../utils/driverWallet');
// Offers still being negotiated with the passenger are not trips yet.
const NEGOTIATING = ['Pending Partner', 'Pending Client'];

const TOP_UP_CHANNELS = { 'Bank transfer': ['bank_transfer'], 'Debit card': ['card'], USSD: ['ussd'] };

const COMPLETED_STATUSES = ['Completed', 'Trip Ended', 'Completed & Awaiting Disbursement', 'Completed & Disbursed', 'Paid Out'];
const ACTIVE_STATUSES = [
    'Pending Escrow', 'Accepted', 'Paid - Escrow Secured', 'Approved for Disbursement',
    'Paid', 'Confirmed', 'Trip Started', 'Trip Start Pending', 'Trip End Pending'
];

router.use(authMiddleware, requireAppAccess('vehicle', ['driver', 'dispatcher']));

function registeredVehicle(profile) {
    const vehicle = profile?.vehicle;
    if (!vehicle || ![vehicle.make, vehicle.colour, vehicle.plate].some(value => String(value || '').trim())) return null;
    return { make: vehicle.make || '', colour: vehicle.colour || '', plate: vehicle.plate || '' };
}

function driverJson(driver) {
    const value = typeof driver.toObject === 'function' ? driver.toObject() : { ...driver };
    delete value.password;
    delete value.verificationToken;
    delete value.resetPasswordToken;
    delete value.fcmToken;
    return value;
}


async function earningsFor(driverId, start = null) {
    const query = { driverId };
    if (start) query.createdAt = { $gte: start };
    const payments = await TripPayment.find(query).select('tripId driverPayoutAmount payoutStatus paymentStatus createdAt').lean();
    const summary = payoutSummary(payments);
    // Rides on the wallet model are paid to the driver directly; their earnings are the fare
    // less the commission already taken from the wallet.
    const escrowTrips = new Set(payments.map(payment => String(payment.tripId)));
    const from = start && start > WALLET_COMMISSION_START ? start : WALLET_COMMISSION_START;
    const rides = await Booking.find({
        driverId: String(driverId), itemType: 'car', rideRequestId: { $exists: true, $ne: '' },
        status: { $in: COMPLETED_STATUSES }, createdAt: { $gte: from }
    }).select('totalPrice commissionAmount').lean();
    for (const ride of rides) {
        if (escrowTrips.has(String(ride._id))) continue;
        const fare = fareOf(ride);
        const net = Math.max(0, fare - (Number(ride.commissionAmount) || commissionFor(fare)));
        summary.totalEarnings += net;
        summary.paidOut += net;
    }
    return summary;
}

/**
 * A driver's application details live in DriverProfile; a dispatch rider's in VehiclePartnerProfile.
 * Returns whichever this person has (the driver one first).
 */
async function applicationProfileOf(userId) {
    const fields = 'vehicle licenseNumber licenseDocumentUrl identityDocumentUrl vehiclePhotoUrl';
    return (await DriverProfile.findOne({ userId }).select(fields).lean())
        || (await VehiclePartnerProfile.findOne({ userId }).select(fields).lean());
}

const documentsJson = (profile, user) => ({
    licenseNumber: profile?.licenseNumber || '',
    licenseUrl: profile?.licenseDocumentUrl || user.driversLicenseUrl || '',
    identityUrl: profile?.identityDocumentUrl || user.idDocumentUrl || '',
    vehiclePhotoUrl: profile?.vehiclePhotoUrl || user.vehiclePhotoUrl || ''
});

router.get('/me', async (req, res) => {
    try {
        const [vehicle, profile, rating, hire] = await Promise.all([
            Car.findOne({ driverId: String(req.user._id) }).lean(),
            applicationProfileOf(req.user._id),
            ratingSummary(req.user._id),
            hireAssignment(req.user._id)
        ]);
        res.json({
            driver: driverJson(req.user), vehicle, registeredVehicle: registeredVehicle(profile), rating,
            hireDriver: Boolean(hire), owner: hire?.owner || null,
            documents: documentsJson(profile, req.user)
        });
    } catch (error) {
        res.status(500).json({ message: 'Could not load the driver profile.', error: error.message });
    }
});

// Replace the licence, ID document, licence number or the car/bike photo after sign-up.
router.put('/documents', async (req, res) => {
    try {
        const { licenseDataUrl, identityDataUrl, licenseNumber, vehiclePhotoDataUrl } = req.body || {};
        if (!licenseDataUrl && !identityDataUrl && !vehiclePhotoDataUrl && licenseNumber === undefined) {
            return res.status(400).json({ message: 'Send a document or a licence number to update.' });
        }
        const [licenseUrl, identityUrl, vehiclePhotoUrl] = await Promise.all([
            licenseDataUrl ? saveRegistrationDocument(licenseDataUrl, 'driver-license') : null,
            identityDataUrl ? saveRegistrationDocument(identityDataUrl, 'driver-id') : null,
            vehiclePhotoDataUrl ? saveRegistrationDocument(String(vehiclePhotoDataUrl).replace(/\s+/g, ''), 'vehicle-photo') : null
        ]);
        const profileUpdate = {};
        if (licenseUrl) profileUpdate.licenseDocumentUrl = licenseUrl;
        if (identityUrl) profileUpdate.identityDocumentUrl = identityUrl;
        if (vehiclePhotoUrl) profileUpdate.vehiclePhotoUrl = vehiclePhotoUrl;
        if (typeof licenseNumber === 'string') profileUpdate.licenseNumber = licenseNumber.trim().slice(0, 40);
        const userUpdate = {};
        if (licenseUrl) userUpdate.driversLicenseUrl = licenseUrl;
        if (identityUrl) userUpdate.idDocumentUrl = identityUrl;
        if (vehiclePhotoUrl) userUpdate.vehiclePhotoUrl = vehiclePhotoUrl;
        // Drivers keep these in DriverProfile, dispatch riders in VehiclePartnerProfile: update whichever
        // exists (fields a profile doesn't have, like a rider's licence number, are ignored).
        await Promise.all([
            Object.keys(profileUpdate).length ? DriverProfile.updateOne({ userId: req.user._id }, { $set: profileUpdate }) : null,
            Object.keys(profileUpdate).length ? VehiclePartnerProfile.updateOne({ userId: req.user._id }, { $set: profileUpdate }) : null,
            Object.keys(userUpdate).length ? User.updateOne({ _id: req.user._id }, { $set: userUpdate }) : null
        ]);
        const user = await User.findById(req.user._id).select('driversLicenseUrl idDocumentUrl vehiclePhotoUrl').lean();
        res.json({
            message: 'Documents updated.',
            documents: documentsJson(await applicationProfileOf(req.user._id), user || req.user)
        });
    } catch (error) {
        res.status(400).json({ message: error.message || 'Could not update your documents.' });
    }
});

router.get('/vehicle', async (req, res) => {
    try {
        const vehicle = await Car.findOne({ driverId: String(req.user._id) }).lean();
        if (!vehicle) return res.status(404).json({ message: 'No vehicle is assigned to this driver.' });
        res.json(vehicle);
    } catch (error) {
        res.status(500).json({ message: 'Could not load the assigned vehicle.', error: error.message });
    }
});

// Lets a driver or dispatch rider add or correct the make, colour and plate shown to passengers.
router.put('/vehicle-details', async (req, res) => {
    try {
        const profile = await applicationProfileOf(req.user._id);
        if (!profile) return res.status(404).json({ message: 'We could not find your driver profile.' });
        const { vehicle, error } = mergeVehicleDetails(profile.vehicle, req.body);
        if (error) return res.status(400).json({ message: error });
        const update = { $set: { 'vehicle.make': vehicle.make, 'vehicle.colour': vehicle.colour, 'vehicle.plate': vehicle.plate } };
        // Drivers keep this in DriverProfile and dispatch riders in VehiclePartnerProfile: update whichever exists.
        await Promise.all([
            DriverProfile.updateOne({ userId: req.user._id }, update),
            VehiclePartnerProfile.updateOne({ userId: req.user._id }, update)
        ]);
        res.json({ message: 'Vehicle details updated.', registeredVehicle: registeredVehicle({ vehicle }) });
    } catch (error) {
        console.error('[vehicle-details] failed:', error.message);
        res.status(500).json({ message: 'Could not update your vehicle details.' });
    }
});

router.get('/dashboard', async (req, res) => {
    try {
        const now = new Date();
        // Anyone still marked online with a wallet at or below the minimum is switched off here.
        if (req.user.isOnline && !canGoOnline(req.user) && !(await hireAssignment(req.user._id))) {
            applyAvailability(req.user, false, now);
            await User.updateOne({ _id: req.user._id }, {
                $set: { isOnline: false, onlineMinutesToday: req.user.onlineMinutesToday, onlineMinutesDate: req.user.onlineMinutesDate },
                $unset: { onlineSince: 1 }
            });
        }
        const today = periodStart('today', now);
        const driverId = String(req.user._id);
        const [vehicle, profile, rating, tripsToday, activeTrip, earningsToday, earningsAll] = await Promise.all([
            Car.findOne({ driverId }).lean(),
            // Dispatch riders keep their details in VehiclePartnerProfile, so use the same lookup as /me.
            applicationProfileOf(req.user._id),
            ratingSummary(req.user._id),
            Booking.countDocuments({ driverId, itemType: 'car', status: { $in: COMPLETED_STATUSES }, updatedAt: { $gte: today } }),
            Booking.findOne({ driverId, itemType: 'car', status: { $in: ACTIVE_STATUSES }, offerStatus: { $nin: NEGOTIATING } }).sort({ updatedAt: -1 }).lean(),
            earningsFor(req.user._id, today),
            earningsFor(req.user._id)
        ]);
        const hire = await hireAssignment(req.user._id);
        res.json({
            driver: driverJson(req.user), vehicle, registeredVehicle: registeredVehicle(profile), rating,
            hireDriver: Boolean(hire), owner: hire?.owner || null,
            availability: {
                isOnline: req.user.isOnline === true,
                onlineSince: req.user.onlineSince || null,
                onlineMinutesToday: onlineMinutesToday(req.user, now)
            },
            stats: { tripsToday, earningsToday: earningsToday.totalEarnings },
            earnings: earningsAll,
            wallet: { model: 'escrow-earnings', currency: 'NGN', balance: earningsAll.pending },
            driverWallet: {
                currency: 'NGN', balance: walletBalance(req.user), minimumOnlineBalance: MIN_ONLINE_BALANCE,
                commissionRate: COMMISSION_RATE, minimumTopUp: MIN_TOP_UP
            },
            activeTrip
        });
    } catch (error) {
        res.status(500).json({ message: 'Could not load the driver dashboard.', error: error.message });
    }
});

// Car-hire drivers: the car they drive, its owner, and the hires booked on it.
router.get('/hires', async (req, res) => {
    try {
        const hire = await hireAssignment(req.user._id);
        if (!hire) return res.status(404).json({ code: 'NOT_HIRE_DRIVER', message: 'No car-hire vehicle is assigned to you.' });
        // A car-hire driver never takes ride requests, so make sure they are not left online for them.
        if (req.user.isOnline) await User.updateOne({ _id: req.user._id }, { $set: { isOnline: false }, $unset: { onlineSince: 1 } });
        const { car, owner } = hire;
        const schedule = await hireSchedule(car);
        res.json({
            car: {
                id: String(car._id), name: car.name, type: car.type, plate: car.vehicleNumber || '',
                photo: car.image || car.images?.[0] || '', location: car.location || '', approved: car.isApproved === true
            },
            owner,
            ...schedule
        });
    } catch (error) {
        res.status(500).json({ message: 'Could not load your hires.', error: error.message });
    }
});

router.put('/availability', async (req, res) => {
    try {
        if (typeof req.body.isOnline !== 'boolean') return res.status(400).json({ message: 'isOnline must be a boolean.' });
        const now = new Date();
        const driver = await User.findById(req.user._id);
        if (!driver) return res.status(404).json({ message: 'Driver not found.' });
        if (req.body.isOnline && await hireAssignment(driver._id)) {
            return res.status(403).json({
                code: 'HIRE_DRIVER',
                message: 'You drive a car-hire vehicle, so you get hires from the car owner instead of ride requests.'
            });
        }
        if (req.body.isOnline && !canGoOnline(driver)) {
            return res.status(402).json({
                code: 'LOW_WALLET_BALANCE',
                message: `Your wallet balance is too low to go online. Top up at least ₦${MIN_TOP_UP.toLocaleString('en-NG')} to keep working.`,
                balance: walletBalance(driver), minimumOnlineBalance: MIN_ONLINE_BALANCE
            });
        }

        if (req.body.latitude !== undefined || req.body.longitude !== undefined) {
            const latitude = Number(req.body.latitude);
            const longitude = Number(req.body.longitude);
            if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
                return res.status(400).json({ message: 'Valid latitude and longitude are required.' });
            }
            driver.currentLocation = { type: 'Point', coordinates: [longitude, latitude] };
            driver.locationUpdatedAt = now;
        }
        applyAvailability(driver, req.body.isOnline, now);
        await driver.save();
        res.json({
            message: driver.isOnline ? 'Driver is online.' : 'Driver is offline.',
            isOnline: driver.isOnline, onlineSince: driver.onlineSince || null,
            onlineMinutesToday: onlineMinutesToday(driver, now), currentLocation: driver.currentLocation
        });
    } catch (error) {
        res.status(500).json({ message: 'Could not update driver availability.', error: error.message });
    }
});

// The distance from a pickup within which this driver or rider gets new requests and alerts.
router.get('/request-radius', async (req, res) => {
    res.json({ requestRadiusKm: requestRadiusKm(req.user), options: REQUEST_RADIUS_OPTIONS_KM });
});

router.put('/request-radius', async (req, res) => {
    try {
        const km = parseRequestRadius(req.body?.requestRadiusKm);
        if (km === null) return res.status(400).json({ message: 'Choose a distance between 1 and 20 km.' });
        await User.updateOne({ _id: req.user._id }, { $set: { requestRadiusKm: km } });
        res.json({ message: `You'll get requests within ${km} km.`, requestRadiusKm: km, options: REQUEST_RADIUS_OPTIONS_KM });
    } catch (error) {
        res.status(500).json({ message: 'Could not save your request distance.' });
    }
});

router.put('/location', async (req, res) => {
    try {
        const longitude = Number(req.body.longitude);
        const latitude = Number(req.body.latitude);
        if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
            return res.status(400).json({ message: 'Valid latitude and longitude are required.' });
        }
        const currentLocation = { type: 'Point', coordinates: [longitude, latitude] };
        await User.findByIdAndUpdate(req.user._id, { currentLocation, locationUpdatedAt: new Date() });
        trackRideLocation(req.user._id, currentLocation.coordinates).catch(err => console.error('Ride location tracking failed:', err.message));
        res.json({ message: 'Driver location updated.', currentLocation });
    } catch (error) {
        res.status(500).json({ message: 'Could not update driver location.', error: error.message });
    }
});

router.put('/fcm-token', async (req, res) => {
    try {
        if (!req.body.fcmToken || typeof req.body.fcmToken !== 'string') return res.status(400).json({ message: 'FCM token is required.' });
        await User.findByIdAndUpdate(req.user._id, { fcmToken: req.body.fcmToken.trim() });
        res.json({ message: 'Driver push token registered.' });
    } catch (error) {
        res.status(500).json({ message: 'Could not register the push token.', error: error.message });
    }
});

router.delete('/fcm-token', async (req, res) => {
    try {
        await User.findByIdAndUpdate(req.user._id, { $unset: { fcmToken: 1 } });
        res.json({ message: 'Driver push token removed.' });
    } catch (error) {
        res.status(500).json({ message: 'Could not remove the push token.', error: error.message });
    }
});

router.get('/trips/active', async (req, res) => {
    try {
        // The confirmed trip, never a price still being negotiated (that one lives in the Fare offers card).
        const trip = await Booking.findOne({
            driverId: String(req.user._id), itemType: 'car', status: { $in: ACTIVE_STATUSES },
            offerStatus: { $nin: [...NEGOTIATING, 'Rejected'] }
        }).sort({ updatedAt: -1 }).lean();
        // Once a delivery is agreed, the rider needs the package and recipient details to complete it.
        const agreed = trip && !['Pending Partner', 'Pending Client', 'Rejected'].includes(trip.offerStatus);
        // (Deliveries a rider accepted at the customer's price used to be saved as taxi rides, so check the request.)
        if (agreed && trip.rideRequestId) {
            const request = await RideRequest.findById(trip.rideRequestId).select('requestType deliveryDetails').lean().catch(() => null);
            if (request?.requestType === 'delivery') {
                trip.delivery = request.deliveryDetails || {};
                trip.itemId = 'package_delivery';
            }
        }
        res.json({ trip: trip || null });
    } catch (error) {
        res.status(500).json({ message: 'Could not load the active trip.', error: error.message });
    }
});

router.get('/trips', async (req, res) => {
    try {
        const period = req.query.period || 'week';
        let start;
        try { start = periodStart(period); } catch (error) { return res.status(400).json({ message: error.message }); }
        const limit = parseLimit(req.query.limit);
        const query = { driverId: String(req.user._id), itemType: 'car' };
        if (start) query.createdAt = { $gte: start };
        if (req.query.cursor) {
            const cursor = new Date(req.query.cursor);
            if (Number.isNaN(cursor.getTime())) return res.status(400).json({ message: 'cursor must be an ISO date.' });
            query.createdAt = { ...(query.createdAt || {}), $lt: cursor };
        }
        if (req.query.status === 'completed') query.status = { $in: COMPLETED_STATUSES };
        else if (req.query.status === 'active') query.status = { $in: ACTIVE_STATUSES };
        else if (req.query.status === 'cancelled') query.status = 'Cancelled';
        else if (req.query.status && req.query.status !== 'all') return res.status(400).json({ message: 'status must be active, completed, cancelled, or all.' });

        const trips = await Booking.find(query).sort({ createdAt: -1 }).limit(limit + 1).lean();
        const hasMore = trips.length > limit;
        if (hasMore) trips.pop();
        const tripRatings = await Rating.find({
            bookingId: { $in: trips.map(trip => trip._id) }, subjectId: req.user._id
        }).select('bookingId score review').lean();
        const ratingsByBooking = new Map(tripRatings.map(rating => [String(rating.bookingId), rating]));
        const results = trips.map(trip => ({ ...trip, rating: ratingsByBooking.get(String(trip._id)) || null }));
        const nextCursor = hasMore && trips.length ? trips[trips.length - 1].createdAt.toISOString() : null;
        res.json({ trips: results, page: { hasMore, nextCursor, limit } });
    } catch (error) {
        res.status(500).json({ message: 'Could not load trip history.', error: error.message });
    }
});

router.get('/earnings/summary', async (req, res) => {
    try {
        const period = req.query.period || 'week';
        let start;
        try { start = periodStart(period); } catch (error) { return res.status(400).json({ message: error.message }); }
        res.json({ period, from: start, ...(await earningsFor(req.user._id, start)) });
    } catch (error) {
        res.status(500).json({ message: 'Could not load earnings.', error: error.message });
    }
});

router.get('/payouts', async (req, res) => {
    try {
        const limit = parseLimit(req.query.limit);
        const query = { driverId: req.user._id };
        if (req.query.cursor) {
            const cursor = new Date(req.query.cursor);
            if (Number.isNaN(cursor.getTime())) return res.status(400).json({ message: 'cursor must be an ISO date.' });
            query.createdAt = { $lt: cursor };
        }
        const payouts = await TripPayment.find(query).populate('tripId').sort({ createdAt: -1 }).limit(limit + 1).lean();
        const hasMore = payouts.length > limit;
        if (hasMore) payouts.pop();
        const nextCursor = hasMore && payouts.length ? payouts[payouts.length - 1].createdAt.toISOString() : null;
        res.json({ payouts, page: { hasMore, nextCursor, limit } });
    } catch (error) {
        res.status(500).json({ message: 'Could not load payouts.', error: error.message });
    }
});

router.get('/wallet', async (req, res) => {
    try {
        // Pick up any top-up that was paid while the app was closed or the webhook was missed.
        const credited = await reconcilePendingTopUps(req.user._id).catch(() => 0);
        const driver = credited ? await User.findById(req.user._id).lean() : req.user;
        const allPayments = await TripPayment.find({ driverId: req.user._id }).sort({ createdAt: -1 }).lean();
        const summary = payoutSummary(allPayments);
        const [walletTransactions, bonusTransactions, bonusDriver] = await Promise.all([
            DriverWalletTransaction.find({ driverId: req.user._id, status: { $ne: 'pending' }, wallet: { $ne: 'bonus' } })
                .sort({ createdAt: -1 }).limit(20).lean(),
            DriverWalletTransaction.find({ driverId: req.user._id, status: 'success', wallet: 'bonus' })
                .sort({ createdAt: -1 }).limit(20).lean(),
            User.findById(req.user._id).select('driverBonusBalance').lean()
        ]);
        res.json({
            model: 'escrow-earnings', currency: 'NGN', balance: summary.pending, summary,
            transactions: allPayments.slice(0, 20),
            driverWallet: {
                currency: 'NGN', balance: walletBalance(driver), minimumOnlineBalance: MIN_ONLINE_BALANCE,
                commissionRate: COMMISSION_RATE, minimumTopUp: MIN_TOP_UP, transactions: walletTransactions,
                // Bonus money from Airgo, kept apart until the driver moves it to the main wallet.
                bonus: { balance: bonusBalance(bonusDriver), transactions: bonusTransactions }
            }
        });
    } catch (error) {
        res.status(500).json({ message: 'Could not load the driver wallet.', error: error.message });
    }
});

// Moves bonus money into the main wallet (all of it unless an amount is sent).
router.post('/wallet/bonus/move', async (req, res) => {
    try {
        const result = await moveBonusToMain(req.user._id, req.body?.amount);
        res.json({ message: `₦${result.moved.toLocaleString('en-NG')} moved to your main wallet.`, ...result });
    } catch (error) {
        if (error.status) return res.status(error.status).json({ message: error.message });
        console.error('Bonus move error:', error);
        res.status(500).json({ message: 'Could not move your bonus. Try again.' });
    }
});

// Starts a Paystack checkout to add money to the driver's prepaid wallet.
router.post('/wallet/top-up', async (req, res) => {
    try {
        const amount = topUpAmount(req.body.amount);
        if (!amount) {
            return res.status(400).json({ message: `The minimum top-up is ₦${MIN_TOP_UP.toLocaleString('en-NG')}. Enter a whole amount up to ₦${MAX_TOP_UP.toLocaleString('en-NG')}.` });
        }
        const method = req.body.method;
        if (method && !(method in TOP_UP_CHANNELS)) return res.status(400).json({ message: 'Unsupported payment method.' });
        const secret = (process.env.PAYSTACK_SECRET_KEY || '').trim();
        if (!secret) return res.status(503).json({ message: 'Payments are not available right now.' });
        if (!req.user.email) return res.status(400).json({ message: 'Add an email address to your account before topping up.' });

        const reference = `AGD-${req.user._id}-${crypto.randomBytes(5).toString('hex')}`;
        await DriverWalletTransaction.create({
            driverId: req.user._id, type: 'topup', amount, status: 'pending', reference,
            channel: method || '', description: 'Wallet top up'
        });
        const payload = {
            email: req.user.email, amount: String(amount * 100), currency: 'NGN', reference,
            metadata: JSON.stringify({ purpose: 'driver-wallet-topup', driverId: String(req.user._id) })
        };
        if (TOP_UP_CHANNELS[method]) payload.channels = TOP_UP_CHANNELS[method];
        // Paystack returns to our page, which credits the wallet and sends the driver back into the app.
        // Paystack adds ?reference=… to this address.
        payload.callback_url = `https://${req.get('host')}/api/payments/driver-return`;
        const response = await axios.post('https://api.paystack.co/transaction/initialize', payload,
            { headers: { Authorization: `Bearer ${secret}` }, timeout: 10000 });
        const data = response.data?.data;
        if (!response.data?.status || !data?.authorization_url || data.reference !== reference) {
            await DriverWalletTransaction.updateOne({ reference }, { $set: { status: 'failed' } });
            return res.status(502).json({ message: response.data?.message || 'Could not start the payment.' });
        }
        res.status(201).json({ reference, amount, currency: 'NGN', authorizationUrl: data.authorization_url });
    } catch (error) {
        res.status(502).json({ message: 'Could not start the payment.', error: error.response?.data?.message || error.message });
    }
});

// Checks a top-up with Paystack and credits the wallet once it has succeeded.
router.get('/wallet/top-up/:reference', async (req, res) => {
    try {
        const transaction = await DriverWalletTransaction.findOne({ reference: req.params.reference, driverId: req.user._id, type: 'topup' });
        if (!transaction) return res.status(404).json({ message: 'Top up not found.' });
        const checked = await verifyTopUp(transaction.reference);
        if (checked.status === 'amount_mismatch') return res.status(409).json({ message: 'The amount paid does not match this top up.' });
        const driver = await User.findById(req.user._id).lean();
        res.json({
            reference: transaction.reference, amount: transaction.amount,
            status: ['success', 'failed'].includes(checked.status) ? checked.status : 'pending',
            balance: walletBalance(driver), isOnline: driver?.isOnline === true, minimumOnlineBalance: MIN_ONLINE_BALANCE
        });
    } catch (error) {
        res.status(502).json({ message: 'Could not check the payment.', error: error.response?.data?.message || error.message });
    }
});

router.get('/chats', async (req, res) => {
    try {
        const limit = parseLimit(req.query.limit, 20, 50);
        const bookings = await Booking.find({ driverId: String(req.user._id) })
            .select('_id itemName clientName status updatedAt').sort({ updatedAt: -1 }).limit(100).lean();
        const bookingIds = bookings.map(booking => String(booking._id));
        const messages = await Message.find({ bookingId: { $in: bookingIds } }).sort({ createdAt: -1 }).lean();
        const latest = new Map();
        messages.forEach(message => { if (!latest.has(message.bookingId)) latest.set(message.bookingId, message); });
        const conversations = bookings.filter(booking => latest.has(String(booking._id)))
            .map(booking => ({ booking, lastMessage: latest.get(String(booking._id)) })).slice(0, limit);
        res.json({ conversations });
    } catch (error) {
        res.status(500).json({ message: 'Could not load driver conversations.', error: error.message });
    }
});

router.get('/notification-preferences', (req, res) => res.json(req.user.notificationPreferences || {}));

router.put('/notification-preferences', async (req, res) => {
    try {
        const allowed = ['rideRequests', 'tripUpdates', 'chatMessages', 'payouts', 'promotions'];
        const updates = {};
        for (const key of allowed) {
            if (req.body[key] !== undefined) {
                if (typeof req.body[key] !== 'boolean') return res.status(400).json({ message: `${key} must be a boolean.` });
                updates[`notificationPreferences.${key}`] = req.body[key];
            }
        }
        if (!Object.keys(updates).length) return res.status(400).json({ message: 'No notification preferences were provided.' });
        const driver = await User.findByIdAndUpdate(req.user._id, { $set: updates }, { new: true });
        res.json(driver.notificationPreferences);
    } catch (error) {
        res.status(500).json({ message: 'Could not update notification preferences.', error: error.message });
    }
});

// Passenger counter-offers waiting for this driver's answer, plus the driver's own counters
// waiting for the passenger.
router.get('/offers', async (req, res) => {
    try {
        const offers = await Booking.find({
            driverId: String(req.user._id), itemType: 'car', offerStatus: { $in: NEGOTIATING },
            status: { $nin: ['Cancelled', 'Rejected'] }
        }).sort({ updatedAt: -1 }).limit(20).lean();
        res.json({ offers });
    } catch (error) {
        res.status(500).json({ message: 'Could not load offers.', error: error.message });
    }
});

router.put('/bookings/:id/counter-offer', async (req, res) => {
    try {
        const action = req.body.action;
        if (!['accept', 'reject', 'counter'].includes(action)) return res.status(400).json({ message: 'action must be accept, reject, or counter.' });
        const booking = await Booking.findById(req.params.id);
        if (!booking) return res.status(404).json({ message: 'Booking not found.' });
        if (String(booking.driverId) !== String(req.user._id)) return res.status(403).json({ message: 'This booking is assigned to another driver.' });
        // A driver may also cancel their own price while it waits on the customer.
        const cancellingOwnOffer = action === 'reject' && booking.offerStatus === 'Pending Client';
        if (booking.offerStatus !== 'Pending Partner' && !cancellingOwnOffer) return res.status(409).json({ message: 'This booking is not awaiting a driver response.' });
        if (action === 'counter') {
            const limitReason = counterBlockReason(booking, 'driver');
            if (limitReason) return res.status(409).json({ code: 'COUNTER_LIMIT', message: limitReason });
        }

        if (action !== 'reject') {
            const fare = action === 'counter' ? Number(req.body.fare) : fareOf(booking);
            const walletReason = booking.rideRequestId ? walletBlockReason(req.user, fare) : null;
            if (walletReason) return res.status(402).json({ code: 'LOW_WALLET_BALANCE', message: walletReason });
        }
        if (action === 'accept') {
            booking.offerStatus = 'Accepted';
            // Rides are paid to the driver directly, so an agreed fare means the trip is on.
            booking.status = booking.rideRequestId ? 'Accepted' : 'Pending Escrow';
            booking.commissionAmount = commissionFor(fareOf(booking));
            booking.netPayout = fareOf(booking) - booking.commissionAmount;
        } else if (action === 'reject') {
            booking.offerStatus = 'Rejected';
            booking.status = 'Cancelled';
            booking.cancelledBy = 'partner';
            booking.cancelledAt = new Date();
        } else {
            const fare = Number(req.body.fare);
            if (!Number.isFinite(fare) || fare <= 0) return res.status(400).json({ message: 'A valid fare is required.' });
            booking.counterPrice = String(Math.round(fare));
            booking.totalPrice = String(Math.round(fare));
            booking.commissionAmount = Math.round(fare * 0.11);
            booking.netPayout = Math.round(fare) - booking.commissionAmount;
            booking.offerStatus = 'Pending Client';
            recordCounter(booking, 'driver');
        }
        await booking.save();
        const io = req.app.get('io');
        if (io) {
            io.to(`booking_${booking._id}`).emit('booking_updated', booking);
            io.to(String(booking.userId)).emit('booking_updated', booking);
            io.to(String(req.user._id)).emit('booking_updated', booking);
        }
        // Tell the customer straight away, so a rider's final price never sits unseen.
        const isDelivery = booking.itemId === 'package_delivery';
        const who = isDelivery ? 'rider' : 'driver';
        const pushText = {
            accept: [`Your ${who} accepted`, `${booking.driverName || `The ${who}`} accepted ₦${fareOf(booking).toLocaleString('en-NG')}.`],
            reject: cancellingOwnOffer
                ? [`Offer withdrawn`, `${booking.driverName || `The ${who}`} withdrew their price. You can request again.`]
                : [`Your offer was declined`, `${booking.driverName || `The ${who}`} declined your offer. You can request again.`],
            counter: [`New price from your ${who}`, `${booking.driverName || `The ${who}`} offered ₦${fareOf(booking).toLocaleString('en-NG')}. Open Airgo to accept, counter or decline.`]
        }[action];
        sendPushNotification(String(booking.userId), pushText[0], pushText[1], {
            bookingId: String(booking._id), rideRequestId: String(booking.rideRequestId || ''),
            requestType: isDelivery ? 'delivery' : 'ride', type: `driver_counter_${action}`,
            targetApp: 'client', channelId: isDelivery ? 'deliveries' : 'rides'
        }).catch(() => undefined);
        res.json({ message: `Counter-offer ${action}ed.`, booking });
    } catch (error) {
        res.status(500).json({ message: 'Could not respond to the counter-offer.', error: error.message });
    }
});

module.exports = router;
