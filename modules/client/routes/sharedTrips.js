const express = require('express');
const crypto = require('crypto');
const Booking = require('../../../models/booking');
const User = require('../../../models/user');
const { authMiddleware } = require('../../../middleware/auth');

const router = express.Router();

const SITE = () => (process.env.NEXT_PUBLIC_APP_URL || 'https://airgo.ng').replace(/\/+$/, '');
// A driver position older than this is not shown as "live".
const FRESH_LOCATION_MS = 5 * 60 * 1000;
// Stand-ins used when a driver has no registered vehicle; not worth showing to a relative.
const PLACEHOLDER_VEHICLES = ['', 'ABJ-888-GW', 'Premium Vehicle'];
const ENDED = ['Trip Ended', 'Completed', 'Completed & Awaiting Disbursement', 'Completed & Disbursed', 'Paid Out', 'Archived'];

const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';
const linkFor = (token) => `${SITE()}/t/${token}`;

/** "From: Kawo, Kaduna | To: Barnawa | Distance: 5 km" → { from, to } */
function placesOf(booking) {
    const text = String(booking.deliveryAddress || '');
    const from = booking.pickupAddress || text.match(/From:\s*([^|]+)/)?.[1]?.trim() || '';
    const to = booking.destinationAddress || text.match(/To:\s*([^|]+)/)?.[1]?.trim() || '';
    return { from, to };
}

const point = (coords) => {
    const [lng, lat] = coords?.coordinates || [];
    return Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0) ? { lat, lng } : null;
};

/** Where the trip is, in words a friend or relative understands. */
function stageOf(booking) {
    if (booking.status === 'Cancelled') return { stage: 'cancelled', text: 'This trip was cancelled.' };
    if (ENDED.includes(booking.status)) return { stage: 'ended', text: 'The trip has ended.' };
    if (booking.status === 'Trip Start Pending') return { stage: 'driver_arrived', text: 'The driver has arrived and the trip is about to start.' };
    if (booking.status === 'Trip End Pending') return { stage: 'arriving', text: 'Arriving at the destination.' };
    if (booking.status === 'Trip Started') return { stage: 'on_trip', text: 'On the way to the destination.' };
    if (booking.driverArrivedAt) return { stage: 'driver_arrived', text: 'The driver has arrived at the pickup.' };
    if (['Pending Partner', 'Pending Client'].includes(booking.offerStatus)) return { stage: 'agreeing', text: 'Agreeing the price with a driver.' };
    return { stage: 'driver_on_way', text: 'The driver is on the way to the pickup.' };
}

// The customer gets (or re-uses) the link for their ride or delivery.
router.post('/', authMiddleware, async (req, res) => {
    try {
        const bookingId = String(req.body.bookingId || '');
        if (!/^[a-f0-9]{24}$/i.test(bookingId)) return res.status(400).json({ message: 'Choose a trip to share.' });
        const booking = await Booking.findById(bookingId);
        if (!booking) return res.status(404).json({ message: 'Trip not found.' });
        if (String(booking.userId) !== String(req.user._id)) return res.status(403).json({ message: 'Only the customer can share this trip.' });
        if (booking.itemType !== 'car' || !booking.rideRequestId) return res.status(400).json({ message: 'Only rides and deliveries can be shared live.' });
        if (booking.status === 'Cancelled' || ENDED.includes(booking.status)) {
            return res.status(409).json({ message: 'This trip has already ended.' });
        }
        if (!booking.shareToken) {
            booking.shareToken = crypto.randomBytes(9).toString('base64url');
            booking.shareCreatedAt = new Date();
            await booking.save();
        }
        res.json({ token: booking.shareToken, url: linkFor(booking.shareToken) });
    } catch (error) {
        res.status(500).json({ message: 'Could not create the share link.', error: error.message });
    }
});

// Public: what someone with the link may see. No phone numbers, emails or full names, and the
// driver's position only while the trip is under way.
router.get('/:token', async (req, res) => {
    try {
        const token = String(req.params.token || '');
        if (!/^[A-Za-z0-9_-]{8,40}$/.test(token)) return res.status(404).json({ message: 'This trip link is not valid.' });
        const booking = await Booking.findOne({ shareToken: token }).lean();
        if (!booking) return res.status(404).json({ message: 'This trip link is not valid.' });

        const { stage, text } = stageOf(booking);
        const live = !['cancelled', 'ended'].includes(stage);
        const driver = booking.driverId && /^[a-f0-9]{24}$/i.test(String(booking.driverId))
            ? await User.findById(booking.driverId).select('name profileImageUrl currentLocation locationUpdatedAt').lean()
            : null;
        const located = driver?.locationUpdatedAt && Date.now() - new Date(driver.locationUpdatedAt).getTime() <= FRESH_LOCATION_MS;
        const { from, to } = placesOf(booking);
        const isDelivery = /^Package Delivery/i.test(booking.itemName || '');

        res.set('Cache-Control', 'no-store');
        res.json({
            kind: isDelivery ? 'delivery' : 'ride',
            stage,
            stageText: text,
            live,
            customerFirstName: firstName(booking.clientName),
            driver: booking.driverId ? {
                firstName: firstName(booking.driverName || driver?.name) || 'Your driver',
                photo: driver?.profileImageUrl || '',
                vehicle: PLACEHOLDER_VEHICLES.includes(booking.vehicleNumber || '') ? '' : booking.vehicleNumber,
            } : null,
            pickup: { label: from, ...(point(booking.pickupCoords) || {}) },
            dropoff: { label: to, ...(point(booking.dropoffCoords) || {}) },
            driverLocation: live && located ? { ...point(driver.currentLocation), updatedAt: driver.locationUpdatedAt } : null,
            startedAt: booking.tripStartedAt || null,
            updatedAt: booking.updatedAt,
        });
    } catch (error) {
        res.status(500).json({ message: 'Could not load this trip.' });
    }
});

module.exports = router;
