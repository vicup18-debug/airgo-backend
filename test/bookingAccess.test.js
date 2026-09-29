const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { bookingAccess } = require('../utils/bookingAccess');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-secret';
const secret = process.env.JWT_SECRET;
const booking = { _id: '507f1f77bcf86cd799439011', userId: '507f191e810c19729de860ea' };

test('phone-verified guest token grants access only to its booking', async () => {
    const token = jwt.sign({ purpose: 'booking-access', bookingId: String(booking._id) }, secret);
    assert.deepEqual(await bookingAccess({ headers: { authorization: `Bearer ${token}` } }, booking), { scope: 'booking' });
    assert.equal(await bookingAccess({ headers: { authorization: `Bearer ${token}` } },
        { ...booking, _id: '507f1f77bcf86cd799439012' }), null);
});

test('an invalid or missing bearer token cannot access the booking', async () => {
    assert.equal(await bookingAccess({ headers: {} }, booking), null);
    assert.equal(await bookingAccess({ headers: { authorization: 'Bearer invalid' } }, booking), null);
});
