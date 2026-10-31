const express = require('express');
const mongoose = require('mongoose');
const FlightOrder = require('../../../models/flightOrder');
const FlightPriceAlert = require('../../../models/flightPriceAlert');
const { authMiddleware } = require('../../../middleware/auth');
const catalog = require('../../../services/flights/catalog');
const flights = require('../../../services/flights');
const paystack = require('../../../services/flights/paystack');

// /api/flights — search is public; booking, payment and trips need the customer to sign in.
const router = express.Router();

function fail(res, error, fallback) {
    if (error instanceof flights.FlightError || error?.status) {
        return res.status(error.status || 400).json({ code: error.code, message: error.message });
    }
    console.error(`${fallback}:`, error);
    return res.status(500).json({ message: fallback });
}

// Small in-memory limiter for the public search endpoints (per IP).
const hits = new Map();
function limit(max, windowMs) {
    return (req, res, next) => {
        const key = `${req.route?.path}:${req.ip}`;
        const now = Date.now();
        const entry = hits.get(key);
        if (!entry || now - entry.at > windowMs) { hits.set(key, { at: now, n: 1 }); return next(); }
        entry.n += 1;
        if (entry.n > max) return res.status(429).json({ message: 'Too many searches. Please wait a moment.' });
        return next();
    };
}
setInterval(() => { const cutoff = Date.now() - 10 * 60000; for (const [k, v] of hits) if (v.at < cutoff) hits.delete(k); }, 5 * 60000).unref?.();

router.get('/config', async (req, res) => {
    try { res.json(await flights.publicConfig()); } catch (error) { fail(res, error, 'Could not load flight settings.'); }
});

router.get('/airports', (req, res) => {
    const list = catalog.searchAirports(String(req.query.q || '').slice(0, 60), Math.min(20, Number(req.query.limit) || 8));
    res.json({ airports: list.map(catalog.airportJson) });
});

router.get('/airports/:code/nearby', (req, res) => {
    res.json({ airports: catalog.nearbyAirports(req.params.code).map(catalog.airportJson) });
});

router.get('/calendar', limit(60, 60000), async (req, res) => {
    try { res.json(await flights.fareCalendar(req.query)); } catch (error) { fail(res, error, 'Could not load fares for that month.'); }
});

router.post('/search', limit(40, 60000), async (req, res) => {
    try {
        const search = await flights.validateSearch(req.body);
        res.json(await flights.searchFlights(search));
    } catch (error) { fail(res, error, 'Flight search failed.'); }
});

router.get('/offers/:id', async (req, res) => {
    try { res.json({ offer: await flights.loadOffer(req.params.id) }); } catch (error) { fail(res, error, 'Could not load this flight.'); }
});

router.get('/offers/:id/extras', async (req, res) => {
    try {
        const offer = await flights.loadOffer(req.params.id);
        res.json(await flights.offerExtras(offer, String(req.query.fare || '')));
    } catch (error) { fail(res, error, 'Could not load seats and bags.'); }
});

// Price of a selection before booking (fare, seats, bags, protection, Airgo fee).
router.post('/quote', async (req, res) => {
    try {
        const offer = await flights.loadOffer(req.body?.offerId);
        const priced = await flights.priceSelection({ offer, fareKey: req.body?.fareKey, seats: req.body?.seats, bags: req.body?.bags, protection: req.body?.protection });
        res.json({ fare: { key: priced.fare.key, name: priced.fare.name }, seats: priced.seats, bags: priced.bags, protection: priced.protection, price: priced.price });
    } catch (error) { fail(res, error, 'Could not work out the price.'); }
});

// ---------- Bookings ----------
const me = (req) => req.identity || req.user;

async function ownOrder(req, res) {
    if (!mongoose.isValidObjectId(req.params.id)) { res.status(404).json({ message: 'Booking not found.' }); return null; }
    const order = await FlightOrder.findById(req.params.id);
    if (!order || order.userId !== String(me(req)._id)) { res.status(404).json({ message: 'Booking not found.' }); return null; }
    if (order.status === 'awaiting_payment' && order.holdExpiresAt && order.holdExpiresAt < new Date(Date.now() - 5 * 60000)) {
        return flights.expireOrder(order);
    }
    return order;
}

router.post('/orders', authMiddleware, async (req, res) => {
    try {
        const order = await flights.createOrder(me(req), req.body);
        res.status(201).json({ order: flights.orderJson(order) });
    } catch (error) { fail(res, error, 'Could not create the booking.'); }
});

router.get('/orders', authMiddleware, async (req, res) => {
    try {
        const filter = { userId: String(me(req)._id) };
        if (req.query.status === 'upcoming') Object.assign(filter, { status: { $in: ['ticketed', 'ticketing'] } });
        const orders = await FlightOrder.find({ ...filter, status: filter.status || { $ne: 'expired' } }).sort({ firstDepartureAt: -1 }).limit(100);
        res.json({ orders: orders.map(order => flights.orderJson(order)) });
    } catch (error) { fail(res, error, 'Could not load your flights.'); }
});

router.get('/orders/:id', authMiddleware, async (req, res) => {
    try {
        const order = await ownOrder(req, res);
        if (order) res.json({ order: flights.orderJson(order) });
    } catch (error) { fail(res, error, 'Could not load this booking.'); }
});

router.post('/orders/:id/pay', authMiddleware, async (req, res) => {
    try {
        const order = await ownOrder(req, res);
        if (!order) return;
        res.json(await flights.startPayment(order, { method: req.body?.method, callbackUrl: req.body?.callbackUrl }));
    } catch (error) {
        if (error.response?.data?.message) return res.status(502).json({ message: 'Payment could not be opened.', error: error.response.data.message });
        fail(res, error, 'Payment could not be opened.');
    }
});

// The app checks this after Paystack closes. Confirms with Paystack and issues the tickets if paid.
router.get('/orders/:id/payment-status', authMiddleware, async (req, res) => {
    try {
        let order = await ownOrder(req, res);
        if (!order) return;
        const reference = String(req.query.reference || order.payment?.reference || '');
        let paystackStatus = null;
        if (order.status === 'awaiting_payment' && reference && (reference === order.payment?.reference || order.payment?.previousReferences?.includes(reference))) {
            const check = await paystack.verify(reference);
            paystackStatus = check.status;
            if (check.status === 'success') {
                if (check.metadata?.flightOrderId && check.metadata.flightOrderId !== String(order._id)) return res.status(409).json({ message: 'Payment does not belong to this booking.' });
                order = await flights.fulfilPayment(reference, check.amountKobo, check.paidAt) || order;
            }
        }
        res.json({ status: order.status, paystackStatus, order: flights.orderJson(order) });
    } catch (error) { fail(res, error, 'Could not check the payment.'); }
});

router.get('/orders/:id/cancel-quote', authMiddleware, async (req, res) => {
    try {
        const order = await ownOrder(req, res);
        if (order) res.json(flights.cancelQuote(order));
    } catch (error) { fail(res, error, 'Could not work out the refund.'); }
});

router.post('/orders/:id/cancel', authMiddleware, async (req, res) => {
    try {
        const order = await ownOrder(req, res);
        if (!order) return;
        const done = await flights.cancelOrder(order, { by: me(req).email || String(me(req)._id), reason: req.body?.reason });
        res.json({ order: flights.orderJson(done) });
    } catch (error) { fail(res, error, 'Could not cancel the booking.'); }
});

router.post('/orders/:id/check-in', authMiddleware, async (req, res) => {
    try {
        const order = await ownOrder(req, res);
        if (!order) return;
        const passes = await flights.checkIn(order, req.body?.sliceIndex);
        const fresh = await FlightOrder.findById(order._id);
        res.json({ passes, order: flights.orderJson(fresh) });
    } catch (error) { fail(res, error, 'Check-in failed.'); }
});

router.post('/orders/:id/requests', authMiddleware, async (req, res) => {
    try {
        const order = await ownOrder(req, res);
        if (!order) return;
        const updated = await flights.addRequest(order, { type: req.body?.type, note: req.body?.note });
        res.status(201).json({ order: flights.orderJson(updated) });
    } catch (error) { fail(res, error, 'Could not send your request.'); }
});

// ---------- Price alerts ----------
router.get('/alerts', authMiddleware, async (req, res) => {
    try {
        const alerts = await FlightPriceAlert.find({ userId: String(me(req)._id), active: true }).sort({ createdAt: -1 }).limit(20).lean();
        res.json({ alerts: alerts.map(a => ({ id: String(a._id), slices: a.slices, passengers: a.passengers, cabin: a.cabin, lastPrice: a.lastPrice, lowestSeen: a.lowestSeen, createdAt: a.createdAt })) });
    } catch (error) { fail(res, error, 'Could not load price alerts.'); }
});

router.post('/alerts', authMiddleware, async (req, res) => {
    try {
        const search = await flights.validateSearch(req.body);
        const userId = String(me(req)._id);
        if (await FlightPriceAlert.countDocuments({ userId, active: true }) >= 20) return res.status(429).json({ message: 'You can track up to 20 trips. Stop tracking one first.' });
        const key = JSON.stringify(search.slices);
        const existing = (await FlightPriceAlert.find({ userId, active: true }).lean()).find(a => JSON.stringify(a.slices) === key && a.cabin === search.cabin);
        if (existing) return res.json({ alert: { id: String(existing._id), lastPrice: existing.lastPrice }, already: true });
        const result = await flights.searchFlights(search, { strip: false });
        const alert = await FlightPriceAlert.create({ userId, slices: search.slices, passengers: search.passengers, cabin: search.cabin, lastPrice: result.lowest || 0, lowestSeen: result.lowest || 0, lastCheckedAt: new Date() });
        res.status(201).json({ alert: { id: String(alert._id), lastPrice: alert.lastPrice } });
    } catch (error) { fail(res, error, 'Could not start tracking prices.'); }
});

router.delete('/alerts/:id', authMiddleware, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Not found.' });
        await FlightPriceAlert.updateOne({ _id: req.params.id, userId: String(me(req)._id) }, { $set: { active: false } });
        res.json({ ok: true });
    } catch (error) { fail(res, error, 'Could not stop tracking.'); }
});

module.exports = router;
