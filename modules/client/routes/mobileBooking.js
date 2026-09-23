const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Booking = require('../../../models/booking');
const Room = require('../../../models/room');
const Hotel = require('../../../models/hotel');
const User = require('../../../models/user');
const { bookingAccess } = require('../../../utils/bookingAccess');
const { parseStayDates, parseRoomCount, remainingRooms, stayPrice } = require('../../../utils/stayPricing');
const axios = require('axios');

function cancellationQuote(booking, room) {
    const paid = Number(String(booking.totalPrice).replace(/[^0-9.-]/g, '')) || 0;
    const checkIn = new Date(`${booking.checkIn.slice(0, 10)}T00:00:00.000Z`);
    const deadline = new Date(checkIn.getTime() - 48 * 3600000);
    const paidStatuses = ['Paid', 'Paid - Escrow Secured', 'Confirmed'];
    const eligible = booking.itemType === 'hotel' && paidStatuses.includes(booking.status) &&
        !!room && room.isRefundable !== false && new Date() < deadline && !!booking.paymentReference &&
        !booking.refundStatus;
    const refund = eligible ? Math.floor(paid * 0.7) : 0;
    return { eligible, paid, refund, cancellationCharge: paid - refund, refundDeadline: deadline.toISOString(),
        reason: eligible ? null : 'This booking is outside the refundable cancellation window or has already been cancelled.' };
}

router.post('/quote', async (req, res) => {
    try {
        const { roomId, checkIn, checkOut } = req.body;
        if (!mongoose.Types.ObjectId.isValid(roomId)) return res.status(400).json({ message: 'Valid roomId is required.' });
        const { nights, dates } = parseStayDates(checkIn, checkOut);
        const roomCount = parseRoomCount(req.body.rooms);
        const room = await Room.findById(roomId).lean();
        if (!room) return res.status(404).json({ message: 'Room not found.' });
        const [hotel, partner] = await Promise.all([
            Hotel.findOne({ name: room.hotelName, partnerId: room.partnerId, isApproved: true }).lean(),
            User.findById(room.partnerId, 'isActive isDeleted').lean()
        ]);
        if (!hotel || partner?.isActive === false || partner?.isDeleted === true) {
            return res.status(404).json({ message: 'This stay is unavailable.' });
        }
        const roomsLeft = remainingRooms(room, dates);
        if (roomsLeft < roomCount) return res.status(409).json({ message: 'Not enough rooms are available for these dates.', roomsLeft });
        const price = stayPrice(room, nights, roomCount);
        const refundDeadline = new Date(`${checkIn}T00:00:00.000Z`);
        refundDeadline.setTime(refundDeadline.getTime() - 48 * 3600000);
        const refundable = room.isRefundable !== false && new Date() < refundDeadline;
        res.json({ roomId: String(room._id), hotelId: String(hotel._id), checkIn, checkOut, nights,
            rooms: roomCount, roomsLeft, ...price, currency: 'NGN', refundable,
            refundPercentage: refundable ? 70 : 0, refundDeadline: refundDeadline.toISOString() });
    } catch (error) {
        res.status(400).json({ message: error.message });
    }
});

router.get('/:id/cancellation-quote', async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ message: 'Invalid booking ID.' });
        const booking = await Booking.findById(req.params.id);
        if (!booking) return res.status(404).json({ message: 'Booking not found.' });
        if (!await bookingAccess(req, booking)) return res.status(403).json({ message: 'Forbidden.' });
        const room = mongoose.Types.ObjectId.isValid(booking.itemId) ? await Room.findById(booking.itemId) : null;
        res.json(cancellationQuote(booking, room));
    } catch (error) {
        res.status(500).json({ message: 'Error calculating cancellation quote.', error: error.message });
    }
});

router.get('/:id/refund-status', async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ message: 'Invalid booking ID.' });
        const booking = await Booking.findById(req.params.id);
        if (!booking) return res.status(404).json({ message: 'Booking not found.' });
        if (!await bookingAccess(req, booking)) return res.status(403).json({ message: 'Forbidden.' });
        res.json({ bookingId: String(booking._id), refundId: booking.refundId || null,
            refundStatus: booking.refundStatus || null, refundAmount: booking.refundAmount || 0,
            cancelledAt: booking.cancelledAt || null });
    } catch (error) {
        res.status(500).json({ message: 'Error fetching refund status.', error: error.message });
    }
});

router.post('/:id/cancel', async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ message: 'Invalid booking ID.' });
        const booking = await Booking.findById(req.params.id);
        if (!booking) return res.status(404).json({ message: 'Booking not found.' });
        if (!await bookingAccess(req, booking)) return res.status(403).json({ message: 'Forbidden.' });
        const room = mongoose.Types.ObjectId.isValid(booking.itemId) ? await Room.findById(booking.itemId) : null;
        const quote = cancellationQuote(booking, room);
        if (!quote.eligible) return res.status(409).json({ message: quote.reason, quote });
        const secret = (process.env.PAYSTACK_SECRET_KEY || '').trim();
        if (!secret) return res.status(503).json({ message: 'Paystack is not configured.' });

        // Claim this booking before calling Paystack so two requests cannot start two refunds.
        const claimed = await Booking.findOneAndUpdate({ _id: booking._id, status: booking.status,
            refundStatus: { $exists: false } }, { $set: { refundStatus: 'initiating' } }, { new: true });
        if (!claimed) return res.status(409).json({ message: 'A cancellation is already in progress.' });
        try {
            const response = await axios.post('https://api.paystack.co/refund', {
                transaction: booking.paymentReference, amount: Math.round(quote.refund * 100),
                merchant_note: `Airgo booking ${booking._id} cancellation`
            }, { headers: { Authorization: `Bearer ${secret}` }, timeout: 10000 });
            if (!response.data?.status || !response.data?.data?.id) throw new Error(response.data?.message || 'Refund was not accepted.');
            claimed.refundId = String(response.data.data.id);
            claimed.refundAmount = quote.refund;
            claimed.refundStatus = response.data.data.status || 'pending';
            claimed.cancelledAt = new Date();
            claimed.status = 'Cancelled';
            await claimed.save();
            if (room) {
                const { dates } = parseStayDates(booking.checkIn.slice(0, 10), booking.checkOut.slice(0, 10));
                for (const date of dates) {
                    const booked = room.bookedDates.find(entry => entry.date === date);
                    if (booked) booked.count = Math.max(0, booked.count - (booking.rooms || 1));
                }
                await room.save();
            }
            res.json({ bookingId: String(claimed._id), status: claimed.status, refundStatus: claimed.refundStatus,
                refundId: claimed.refundId, refundAmount: claimed.refundAmount });
        } catch (error) {
            // A timed-out request may still have reached Paystack. Keep the lock for reconciliation.
            console.error(`Refund for booking ${booking._id} needs review:`, error.message);
            throw error;
        }
    } catch (error) {
        res.status(502).json({ message: 'Cancellation could not be completed.', error: error.response?.data?.message || error.message });
    }
});

module.exports = router;
