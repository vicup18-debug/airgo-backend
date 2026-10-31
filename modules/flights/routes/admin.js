const express = require('express');
const mongoose = require('mongoose');
const FlightOrder = require('../../../models/flightOrder');
const FlightSettings = require('../../../models/flightSettings');
const { authMiddleware, superadminMiddleware } = require('../../../middleware/auth');
const flights = require('../../../services/flights');

// /api/admin/flights — superadmin only: settings, bookings, refunds and customer requests.
const router = express.Router();
router.use(authMiddleware, superadminMiddleware);

const adminEmail = (req) => req.user?.email || String(req.user?._id || 'admin');
function fail(res, error, fallback) {
    if (error instanceof flights.FlightError) return res.status(error.status).json({ code: error.code, message: error.message });
    console.error(`${fallback}:`, error);
    return res.status(500).json({ message: fallback });
}

const NUMBER_FIELDS = {
    serviceFeeDomestic: [0, 1000000], serviceFeeInternational: [0, 5000000],
    protectionDomestic: [0, 1000000], protectionInternational: [0, 5000000],
    holdMinutes: [5, 120], maxPassengers: [1, 9]
};

router.get('/settings', async (req, res) => {
    try { res.json({ settings: await flights.getSettings({ fresh: true }), supplier: flights.supplierName(), testMode: flights.isTestSupplier(), bookingOpen: flights.bookingOpen() }); }
    catch (error) { fail(res, error, 'Could not load flight settings.'); }
});

router.put('/settings', async (req, res) => {
    try {
        const body = req.body || {};
        const update = {};
        for (const [field, [min, max]] of Object.entries(NUMBER_FIELDS)) {
            if (body[field] === undefined || body[field] === '') continue;
            const value = Number(body[field]);
            if (!Number.isInteger(value) || value < min || value > max) return res.status(400).json({ message: `${field} must be a whole number from ${min} to ${max.toLocaleString('en-NG')}.` });
            update[field] = value;
        }
        for (const field of ['enabled', 'protectionEnabled']) if (body[field] !== undefined) update[field] = Boolean(body[field]);
        if (body.protectionTermsUrl !== undefined) {
            const url = String(body.protectionTermsUrl || '').trim();
            if (url && !/^https:\/\/\S+$/.test(url)) return res.status(400).json({ message: 'The terms link must start with https://' });
            update.protectionTermsUrl = url;
        }
        if (update.protectionEnabled && !(update.protectionTermsUrl ?? (await flights.getSettings({ fresh: true })).protectionTermsUrl)) {
            return res.status(400).json({ message: 'Add the insurer’s terms link before turning on trip protection.' });
        }
        await flights.getSettings({ fresh: true });
        const settings = await FlightSettings.findOneAndUpdate({ key: 'flights' }, { $set: { ...update, updatedBy: adminEmail(req), updatedAt: new Date() } }, { returnDocument: 'after' }).lean();
        flights.forgetSettings();
        res.json({ settings });
    } catch (error) { fail(res, error, 'Could not save flight settings.'); }
});

router.get('/orders', async (req, res) => {
    try {
        const filter = {};
        const status = String(req.query.status || '');
        if (status === 'attention') {
            filter.$or = [{ status: 'ticket_failed' }, { 'refund.status': { $in: ['failed', 'pending'] } }, { 'requests.status': 'open' }, { status: 'ticketing', updatedAt: { $lt: new Date(Date.now() - 15 * 60000) } }];
        } else if (status) filter.status = status;
        const q = String(req.query.q || '').trim();
        if (q) {
            const safe = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            filter.$and = [{ $or: [{ ref: new RegExp(safe, 'i') }, { 'supplier.pnr': new RegExp(`^${safe}$`, 'i') }, { 'contact.email': new RegExp(safe, 'i') }, { 'passengers.familyName': new RegExp(`^${safe}`, 'i') }] }];
        }
        const [orders, counts, revenue] = await Promise.all([
            FlightOrder.find(filter).sort({ createdAt: -1 }).limit(Math.min(200, Number(req.query.limit) || 100)),
            FlightOrder.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
            FlightOrder.aggregate([{ $match: { status: { $in: ['ticketed', 'cancelled'] } } }, { $group: { _id: null, sales: { $sum: '$price.total' }, fees: { $sum: '$price.serviceFee' }, refunded: { $sum: { $cond: [{ $eq: ['$refund.status', 'processed'] }, '$refund.amount', 0] } } } }])
        ]);
        const openRequests = await FlightOrder.countDocuments({ 'requests.status': 'open' });
        res.json({
            orders: orders.map(order => flights.orderJson(order, { admin: true })),
            counts: Object.fromEntries(counts.map(c => [c._id, c.n])),
            totals: { sales: revenue[0]?.sales || 0, serviceFees: revenue[0]?.fees || 0, refunded: revenue[0]?.refunded || 0 },
            openRequests, supplier: flights.supplierName(), testMode: flights.isTestSupplier(), bookingOpen: flights.bookingOpen()
        });
    } catch (error) { fail(res, error, 'Could not load flight bookings.'); }
});

async function findOrder(req, res) {
    if (!mongoose.isValidObjectId(req.params.id)) { res.status(404).json({ message: 'Booking not found.' }); return null; }
    const order = await FlightOrder.findById(req.params.id);
    if (!order) res.status(404).json({ message: 'Booking not found.' });
    return order;
}

router.get('/orders/:id', async (req, res) => {
    try { const order = await findOrder(req, res); if (order) res.json({ order: flights.orderJson(order, { admin: true }) }); }
    catch (error) { fail(res, error, 'Could not load the booking.'); }
});

// Try the airline again (only before any refund was started).
router.post('/orders/:id/retry-ticketing', async (req, res) => {
    try {
        const order = await findOrder(req, res);
        if (!order) return;
        if (order.status !== 'ticket_failed' && order.status !== 'ticketing') return res.status(409).json({ message: 'Only bookings whose ticketing failed or stalled can be retried.' });
        if (order.refund?.status && order.refund.status !== 'none' && order.refund.status !== 'failed') return res.status(409).json({ message: 'A refund has already been sent for this booking.' });
        const claimed = await FlightOrder.findOneAndUpdate({ _id: order._id, status: { $in: ['ticket_failed', 'ticketing'] } }, { $set: { status: 'ticketing', refund: { status: 'none', amount: 0 } } }, { returnDocument: 'after' });
        const done = await flights.issueTickets(claimed);
        res.json({ order: flights.orderJson(done, { admin: true }) });
    } catch (error) { fail(res, error, 'Retry failed.'); }
});

router.post('/orders/:id/retry-refund', async (req, res) => {
    try {
        const order = await findOrder(req, res);
        if (!order) return;
        if (order.refund?.status !== 'failed') return res.status(409).json({ message: 'Only failed refunds can be retried.' });
        const done = await flights.refundOrder(order, order.refund.amount, order.refund.reason || 'Refund retried by admin');
        res.json({ order: flights.orderJson(done, { admin: true }) });
    } catch (error) { fail(res, error, 'Refund retry failed.'); }
});

// Mark a refund done outside Paystack (e.g. paid by bank transfer).
router.post('/orders/:id/refund-done', async (req, res) => {
    try {
        const order = await findOrder(req, res);
        if (!order) return;
        if (!['failed', 'pending'].includes(order.refund?.status)) return res.status(409).json({ message: 'There is no open refund on this booking.' });
        await FlightOrder.updateOne({ _id: order._id }, { $set: { 'refund.status': 'processed', 'refund.updatedAt': new Date(), 'refund.error': `Marked as refunded by ${adminEmail(req)}` } });
        res.json({ order: flights.orderJson(await FlightOrder.findById(order._id), { admin: true }) });
    } catch (error) { fail(res, error, 'Could not update the refund.'); }
});

router.post('/orders/:id/cancel', async (req, res) => {
    try {
        const order = await findOrder(req, res);
        if (!order) return;
        const done = await flights.cancelOrder(order, { by: adminEmail(req), reason: req.body?.reason || 'Cancelled by Airgo' });
        res.json({ order: flights.orderJson(done, { admin: true }) });
    } catch (error) { fail(res, error, 'Could not cancel the booking.'); }
});

router.put('/orders/:id/requests/:requestId', async (req, res) => {
    try {
        const order = await findOrder(req, res);
        if (!order) return;
        const status = req.body?.status;
        if (!['done', 'declined', 'open'].includes(status)) return res.status(400).json({ message: 'Choose done or declined.' });
        const reply = String(req.body?.reply || '').trim().slice(0, 600);
        const result = await FlightOrder.updateOne({ _id: order._id, 'requests._id': req.params.requestId },
            { $set: { 'requests.$.status': status, 'requests.$.reply': reply, 'requests.$.resolvedAt': new Date(), 'requests.$.resolvedBy': adminEmail(req) } });
        if (!result.matchedCount) return res.status(404).json({ message: 'Request not found.' });
        const updated = await FlightOrder.findById(order._id);
        if (status !== 'open' && reply) await flights.notify(updated, 'Update on your flight request', reply);
        res.json({ order: flights.orderJson(updated, { admin: true }) });
    } catch (error) { fail(res, error, 'Could not update the request.'); }
});

module.exports = router;
