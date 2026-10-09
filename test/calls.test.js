const test = require('node:test');
const assert = require('node:assert/strict');

const Call = require('../models/call');
const {
    CALLEE_UID,
    CALLER_UID,
    RING_TIMEOUT_MS,
    bookingAllowsCalls,
    callParties,
    joinDetails,
    publicCall,
    ringExpired,
    rtcToken
} = require('../utils/calls');

const customer = '507f191e810c19729de860ea';
const driver = '507f191e810c19729de860eb';
const partner = '507f191e810c19729de860ec';

test('customer calls the assigned driver, or the partner when no driver is set', () => {
    assert.deepEqual(callParties({ userId: customer, partnerId: partner, driverId: driver }, customer),
        { role: 'client', myApp: 'client', otherId: driver, otherApp: 'vehicle' });
    assert.deepEqual(callParties({ userId: customer, partnerId: partner }, customer),
        { role: 'client', myApp: 'client', otherId: partner, otherApp: 'vehicle' });
});

test('driver and partner call the customer; strangers cannot call', () => {
    const booking = { userId: customer, partnerId: partner, driverId: driver };
    assert.equal(callParties(booking, driver).otherId, customer);
    assert.equal(callParties(booking, partner).otherId, customer);
    assert.equal(callParties(booking, partner).otherApp, 'client');
    assert.equal(callParties(booking, '507f191e810c19729de860ff'), null);
    assert.equal(callParties({ userId: customer, partnerId: customer }, customer), null);
});

test('calls are refused on finished or declined bookings', () => {
    assert.equal(bookingAllowsCalls({ status: 'Trip Started' }), true);
    assert.equal(bookingAllowsCalls({ status: 'Accepted', offerStatus: 'Accepted' }), true);
    assert.equal(bookingAllowsCalls({ status: 'Cancelled' }), false);
    assert.equal(bookingAllowsCalls({ status: 'Accepted', offerStatus: 'Rejected' }), false);
});

test('a ringing call becomes missed after the ring timeout', () => {
    const now = new Date('2026-10-09T12:00:00.000Z');
    const fresh = { status: 'ringing', createdAt: new Date(now.getTime() - RING_TIMEOUT_MS + 1000) };
    const old = { status: 'ringing', createdAt: new Date(now.getTime() - RING_TIMEOUT_MS - 1000) };
    assert.equal(ringExpired(fresh, now), false);
    assert.equal(ringExpired(old, now), true);
    assert.equal(ringExpired({ ...old, status: 'active' }, now), false);
});

test('tokens are only issued when Agora is configured', () => {
    const saved = { id: process.env.AGORA_APP_ID, cert: process.env.AGORA_APP_CERTIFICATE };
    try {
        delete process.env.AGORA_APP_ID;
        delete process.env.AGORA_APP_CERTIFICATE;
        assert.equal(rtcToken('airgo_test', CALLER_UID), null);

        process.env.AGORA_APP_ID = '0123456789abcdef0123456789abcdef';
        process.env.AGORA_APP_CERTIFICATE = 'fedcba9876543210fedcba9876543210';
        const details = joinDetails({ channel: 'airgo_test' }, CALLEE_UID);
        assert.equal(details.channel, 'airgo_test');
        assert.equal(details.uid, 2);
        assert.match(details.token, /^007/);
    } finally {
        if (saved.id === undefined) delete process.env.AGORA_APP_ID; else process.env.AGORA_APP_ID = saved.id;
        if (saved.cert === undefined) delete process.env.AGORA_APP_CERTIFICATE; else process.env.AGORA_APP_CERTIFICATE = saved.cert;
    }
});

test('each side sees the other person in the call summary', () => {
    const call = new Call({
        bookingId: 'b1', callerId: customer, callerName: 'Ada', callerApp: 'client',
        calleeId: driver, calleeName: 'Musa', calleeApp: 'vehicle', channel: 'airgo_x'
    });
    assert.equal(call.validateSync(), undefined);
    assert.equal(publicCall(call, customer).otherName, 'Musa');
    assert.equal(publicCall(call, customer).isCaller, true);
    assert.equal(publicCall(call, driver).otherName, 'Ada');
    assert.equal(publicCall(call, driver).isCaller, false);
    assert.equal(publicCall(call, driver).status, 'ringing');
});
