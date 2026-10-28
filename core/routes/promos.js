const express = require('express');
const mongoose = require('mongoose');
const Booking = require('../../models/booking');
const PromoCampaign = require('../../models/promoCampaign');
const { authMiddleware, superadminMiddleware } = require('../../middleware/auth');
const welcome = require('../../services/welcomeOffer');

// Airgo welcome offer (automatic, no code): customer status, and the admin's settings and checks.
const router = express.Router();

// The signed-in customer's offer: { eligible, percent, maxDiscount, tripsLeft, expiresAt, reason }.
router.get('/welcome/status', authMiddleware, async (req, res) => {
    try {
        const user = req.identity || req.user;
        const status = await welcome.offerStatus(user, req.query.deviceId);
        res.json(status);
    } catch (error) {
        console.error('Welcome offer status error:', error.message);
        res.json({ eligible: false, reason: 'UNAVAILABLE' });
    }
});

const NUMBER_FIELDS = {
    percent: [1, 50], maxTrips: [1, 20], windowDays: [1, 365],
    maxDiscountPerTrip: [0, 1000000], maxCustomers: [0, 10000000], budget: [0, 1000000000]
};

function heldJson(booking) {
    return {
        id: String(booking._id),
        reference: booking.bookingRef || String(booking._id).slice(0, 12).toUpperCase(),
        itemName: booking.itemName,
        clientName: booking.clientName || '',
        clientPhone: booking.clientPhone || '',
        driverName: booking.driverName || '',
        driverId: booking.driverId || '',
        fare: Number(String(booking.totalPrice || '').replace(/[^0-9.]/g, '')) || 0,
        discount: booking.welcomeOffer?.discount || 0,
        customerPays: booking.welcomeOffer?.customerPays || 0,
        tripNumber: booking.welcomeOffer?.tripNumber || 0,
        status: booking.welcomeOffer?.status,
        note: booking.welcomeOffer?.note || '',
        decidedBy: booking.welcomeOffer?.decidedBy || '',
        decidedAt: booking.welcomeOffer?.decidedAt || null,
        createdAt: booking.createdAt
    };
}

router.get('/welcome', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        const [campaign, stats, held, recent] = await Promise.all([
            welcome.getCampaign({ fresh: true }),
            welcome.campaignStats(),
            Booking.find({ 'welcomeOffer.status': 'held' }).sort({ updatedAt: -1 }).limit(100).lean(),
            Booking.find({ 'welcomeOffer.status': { $in: ['credited', 'withheld'] } }).sort({ 'welcomeOffer.decidedAt': -1 }).limit(30).lean()
        ]);
        res.json({ campaign, stats, held: held.map(heldJson), recent: recent.map(heldJson) });
    } catch (error) {
        console.error('Welcome offer admin error:', error);
        res.status(500).json({ message: 'Could not load the welcome offer.' });
    }
});

router.put('/welcome', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        const body = req.body || {};
        const update = {};
        for (const [field, [min, max]] of Object.entries(NUMBER_FIELDS)) {
            if (body[field] === undefined || body[field] === '') continue;
            const value = Number(body[field]);
            if (!Number.isFinite(value) || value < min || value > max || Math.round(value) !== value) {
                return res.status(400).json({ message: `${field} must be a whole number from ${min} to ${max.toLocaleString('en-NG')}.` });
            }
            update[field] = value;
        }
        if (body.enabled !== undefined) update.enabled = Boolean(body.enabled);
        update.updatedBy = req.user?.email || String(req.user?._id || '');
        update.updatedAt = new Date();
        await welcome.getCampaign({ fresh: true }); // creates it with the defaults the first time
        const campaign = await PromoCampaign.findOneAndUpdate({ key: welcome.KEY }, { $set: update }, { returnDocument: 'after' }).lean();
        welcome.forgetCampaign();
        res.json({ message: 'Saved.', campaign });
    } catch (error) {
        console.error('Welcome offer save error:', error);
        res.status(500).json({ message: 'Could not save.' });
    }
});

// Held driver credits: approve pays the driver, reject keeps it with Airgo.
router.post('/welcome/bookings/:id/:decision', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Trip not found.' });
        if (!['approve', 'reject'].includes(req.params.decision)) return res.status(404).json({ message: 'Unknown action.' });
        const booking = await welcome.decideHeld(req.params.id, req.params.decision === 'approve', req.user, req.body?.note);
        if (!booking) return res.status(409).json({ message: 'This credit is no longer waiting for a decision.' });
        res.json({ message: req.params.decision === 'approve' ? 'Driver credited.' : 'Credit rejected.', trip: heldJson(booking) });
    } catch (error) {
        console.error('Welcome offer decision error:', error);
        res.status(500).json({ message: 'Could not save the decision.' });
    }
});

module.exports = router;
