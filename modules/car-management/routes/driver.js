const express = require('express');
const router = express.Router();
const User = require('../../../models/user');
const Car = require('../../../models/cars');
const DriverProfile = require('../../../models/driverProfile');
const Booking = require('../../../models/booking');
const TripPayment = require('../../../models/tripPayment');
const Message = require('../../../models/message');
const Rating = require('../../../models/rating');
const { authMiddleware, requireAppAccess } = require('../../../middleware/auth');
const { periodStart, dateKey, onlineMinutesToday, payoutSummary, parseLimit } = require('../../../utils/driverMetrics');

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

async function ratingSummary(driverId) {
    const [summary] = await Rating.aggregate([
        { $match: { subjectId: driverId } },
        { $group: { _id: null, average: { $avg: '$score' }, count: { $sum: 1 } } }
    ]);
    return { average: summary ? Number(summary.average.toFixed(1)) : null, count: summary?.count || 0 };
}

async function earningsFor(driverId, start = null) {
    const query = { driverId };
    if (start) query.createdAt = { $gte: start };
    const payments = await TripPayment.find(query).select('driverPayoutAmount payoutStatus paymentStatus createdAt').lean();
    return payoutSummary(payments);
}

router.get('/me', async (req, res) => {
    try {
        const [vehicle, profile, rating] = await Promise.all([
            Car.findOne({ driverId: String(req.user._id) }).lean(),
            DriverProfile.findOne({ userId: req.user._id }).select('vehicle').lean(),
            ratingSummary(req.user._id)
        ]);
        res.json({ driver: driverJson(req.user), vehicle, registeredVehicle: registeredVehicle(profile), rating });
    } catch (error) {
        res.status(500).json({ message: 'Could not load the driver profile.', error: error.message });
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

router.get('/dashboard', async (req, res) => {
    try {
        const now = new Date();
        const today = periodStart('today', now);
        const driverId = String(req.user._id);
        const [vehicle, profile, rating, tripsToday, activeTrip, earningsToday, earningsAll] = await Promise.all([
            Car.findOne({ driverId }).lean(),
            DriverProfile.findOne({ userId: req.user._id }).select('vehicle').lean(),
            ratingSummary(req.user._id),
            Booking.countDocuments({ driverId, itemType: 'car', status: { $in: COMPLETED_STATUSES }, updatedAt: { $gte: today } }),
            Booking.findOne({ driverId, itemType: 'car', status: { $in: ACTIVE_STATUSES } }).sort({ updatedAt: -1 }).lean(),
            earningsFor(req.user._id, today),
            earningsFor(req.user._id)
        ]);
        res.json({
            driver: driverJson(req.user), vehicle, registeredVehicle: registeredVehicle(profile), rating,
            availability: {
                isOnline: req.user.isOnline === true,
                onlineSince: req.user.onlineSince || null,
                onlineMinutesToday: onlineMinutesToday(req.user, now)
            },
            stats: { tripsToday, earningsToday: earningsToday.totalEarnings },
            earnings: earningsAll,
            wallet: { model: 'escrow-earnings', currency: 'NGN', balance: earningsAll.pending },
            activeTrip
        });
    } catch (error) {
        res.status(500).json({ message: 'Could not load the driver dashboard.', error: error.message });
    }
});

router.put('/availability', async (req, res) => {
    try {
        if (typeof req.body.isOnline !== 'boolean') return res.status(400).json({ message: 'isOnline must be a boolean.' });
        const now = new Date();
        const todayKey = dateKey(now);
        const driver = await User.findById(req.user._id);
        if (!driver) return res.status(404).json({ message: 'Driver not found.' });

        if (driver.onlineMinutesDate !== todayKey) {
            driver.onlineMinutesToday = 0;
            driver.onlineMinutesDate = todayKey;
        }
        if (driver.isOnline && !req.body.isOnline && driver.onlineSince) {
            driver.onlineMinutesToday = onlineMinutesToday(driver, now);
            driver.onlineSince = undefined;
        } else if (!driver.isOnline && req.body.isOnline) driver.onlineSince = now;

        if (req.body.latitude !== undefined || req.body.longitude !== undefined) {
            const latitude = Number(req.body.latitude);
            const longitude = Number(req.body.longitude);
            if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
                return res.status(400).json({ message: 'Valid latitude and longitude are required.' });
            }
            driver.currentLocation = { type: 'Point', coordinates: [longitude, latitude] };
        }
        driver.isOnline = req.body.isOnline;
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

router.put('/location', async (req, res) => {
    try {
        const longitude = Number(req.body.longitude);
        const latitude = Number(req.body.latitude);
        if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
            return res.status(400).json({ message: 'Valid latitude and longitude are required.' });
        }
        const currentLocation = { type: 'Point', coordinates: [longitude, latitude] };
        await User.findByIdAndUpdate(req.user._id, { currentLocation });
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
        const trip = await Booking.findOne({ driverId: String(req.user._id), itemType: 'car', status: { $in: ACTIVE_STATUSES } })
            .sort({ updatedAt: -1 }).lean();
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
        const allPayments = await TripPayment.find({ driverId: req.user._id }).sort({ createdAt: -1 }).lean();
        const summary = payoutSummary(allPayments);
        res.json({
            model: 'escrow-earnings', currency: 'NGN', balance: summary.pending, summary,
            transactions: allPayments.slice(0, 20)
        });
    } catch (error) {
        res.status(500).json({ message: 'Could not load the driver wallet.', error: error.message });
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

router.put('/bookings/:id/counter-offer', async (req, res) => {
    try {
        const action = req.body.action;
        if (!['accept', 'reject', 'counter'].includes(action)) return res.status(400).json({ message: 'action must be accept, reject, or counter.' });
        const booking = await Booking.findById(req.params.id);
        if (!booking) return res.status(404).json({ message: 'Booking not found.' });
        if (String(booking.driverId) !== String(req.user._id)) return res.status(403).json({ message: 'This booking is assigned to another driver.' });
        if (booking.offerStatus !== 'Pending Partner') return res.status(409).json({ message: 'This booking is not awaiting a driver response.' });

        if (action === 'accept') {
            booking.offerStatus = 'Accepted';
            booking.status = 'Pending Escrow';
        } else if (action === 'reject') {
            booking.offerStatus = 'Rejected';
            booking.status = 'Cancelled';
        } else {
            const fare = Number(req.body.fare);
            if (!Number.isFinite(fare) || fare <= 0) return res.status(400).json({ message: 'A valid fare is required.' });
            booking.counterPrice = String(Math.round(fare));
            booking.totalPrice = String(Math.round(fare));
            booking.commissionAmount = Math.round(fare * 0.11);
            booking.netPayout = Math.round(fare) - booking.commissionAmount;
            booking.offerStatus = 'Pending Client';
        }
        await booking.save();
        const io = req.app.get('io');
        if (io) {
            io.to(`booking_${booking._id}`).emit('booking_updated', booking);
            io.to(String(booking.userId)).emit('booking_updated', booking);
            io.to(String(req.user._id)).emit('booking_updated', booking);
        }
        res.json({ message: `Counter-offer ${action}ed.`, booking });
    } catch (error) {
        res.status(500).json({ message: 'Could not respond to the counter-offer.', error: error.message });
    }
});

module.exports = router;
