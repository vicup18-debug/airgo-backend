const test = require('node:test');
const assert = require('node:assert/strict');
const {
    CAR_HIRE_REPLY_WINDOW_MS, CUSTOMER_REPLY_WINDOW_MS, counterBlockReason, customerReplyDeadline, expiredCustomerReplyQuery, recordCounter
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

test('a ride price waiting on the customer cancels after 10 minutes, a car-hire price after 12 hours', () => {
    const sent = new Date('2026-10-09T12:00:00.000Z');
    const booking = { rideRequestId: 'r1', offerStatus: 'Pending Client', negotiationUpdatedAt: sent };
    assert.equal(customerReplyDeadline(booking).getTime(), sent.getTime() + CUSTOMER_REPLY_WINDOW_MS);
    assert.equal(customerReplyDeadline({ ...booking, offerStatus: 'Pending Partner' }), null);
    const hire = { itemType: 'car', isOffer: true, offerStatus: 'Pending Client', negotiationUpdatedAt: sent };
    assert.equal(customerReplyDeadline(hire).getTime(), sent.getTime() + CAR_HIRE_REPLY_WINDOW_MS);
    const query = expiredCustomerReplyQuery(new Date(sent.getTime() + CUSTOMER_REPLY_WINDOW_MS + 1000));
    assert.equal(query.offerStatus, 'Pending Client');
    const [rides, hires] = query.$or;
    assert.ok(rides.$or[0].negotiationUpdatedAt.$lt > sent);
    assert.ok(hires.$and[1].$or[0].negotiationUpdatedAt.$lt < sent);
});

test("a car-hire owner's opening price is not one of their two counters", () => {
    const booking = { itemType: 'car', isOffer: true, offerStatus: 'Pending Partner', clientCounterCount: 0, driverCounterCount: 0 };
    assert.equal(counterBlockReason(booking, 'driver'), null);
    recordCounter(booking, 'driver');
    assert.equal(booking.driverCounterCount, 0);
    assert.ok(booking.ownerPricedAt instanceof Date);
    booking.offerStatus = 'Pending Partner';
    recordCounter(booking, 'driver');
    recordCounter(booking, 'driver');
    assert.match(counterBlockReason(booking, 'driver'), /customer's price/);
});
