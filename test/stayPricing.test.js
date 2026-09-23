const test = require('node:test');
const assert = require('node:assert/strict');
const { parseStayDates, remainingRooms, stayPrice, parseRoomCount } = require('../utils/stayPricing');
const { normalizePhone } = require('../modules/client/routes/phone');

test('quotes the same 11% processing fee and nightly rate used by booking creation', () => {
    const room = { pricePerNight: 100000, discountPercentage: 10 };
    assert.deepEqual(stayPrice(room, 3, 2), {
        nightlyRate: 90000, roomCost: 540000, processingFee: 19800, total: 559800
    });
    assert.deepEqual(stayPrice(room, 4, 1), {
        nightlyRate: 90000, roomCost: 360000, processingFee: 19800, total: 379800
    });
});

test('remaining inventory is constrained by the busiest night', () => {
    const room = { isApproved: true, totalAllocated: 4,
        bookedDates: [{ date: '2026-12-01', count: 1 }, { date: '2026-12-02', count: 3 }] };
    assert.equal(remainingRooms(room, ['2026-12-01', '2026-12-02']), 1);
    assert.equal(remainingRooms({ ...room, isActive: false }, ['2026-12-01']), 0);
});

test('rejects invalid date ranges and room quantities before quoting', () => {
    assert.throws(() => parseStayDates('2026-02-30', '2026-03-02'));
    assert.throws(() => parseStayDates('2026-12-02', '2026-12-01'));
    assert.throws(() => parseRoomCount('2.5'));
    assert.equal(parseStayDates('2026-12-01', '2026-12-03').nights, 2);
});

test('normalizes checkout phone input to the E.164 number used by SMS verification', () => {
    assert.equal(normalizePhone('0803 123 4567'), '+2348031234567');
    assert.equal(normalizePhone('+234 803 123 4567'), '+2348031234567');
    assert.throws(() => normalizePhone('0803 123'));
});
