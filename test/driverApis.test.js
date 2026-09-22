const test = require('node:test');
const assert = require('node:assert/strict');
const Booking = require('../models/booking');
const { periodStart, dateKey, onlineMinutesToday, payoutSummary, parseLimit } = require('../utils/driverMetrics');

test('driver reporting periods produce bounded start dates', () => {
    const now = new Date('2026-09-22T12:00:00.000Z');
    assert.equal(periodStart('today', now).toISOString(), '2026-09-21T23:00:00.000Z');
    assert.equal(periodStart('week', now).toISOString(), '2026-09-15T12:00:00.000Z');
    assert.equal(periodStart('month', now).toISOString(), '2026-08-22T12:00:00.000Z');
    assert.equal(periodStart('all', now), null);
    assert.throws(() => periodStart('year', now));
});

test('online minutes include the current session and reset stale daily totals', () => {
    const now = new Date('2026-09-22T12:00:00.000Z');
    assert.equal(dateKey(now), '2026-09-22');
    assert.equal(onlineMinutesToday({
        isOnline: true,
        onlineSince: new Date('2026-09-22T11:30:00.000Z'),
        onlineMinutesToday: 15,
        onlineMinutesDate: '2026-09-22'
    }, now), 45);
    assert.equal(onlineMinutesToday({
        isOnline: false,
        onlineMinutesToday: 80,
        onlineMinutesDate: '2026-09-21'
    }, now), 0);
});

test('payout summary separates pending, paid, and failed earnings', () => {
    assert.deepEqual(payoutSummary([
        { driverPayoutAmount: 1000, payoutStatus: 'pending' },
        { driverPayoutAmount: 2000, payoutStatus: 'processing' },
        { driverPayoutAmount: 3000, payoutStatus: 'success' },
        { driverPayoutAmount: 400, payoutStatus: 'failed' }
    ]), { totalEarnings: 6400, pending: 3000, paidOut: 3000, failed: 400 });
    assert.equal(parseLimit('500'), 100);
    assert.equal(parseLimit('bad'), 20);
});

test('booking status supports the complete driver payout lifecycle', () => {
    const booking = new Booking({
        userId: '507f191e810c19729de860ea', itemId: 'taxi_ride', itemName: 'Test ride',
        itemType: 'car', partnerId: '507f191e810c19729de860eb', checkIn: '2026-09-22',
        checkOut: '2026-09-22', totalPrice: '3000', status: 'Completed & Awaiting Disbursement'
    });
    assert.equal(booking.validateSync(), undefined);
});
