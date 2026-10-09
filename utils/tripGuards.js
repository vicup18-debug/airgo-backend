const Booking = require('../models/booking');
const RideRequest = require('../models/rideRequest');

const ONGOING_TRIP_STATUSES = ['Trip Started', 'Trip End Pending', 'Trip Start Pending'];

const AWAITING_TRIP_STATUSES = [
    'Paid',
    'Paid - Escrow Secured',
    'Approved for Disbursement',
    'Confirmed',
    'Accepted'
];

const NEGOTIATION_STATUSES = ['Pending Partner', 'Pending Client'];
// A price negotiation nobody has touched for this long is abandoned: it no longer blocks new
// requests and the clean-up job in rideRequest.js cancels it.
const NEGOTIATION_TTL_MS = 30 * 60 * 1000;
const liveNegotiationSince = () => new Date(Date.now() - NEGOTIATION_TTL_MS);

function buildExcludeId(excludeId) {
    if (!excludeId) return {};
    return { _id: { $ne: excludeId } };
}

async function getDriverBidBlockReason(driverId, options = {}) {
    const { excludeBookingId, excludeRideRequestId } = options;
    const bookingExclude = buildExcludeId(excludeBookingId);
    const rideExclude = buildExcludeId(excludeRideRequestId);

    const ongoingTrip = await Booking.findOne({
        driverId,
        itemType: 'car',
        status: { $in: ONGOING_TRIP_STATUSES },
        ...bookingExclude
    });
    if (ongoingTrip) {
        return 'You have an ongoing trip in progress. Complete it before bidding on new rides.';
    }

    const activeNegotiation = await Booking.findOne({
        driverId,
        itemType: 'car',
        isOffer: true,
        offerStatus: { $in: NEGOTIATION_STATUSES },
        status: { $nin: ['Archived', 'Cancelled'] },
        updatedAt: { $gte: liveNegotiationSince() },
        ...bookingExclude
    });
    if (activeNegotiation) {
        return 'You have an active price negotiation. Resolve it first before bidding on new rides.';
    }

    const awaitingTrip = await Booking.findOne({
        driverId,
        itemType: 'car',
        status: { $in: AWAITING_TRIP_STATUSES },
        ...bookingExclude
    });
    if (awaitingTrip) {
        return 'You have an active trip awaiting completion. Finish it before accepting new dispatches.';
    }

    const activeBidElsewhere = await RideRequest.findOne({
        status: 'pending',
        'driverOffers.driverId': driverId,
        ...rideExclude
    });
    if (activeBidElsewhere) {
        return 'You already have an active bid on another ride. Resolve it before bidding on new rides.';
    }

    return null;
}

async function getClientBidBlockReason(userId, options = {}) {
    const { excludeRideRequestId, excludeBookingId } = options;
    const bookingExclude = buildExcludeId(excludeBookingId);
    const rideExclude = buildExcludeId(excludeRideRequestId);

    const ongoingTrip = await Booking.findOne({
        userId,
        itemType: 'car',
        status: { $in: ONGOING_TRIP_STATUSES },
        ...bookingExclude
    });
    if (ongoingTrip) {
        return 'You have an ongoing trip. Complete it before requesting another ride.';
    }

    const pendingRequest = await RideRequest.findOne({
        userId,
        status: 'pending',
        ...rideExclude
    });
    if (pendingRequest) {
        return 'You already have an active ride request. Cancel or complete it before starting a new one.';
    }

    const activeNegotiation = await Booking.findOne({
        userId,
        itemType: 'car',
        isOffer: true,
        offerStatus: { $in: NEGOTIATION_STATUSES },
        status: { $nin: ['Archived', 'Cancelled'] },
        updatedAt: { $gte: liveNegotiationSince() },
        ...bookingExclude
    });
    if (activeNegotiation) {
        return 'You have an active price negotiation. Resolve it before starting a new ride request.';
    }

    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);

    const awaitingTrip = await Booking.findOne({
        userId,
        itemType: 'car',
        status: { $in: [...AWAITING_TRIP_STATUSES, 'Pending Escrow'] },
        // Only block if the booking is recent (created within the last 2 hours for Pending Escrow)
        $or: [
            { status: { $in: AWAITING_TRIP_STATUSES } },
            { status: 'Pending Escrow', createdAt: { $gte: twoHoursAgo } }
        ],
        ...bookingExclude
    });
    if (awaitingTrip) {
        return 'You have an active trip in progress. Complete or cancel it before starting a new ride request.';
    }

    return null;
}

module.exports = {
    ONGOING_TRIP_STATUSES,
    AWAITING_TRIP_STATUSES,
    NEGOTIATION_STATUSES,
    NEGOTIATION_TTL_MS,
    liveNegotiationSince,
    getDriverBidBlockReason,
    getClientBidBlockReason
};
