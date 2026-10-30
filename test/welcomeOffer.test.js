const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../models/user');
const Booking = require('../models/booking');
const driverWallet = require('../utils/driverWallet');
const firebase = require('../utils/firebase');
const { syncWelcomeOffer } = require('../services/welcomeOffer');

const query = (value) => ({ select() { return this; }, lean: async () => value });

function setup(t, { trip = {}, driverPhone = '08030000001', customerPhone = '08030000002', recent = 0, repeat = null } = {}) {
    const booking = {
        _id: 'b1', driverId: 'd1', userId: 'u1', status: 'Completed', itemName: 'Ride: Maitama ➔ Aso Drive',
        welcomeOffer: { status: 'reserved', discount: 500 },
        tripStartedAt: new Date(Date.now() - 60 * 1000), updatedAt: new Date(), ...trip
    };
    const updates = [];
    const credits = [];
    t.mock.method(Booking, 'findOneAndUpdate', () => query({ ...booking, welcomeOffer: { ...booking.welcomeOffer, status: 'held' } }));
    t.mock.method(Booking, 'findById', () => query(booking));
    t.mock.method(Booking, 'countDocuments', async () => recent);
    t.mock.method(Booking, 'exists', async () => repeat);
    t.mock.method(Booking, 'updateOne', async (filter, change) => { updates.push(change.$set); return {}; });
    t.mock.method(User, 'findById', (id) => query({ phoneNumber: id === 'd1' ? driverPhone : customerPhone }));
    t.mock.method(driverWallet, 'creditBonus', async (driverId, amount) => { credits.push({ driverId, amount }); return { _id: 'w1' }; });
    t.mock.method(firebase, 'sendPushNotification', async () => []);
    return { booking, updates, credits };
}

test('a completed offer trip pays the driver straight away, even a short one', async (t) => {
    const { booking, updates, credits } = setup(t);
    assert.equal(await syncWelcomeOffer(booking), 'credited');
    assert.deepEqual(credits, [{ driverId: 'd1', amount: 500 }]);
    assert.ok(updates.some((set) => set['welcomeOffer.status'] === 'credited'));
    assert.ok(updates.some((set) => /Paid automatically/.test(set['welcomeOffer.note'] || '')));
});

test('a driver riding with their own phone number is held for an admin', async (t) => {
    const { booking, updates, credits } = setup(t, { customerPhone: '+2348030000001' });
    assert.equal(await syncWelcomeOffer(booking), 'held');
    assert.equal(credits.length, 0);
    assert.ok(updates.some((set) => /same phone number/.test(set['welcomeOffer.note'] || '')));
});

test('too many offer trips for one driver in a day are held', async (t) => {
    const { booking, credits } = setup(t, { recent: 5 });
    assert.equal(await syncWelcomeOffer(booking), 'held');
    assert.equal(credits.length, 0);
});
