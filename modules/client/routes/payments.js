const express = require('express');
const crypto = require('crypto');
const axios = require('axios');
const router = express.Router();
const Booking = require('../../../models/booking');
const { bookingAccess } = require('../../../utils/bookingAccess');
const { isWalletRide } = require('../../../utils/driverWallet');

// Paystack says these attempts can no longer complete, so a new checkout may be opened.
const RETRYABLE_PAYSTACK_STATUSES = ['failed', 'abandoned', 'reversed', 'not_found'];

async function paystackStatus(reference, secret) {
    try {
        const response = await axios.get(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
            { headers: { Authorization: `Bearer ${secret}` }, timeout: 10000 });
        return response.data?.data?.status || 'unknown';
    } catch (error) {
        if (error.response?.status === 400 || error.response?.status === 404) return 'not_found';
        throw error;
    }
}

/** Finds a booking by its current or any earlier payment reference. */
const findByPaymentReference = (reference) =>
    Booking.findOne({ $or: [{ paymentReference: reference }, { previousPaymentReferences: reference }] });

const channels = {
    'Bank transfer': ['bank_transfer'], 'Debit or credit card': ['card'],
    USSD: ['ussd'], OPay: null
};

router.post('/initialize', async (req, res) => {
    try {
        const booking = await Booking.findById(req.body.bookingId);
        if (!booking) return res.status(404).json({ message: 'Booking not found.' });
        const access = await bookingAccess(req, booking);
        if (!access) return res.status(403).json({ message: 'Forbidden.' });
        const isRideHailingBooking = booking.itemType === 'car' && Boolean(booking.rideRequestId);
        // Rides on the driver-wallet model are paid to the driver directly, not through Airgo.
        if (isWalletRide(booking)) {
            return res.status(409).json({ message: 'Pay your driver directly by transfer or cash.' });
        }
        // A customer's price offer can only be paid once the owner or driver has accepted it.
        if (booking.isOffer && booking.offerStatus !== 'Accepted') {
            return res.status(409).json({ message: 'This offer has not been accepted yet.' });
        }
        const payableStatuses = isRideHailingBooking
            ? ['Completed', 'Trip Ended']
            : ['Pending Escrow', 'Accepted'];
        if (!payableStatuses.includes(booking.status)) {
            const message = isRideHailingBooking
                ? 'Ride payment is available after the trip is completed.'
                : 'This booking is not awaiting payment.';
            return res.status(409).json({ message });
        }
        const secret = (process.env.PAYSTACK_SECRET_KEY || '').trim();
        if (!secret) return res.status(503).json({ message: 'Paystack is not configured.' });
        // A customer can try again after a failed or abandoned checkout. We only open a new one
        // once Paystack confirms the previous attempt cannot still go through.
        const previousReference = booking.paymentReference || null;
        if (previousReference) {
            const previous = await paystackStatus(previousReference, secret);
            if (previous === 'success') {
                return res.status(409).json({ message: 'This booking has already been paid.', reference: previousReference });
            }
            if (!RETRYABLE_PAYSTACK_STATUSES.includes(previous)) {
                return res.status(409).json({ message: 'Your last payment attempt is still being processed. Please wait a few minutes and try again.', reference: previousReference });
            }
        }
        const amount = Math.round(Number(String(booking.totalPrice).replace(/[^0-9.-]/g, '')) * 100);
        if (!Number.isSafeInteger(amount) || amount <= 0) return res.status(400).json({ message: 'Booking has an invalid amount.' });
        const method = req.body.method;
        if (method && !(method in channels)) return res.status(400).json({ message: 'Unsupported payment method.' });
        const email = booking.clientEmail || access.user?.email;
        if (!email) return res.status(400).json({ message: 'Booking does not have a payer email.' });
        const reference = `AGO-${booking._id}-${crypto.randomBytes(5).toString('hex')}`;
        const claimed = await Booking.findOneAndUpdate({ _id: booking._id,
            paymentReference: previousReference ? previousReference : { $exists: false }, status: { $in: payableStatuses } },
            previousReference
                ? { $set: { paymentReference: reference }, $push: { previousPaymentReferences: previousReference } }
                : { $set: { paymentReference: reference } },
            { new: true });
        if (!claimed) return res.status(409).json({ message: 'Payment is already being initialized.' });
        const metadata = { bookingId: String(booking._id) };
        const payload = { email, amount: String(amount), currency: 'NGN', reference };
        if (typeof req.body.callbackUrl === 'string' && /^(https?:\/\/|airgo:\/\/)/i.test(req.body.callbackUrl)) {
            payload.callback_url = req.body.callbackUrl;
            // "Cancel payment" on Paystack's page goes to the same place, so the app's checkout closes too.
            if (/^https?:\/\//i.test(req.body.callbackUrl)) metadata.cancel_action = req.body.callbackUrl;
        }
        payload.metadata = JSON.stringify(metadata);
        if (channels[method]) payload.channels = channels[method];
        const response = await axios.post('https://api.paystack.co/transaction/initialize', payload,
            { headers: { Authorization: `Bearer ${secret}` }, timeout: 10000 });
        if (!response.data?.status || !response.data?.data?.authorization_url) {
            return res.status(502).json({ message: response.data?.message || 'Payment initialization failed.' });
        }
        if (response.data.data.reference !== reference) return res.status(502).json({ message: 'Payment reference mismatch.' });
        res.json({ bookingId: String(booking._id), amount, currency: 'NGN',
            authorizationUrl: response.data.data.authorization_url, accessCode: response.data.data.access_code,
            reference: response.data.data.reference });
    } catch (error) {
        res.status(502).json({ message: 'Payment initialization failed.', error: error.response?.data?.message || error.message });
    }
});

router.get('/:reference/status', async (req, res) => {
    try {
        const booking = await findByPaymentReference(req.params.reference);
        if (!booking) return res.status(404).json({ message: 'Payment reference not found.' });
        if (!await bookingAccess(req, booking)) return res.status(403).json({ message: 'Forbidden.' });
        if (['Paid', 'Paid - Escrow Secured', 'Completed & Awaiting Disbursement', 'Completed & Disbursed', 'Paid Out'].includes(booking.status)) {
            return res.json({ bookingId: String(booking._id), reference: req.params.reference, status: 'success', bookingStatus: booking.status });
        }
        const secret = (process.env.PAYSTACK_SECRET_KEY || '').trim();
        if (!secret) return res.status(503).json({ message: 'Paystack is not configured.' });
        const response = await axios.get(`https://api.paystack.co/transaction/verify/${encodeURIComponent(req.params.reference)}`,
            { headers: { Authorization: `Bearer ${secret}` }, timeout: 10000 });
        const data = response.data?.data;
        if (!response.data?.status || !data) return res.status(502).json({ message: 'Could not verify payment.' });
        if (data.status === 'success') {
            const expected = Math.round(Number(String(booking.totalPrice).replace(/[^0-9.-]/g, '')) * 100);
            const metadata = typeof data.metadata === 'string' ? JSON.parse(data.metadata) : data.metadata;
            if (data.amount !== expected || metadata?.bookingId !== String(booking._id)) {
                return res.status(409).json({ message: 'Payment amount or booking reference does not match.' });
            }
            const bookingRouter = require('./booking');
            const confirmed = await bookingRouter.confirmBookingPayment(String(booking._id), req.params.reference);
            if (!confirmed) return res.status(409).json({ message: 'Booking is no longer payable.' });
        }
        const updated = await Booking.findById(booking._id);
        res.json({ bookingId: String(booking._id), reference: req.params.reference,
            status: data.status, bookingStatus: updated.status });
    } catch (error) {
        res.status(502).json({ message: 'Payment verification failed.', error: error.response?.data?.message || error.message });
    }
});

module.exports = router;
