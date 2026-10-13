const test = require('node:test');
const assert = require('node:assert/strict');
const {
    CUSTOMER_REPLY_WINDOW_MS, counterBlockReason, customerReplyDeadline, expiredCustomerReplyQuery, recordCounter
} = require('../utils/negotiation');

test('each side gets two counter-offers on a ride or delivery, then only accept or decline', () => {
    const booking = { rideRequestId: 'r1', clientCounterCount: 1, driverCounterCount: 0 };
    assert.equal(counterBlockReason(booking, 'client'), null);
    recordCounter(booking, 'client');
    assert.equal(booking.clientCounterCount, 2);
    assert.match(counterBlockReason(booking, 'client'), /both of your counter-offers/);
    recordCounter(booking, 'driver');
    assert.equal(counterBlockReason(booking, 'driver'), null);
    recordCounter(booking, 'driver');
    assert.match(counterBlockReason(booking, 'driver'), /customer's price/);
    assert.ok(booking.negotiationUpdatedAt instanceof Date);
});

test('stays keep unlimited counters, while car hire offer bookings enforce limits', () => {
    assert.equal(counterBlockReason({ itemType: 'room', clientCounterCount: 9 }, 'client'), null);
    const carHire = { itemType: 'car', isOffer: true, clientCounterCount: 2 };
    assert.match(counterBlockReason(carHire, 'client'), /both of your counter-offers/);
});

test('a price waiting on the customer cancels after 10 minutes', () => {
    const sent = new Date('2026-10-09T12:00:00.000Z');
    const booking = { rideRequestId: 'r1', offerStatus: 'Pending Client', negotiationUpdatedAt: sent };
    assert.equal(customerReplyDeadline(booking).getTime(), sent.getTime() + CUSTOMER_REPLY_WINDOW_MS);
    assert.equal(customerReplyDeadline({ ...booking, offerStatus: 'Pending Partner' }), null);
    const query = expiredCustomerReplyQuery(new Date(sent.getTime() + CUSTOMER_REPLY_WINDOW_MS + 1000));
    assert.equal(query.offerStatus, 'Pending Client');
    const cutoff = query.$and?.[0]?.$or?.[0]?.negotiationUpdatedAt?.$lt;
    assert.ok(cutoff > sent);
});
