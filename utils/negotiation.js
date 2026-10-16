// Price negotiation rules for rides, deliveries (bookings from a ride request) and car hires.
//
// - The customer and the driver/owner may each counter at most twice; after that, the other side
//   can only accept or decline, so a negotiation cannot go back and forth forever. A car-hire
//   owner's first price is their opening price, not a counter.
// - When a driver or owner is waiting on the customer (their bid or counter-offer), the customer has
//   10 minutes to answer a ride or delivery price, and 12 hours to answer a car-hire price, before it
//   is cancelled automatically. The driver/owner can cancel sooner.
const MAX_COUNTERS_PER_SIDE = 2;
const CUSTOMER_REPLY_WINDOW_MS = 10 * 60 * 1000;
const CAR_HIRE_REPLY_WINDOW_MS = 12 * 60 * 60 * 1000;

const isCarHireNegotiation = booking => Boolean(booking && !booking.rideRequestId && booking.itemType === 'car' && booking.isOffer);
// Both ride-request bookings AND car-hire offer bookings are price negotiations.
const isTripNegotiation = booking => Boolean(booking && (booking.rideRequestId || isCarHireNegotiation(booking)));

function countersUsed(booking, side) {
    return Number(side === 'client' ? booking?.clientCounterCount : booking?.driverCounterCount) || 0;
}

/** Why this side may not counter again, or null when it still can. */
function counterBlockReason(booking, side) {
    if (!isTripNegotiation(booking)) return null;
    if (side === 'driver' && isOwnerOpeningPrice(booking)) return null;
    if (countersUsed(booking, side) < MAX_COUNTERS_PER_SIDE) return null;
    return side === 'client'
        ? 'You have used both of your counter-offers. Accept or decline this price.'
        : "You have used both of your counter-offers. Accept or decline the customer's price.";
}

/** A car-hire request the owner has not priced yet: their first price opens the negotiation. */
function isOwnerOpeningPrice(booking) {
    return isCarHireNegotiation(booking) && booking.offerStatus === 'Pending Partner' && !booking.ownerPricedAt &&
        countersUsed(booking, 'client') === 0 && countersUsed(booking, 'driver') === 0;
}

function recordCounter(booking, side, now = new Date()) {
    if (side === 'driver' && isOwnerOpeningPrice(booking)) {
        booking.ownerPricedAt = now;
    } else if (side === 'client') {
        booking.clientCounterCount = countersUsed(booking, 'client') + 1;
    } else {
        booking.driverCounterCount = countersUsed(booking, 'driver') + 1;
    }
    booking.negotiationUpdatedAt = now;
}

const replyWindowMs = booking => isCarHireNegotiation(booking) ? CAR_HIRE_REPLY_WINDOW_MS : CUSTOMER_REPLY_WINDOW_MS;

/** When a driver's offer waiting on the customer cancels itself (null when nothing is waiting on them). */
function customerReplyDeadline(booking) {
    if (!isTripNegotiation(booking) || booking.offerStatus !== 'Pending Client') return null;
    const since = new Date(booking.negotiationUpdatedAt || booking.updatedAt || Date.now()).getTime();
    return new Date(since + replyWindowMs(booking));
}

/** Bookings whose driver/owner offer has waited on the customer longer than its reply window. */
function expiredCustomerReplyQuery(now = new Date()) {
    const waitedSince = cutoff => ({
        $or: [
            { negotiationUpdatedAt: { $lt: cutoff } },
            { negotiationUpdatedAt: { $exists: false }, updatedAt: { $lt: cutoff } }
        ]
    });
    const rideCutoff = new Date(now.getTime() - CUSTOMER_REPLY_WINDOW_MS);
    const hireCutoff = new Date(now.getTime() - CAR_HIRE_REPLY_WINDOW_MS);
    return {
        offerStatus: 'Pending Client', status: { $nin: ['Cancelled', 'Archived'] },
        $or: [
            { rideRequestId: { $exists: true, $ne: '' }, ...waitedSince(rideCutoff) },
            {
                itemType: 'car', isOffer: true,
                $and: [{ $or: [{ rideRequestId: { $exists: false } }, { rideRequestId: '' }, { rideRequestId: null }] }, waitedSince(hireCutoff)]
            }
        ]
    };
}

module.exports = {
    CAR_HIRE_REPLY_WINDOW_MS,
    CUSTOMER_REPLY_WINDOW_MS,
    MAX_COUNTERS_PER_SIDE,
    counterBlockReason,
    countersUsed,
    customerReplyDeadline,
    expiredCustomerReplyQuery,
    isCarHireNegotiation,
    isOwnerOpeningPrice,
    isTripNegotiation,
    recordCounter
};
