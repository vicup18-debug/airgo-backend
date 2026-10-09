// Price negotiation rules for rides and deliveries (bookings made from a ride request).
//
// - The customer and the driver/rider may each counter at most twice; after that, the other side
//   can only accept or decline, so a negotiation cannot go back and forth forever.
// - When a driver or rider is waiting on the customer (their bid or counter-offer), the customer has
//   10 minutes to answer before it is cancelled automatically. The driver can cancel sooner.
const MAX_COUNTERS_PER_SIDE = 2;
const CUSTOMER_REPLY_WINDOW_MS = 10 * 60 * 1000;

const isTripNegotiation = booking => Boolean(booking && booking.rideRequestId);

function countersUsed(booking, side) {
    return Number(side === 'client' ? booking?.clientCounterCount : booking?.driverCounterCount) || 0;
}

/** Why this side may not counter again, or null when it still can. */
function counterBlockReason(booking, side) {
    if (!isTripNegotiation(booking)) return null;
    if (countersUsed(booking, side) < MAX_COUNTERS_PER_SIDE) return null;
    return side === 'client'
        ? 'You have used both of your counter-offers. Accept or decline this price.'
        : "You have used both of your counter-offers. Accept or decline the customer's price.";
}

function recordCounter(booking, side, now = new Date()) {
    if (side === 'client') booking.clientCounterCount = countersUsed(booking, 'client') + 1;
    else booking.driverCounterCount = countersUsed(booking, 'driver') + 1;
    booking.negotiationUpdatedAt = now;
}

/** When a driver's offer waiting on the customer cancels itself (null when nothing is waiting on them). */
function customerReplyDeadline(booking) {
    if (!isTripNegotiation(booking) || booking.offerStatus !== 'Pending Client') return null;
    const since = new Date(booking.negotiationUpdatedAt || booking.updatedAt || Date.now()).getTime();
    return new Date(since + CUSTOMER_REPLY_WINDOW_MS);
}

/** Bookings whose driver offer has waited on the customer longer than the reply window. */
function expiredCustomerReplyQuery(now = new Date()) {
    const cutoff = new Date(now.getTime() - CUSTOMER_REPLY_WINDOW_MS);
    return {
        itemType: 'car', rideRequestId: { $exists: true, $ne: '' },
        offerStatus: 'Pending Client', status: { $nin: ['Cancelled', 'Archived'] },
        $or: [
            { negotiationUpdatedAt: { $lt: cutoff } },
            { negotiationUpdatedAt: { $exists: false }, updatedAt: { $lt: cutoff } }
        ]
    };
}

module.exports = {
    CUSTOMER_REPLY_WINDOW_MS,
    MAX_COUNTERS_PER_SIDE,
    counterBlockReason,
    countersUsed,
    customerReplyDeadline,
    expiredCustomerReplyQuery,
    isTripNegotiation,
    recordCounter
};
