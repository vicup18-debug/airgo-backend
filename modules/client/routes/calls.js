const express = require('express');
const mongoose = require('mongoose');

const Booking = require('../../../models/booking');
const Call = require('../../../models/call');
const { authMiddleware } = require('../../../middleware/auth');
const { sendPushNotification } = require('../../../utils/firebase');
const {
    CALLEE_UID,
    CALLER_UID,
    OPEN_CALL_STATUSES,
    RING_TIMEOUT_MS,
    agoraConfigured,
    bookingAllowsCalls,
    callParties,
    joinDetails,
    publicCall,
    ringExpired
} = require('../../../utils/calls');

// In-app voice calls between a customer and their driver, rider or host (Agora voice).
const router = express.Router();
router.use(authMiddleware);

const userIdOf = req => String(req.identity?._id || req.user?._id || '');
const nameOf = req => req.identity?.name || req.user?.name || 'Airgo user';

function notifyRealtime(req, userId, event, payload) {
    const io = req.app.get('io');
    if (io && userId) io.to(String(userId)).emit(event, payload);
}

// A ringing call nobody answered becomes "missed" (checked whenever anyone looks at it).
async function settleRing(call) {
    if (!ringExpired(call)) return call;
    const updated = await Call.findOneAndUpdate(
        { _id: call._id, status: 'ringing' },
        { $set: { status: 'missed', endedAt: new Date() } },
        { new: true }
    );
    if (updated) {
        sendPushNotification(updated.calleeId, `Missed call from ${updated.callerName || 'Airgo'}`, 'Open Airgo to call back or send a message.', {
            type: 'missed_call',
            bookingId: updated.bookingId,
            targetApp: updated.calleeApp,
            click_action: updated.calleeApp === 'vehicle' ? '/driver' : '/dashboard'
        }).catch(() => undefined);
        return updated;
    }
    return Call.findById(call._id);
}

async function loadCallFor(req, res) {
    if (!mongoose.isValidObjectId(req.params.callId)) {
        res.status(404).json({ message: 'Call not found.' });
        return null;
    }
    const call = await Call.findById(req.params.callId);
    const me = userIdOf(req);
    if (!call || (call.callerId !== me && call.calleeId !== me)) {
        res.status(404).json({ message: 'Call not found.' });
        return null;
    }
    return settleRing(call);
}

// Start a call on a booking.
router.post('/', async (req, res) => {
    try {
        if (!agoraConfigured()) {
            return res.status(503).json({ code: 'CALLS_UNAVAILABLE', message: 'In-app calls are not available right now. Send a message instead.' });
        }
        const { bookingId } = req.body || {};
        if (!bookingId || !mongoose.isValidObjectId(bookingId)) {
            return res.status(400).json({ message: 'Booking ID is required.' });
        }
        const booking = await Booking.findById(bookingId);
        const me = userIdOf(req);
        const parties = callParties(booking, me);
        if (!booking || !parties) return res.status(404).json({ message: 'Trip not found.' });
        if (!bookingAllowsCalls(booking)) {
            return res.status(409).json({ code: 'BOOKING_CLOSED', message: 'Calls are only available during an active trip.' });
        }

        // Re-dialling replaces your own unanswered call; you can't ring over a live call.
        const open = await Call.find({ bookingId: String(booking._id), status: { $in: OPEN_CALL_STATUSES } });
        for (const existing of open) {
            const settled = await settleRing(existing);
            if (!settled || !OPEN_CALL_STATUSES.includes(settled.status)) continue;
            if (settled.status === 'ringing' && settled.callerId === me) {
                await Call.updateOne({ _id: settled._id, status: 'ringing' }, { $set: { status: 'cancelled', endedAt: new Date(), endedBy: me } });
                continue;
            }
            return res.status(409).json({ code: 'CALL_IN_PROGRESS', message: 'There is already a call on this trip.', call: publicCall(settled, me) });
        }

        const callId = new mongoose.Types.ObjectId();
        const otherName = parties.role === 'client'
            ? (booking.driverName || booking.partnerName || 'Your driver')
            : (booking.clientName || 'Customer');
        const call = await Call.create({
            _id: callId,
            bookingId: String(booking._id),
            callerId: me,
            callerName: nameOf(req),
            callerApp: parties.myApp,
            calleeId: parties.otherId,
            calleeName: otherName,
            calleeApp: parties.otherApp,
            channel: `airgo_${callId}`
        });

        const ring = { callId: String(call._id), bookingId: call.bookingId, callerName: call.callerName };
        notifyRealtime(req, call.calleeId, 'incoming_call', ring);
        sendPushNotification(call.calleeId, `📞 ${call.callerName} is calling`, 'Tap to answer your Airgo call.', {
            type: 'incoming_call',
            ...ring,
            targetApp: call.calleeApp,
            click_action: call.calleeApp === 'vehicle' ? '/driver' : '/dashboard'
        }).catch(() => undefined);

        return res.status(201).json({ call: publicCall(call, me), agora: joinDetails(call, CALLER_UID) });
    } catch (error) {
        console.error('Start call error:', error);
        return res.status(500).json({ message: 'Could not start the call.' });
    }
});

// The latest call ringing for you, if any (apps check this while a trip is open).
router.get('/incoming', async (req, res) => {
    try {
        const me = userIdOf(req);
        const since = new Date(Date.now() - RING_TIMEOUT_MS);
        const call = await Call.findOne({ calleeId: me, status: 'ringing', createdAt: { $gte: since } }).sort({ createdAt: -1 });
        return res.json({ call: call ? publicCall(call, me) : null });
    } catch (error) {
        return res.status(500).json({ message: 'Could not check for calls.' });
    }
});

router.get('/:callId', async (req, res) => {
    try {
        const call = await loadCallFor(req, res);
        if (!call) return undefined;
        return res.json({ call: publicCall(call, userIdOf(req)) });
    } catch (error) {
        return res.status(500).json({ message: 'Could not load the call.' });
    }
});

router.post('/:callId/accept', async (req, res) => {
    try {
        if (!agoraConfigured()) return res.status(503).json({ code: 'CALLS_UNAVAILABLE', message: 'In-app calls are not available right now.' });
        const call = await loadCallFor(req, res);
        if (!call) return undefined;
        const me = userIdOf(req);
        if (call.calleeId !== me) return res.status(403).json({ message: 'Only the person being called can answer.' });
        const updated = await Call.findOneAndUpdate(
            { _id: call._id, status: 'ringing' },
            { $set: { status: 'active', answeredAt: new Date() } },
            { new: true }
        );
        if (!updated) {
            return res.status(409).json({ code: 'CALL_OVER', message: 'This call has ended.', call: publicCall(call, me) });
        }
        notifyRealtime(req, updated.callerId, 'call_update', { callId: String(updated._id), status: updated.status });
        return res.json({ call: publicCall(updated, me), agora: joinDetails(updated, CALLEE_UID) });
    } catch (error) {
        console.error('Accept call error:', error);
        return res.status(500).json({ message: 'Could not answer the call.' });
    }
});

router.post('/:callId/decline', async (req, res) => {
    try {
        const call = await loadCallFor(req, res);
        if (!call) return undefined;
        const me = userIdOf(req);
        if (call.calleeId !== me) return res.status(403).json({ message: 'Only the person being called can decline.' });
        const updated = await Call.findOneAndUpdate(
            { _id: call._id, status: 'ringing' },
            { $set: { status: 'declined', endedAt: new Date(), endedBy: me } },
            { new: true }
        ) || call;
        notifyRealtime(req, updated.callerId, 'call_update', { callId: String(updated._id), status: updated.status });
        return res.json({ call: publicCall(updated, me) });
    } catch (error) {
        return res.status(500).json({ message: 'Could not decline the call.' });
    }
});

// Hang up: cancels a call still ringing, or ends a live one.
router.post('/:callId/end', async (req, res) => {
    try {
        const call = await loadCallFor(req, res);
        if (!call) return undefined;
        const me = userIdOf(req);
        let updated = call;
        if (call.status === 'ringing') {
            updated = await Call.findOneAndUpdate(
                { _id: call._id, status: 'ringing' },
                { $set: { status: call.callerId === me ? 'cancelled' : 'declined', endedAt: new Date(), endedBy: me } },
                { new: true }
            ) || call;
            if (updated.status === 'cancelled') {
                sendPushNotification(updated.calleeId, `Missed call from ${updated.callerName || 'Airgo'}`, 'Open Airgo to call back or send a message.', {
                    type: 'missed_call',
                    bookingId: updated.bookingId,
                    targetApp: updated.calleeApp,
                    click_action: updated.calleeApp === 'vehicle' ? '/driver' : '/dashboard'
                }).catch(() => undefined);
            }
        } else if (call.status === 'active') {
            updated = await Call.findOneAndUpdate(
                { _id: call._id, status: 'active' },
                { $set: { status: 'ended', endedAt: new Date(), endedBy: me } },
                { new: true }
            ) || call;
        }
        const other = updated.callerId === me ? updated.calleeId : updated.callerId;
        notifyRealtime(req, other, 'call_update', { callId: String(updated._id), status: updated.status });
        return res.json({ call: publicCall(updated, me) });
    } catch (error) {
        return res.status(500).json({ message: 'Could not end the call.' });
    }
});

module.exports = router;
