const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../models/user');
const DriverWalletTransaction = require('../models/driverWalletTransaction');
const wallet = require('../utils/driverWallet');

test('top-up amounts must be whole naira within the allowed range', () => {
    assert.equal(wallet.topUpAmount(5000), 5000);
    assert.equal(wallet.topUpAmount('2000'), 2000);
    assert.equal(wallet.topUpAmount(1000), 1000);
    assert.equal(wallet.topUpAmount(300), null);
    assert.equal(wallet.topUpAmount(1500.5), null);
    assert.equal(wallet.topUpAmount(2000000), null);
    assert.equal(wallet.topUpAmount('abc'), null);
});

test('drivers go offline once the wallet gets down to ₦300', () => {
    assert.equal(wallet.MIN_ONLINE_BALANCE, 300);
    assert.equal(wallet.MIN_TOP_UP, 1000);
    assert.equal(wallet.canGoOnline({ driverWalletBalance: 300 }), false);
    assert.equal(wallet.canGoOnline({ driverWalletBalance: 301 }), true);
    assert.equal(wallet.canGoOnline({}), false);
});

test('availability changes keep online minutes for the day', () => {
    const now = new Date('2026-10-04T12:00:00.000Z');
    const driver = { isOnline: false, onlineMinutesToday: 10, onlineMinutesDate: '2026-10-04' };
    wallet.applyAvailability(driver, true, now);
    assert.equal(driver.isOnline, true);
    assert.equal(driver.onlineSince, now);
    wallet.applyAvailability(driver, false, new Date('2026-10-04T12:30:00.000Z'));
    assert.equal(driver.isOnline, false);
    assert.equal(driver.onlineMinutesToday, 40);
});

test('a successful top-up is credited once and puts the driver online', async (t) => {
    const transaction = { _id: 't1', driverId: 'd1', amount: 1000, status: 'pending', reference: 'AGD-1', save: async () => {} };
    const driver = { _id: 'd1', driverWalletBalance: 1000, isOnline: false, save: async () => {} };
    let claims = 0;
    t.mock.method(DriverWalletTransaction, 'findOne', async () => transaction);
    t.mock.method(DriverWalletTransaction, 'findOneAndUpdate', async () => {
        claims += 1;
        if (claims > 1) return null;
        transaction.status = 'success';
        return transaction;
    });
    t.mock.method(User, 'findByIdAndUpdate', async () => driver);

    assert.deepEqual((await wallet.creditTopUp('AGD-1', 40000)).reason, 'amount_mismatch');
    const first = await wallet.creditTopUp('AGD-1', 100000);
    assert.equal(first.credited, true);
    assert.equal(first.balance, 1000);
    assert.equal(driver.isOnline, true);
    const again = await wallet.creditTopUp('AGD-1', 100000);
    assert.equal(again.credited, false);
    assert.equal(again.reason, 'already_credited');
});

test('commission is 11% of the fare and gates bids on the wallet balance', () => {
    assert.equal(wallet.commissionFor(4500), 495);
    assert.equal(wallet.fareOf({ totalPrice: '3,000' }), 3000);
    assert.equal(wallet.walletBlockReason({ driverWalletBalance: 1000 }, 4500), null);
    assert.match(wallet.walletBlockReason({ driverWalletBalance: 300 }, 1000), /at least ₦1,000/);
    assert.doesNotMatch(wallet.walletBlockReason({ driverWalletBalance: 300 }, 1000), /₦300/);
    assert.match(wallet.walletBlockReason({ driverWalletBalance: 400 }, 20000), /at least ₦1,800/);
});

test('accepted rides are charged once and refunded once when cancelled', async (t) => {
    const ride = {
        _id: 'b1', itemType: 'car', rideRequestId: 'r1', driverId: 'd1', status: 'Accepted',
        totalPrice: '4,500', commissionAmount: 495, itemName: 'Taxi Ride: Wuse 2 ➔ Jabi',
        createdAt: new Date('2026-10-06T10:00:00.000Z')
    };
    const entries = new Map();
    const driver = { _id: 'd1', driverWalletBalance: 1000, isOnline: true, save: async () => {} };
    t.mock.method(DriverWalletTransaction, 'create', async (fields) => {
        if (entries.has(fields.reference)) throw Object.assign(new Error('dup'), { code: 11000 });
        const entry = { ...fields, save: async () => {} };
        entries.set(fields.reference, entry);
        return entry;
    });
    t.mock.method(DriverWalletTransaction, 'findOne', async ({ reference }) => entries.get(reference) || null);
    t.mock.method(User, 'findByIdAndUpdate', async (_id, update) => {
        driver.driverWalletBalance += update.$inc.driverWalletBalance;
        return driver;
    });

    await wallet.syncRideCommission(ride);
    await wallet.syncRideCommission({ ...ride, status: 'Trip Started' });
    assert.equal(driver.driverWalletBalance, 505);
    assert.equal(entries.get('COM-b1').description, 'Commission · Wuse 2 to Jabi');

    await wallet.syncRideCommission({ ...ride, status: 'Cancelled' });
    await wallet.syncRideCommission({ ...ride, status: 'Cancelled' });
    assert.equal(driver.driverWalletBalance, 1000);

    const oldRide = { ...ride, _id: 'b0', createdAt: new Date('2026-10-01T10:00:00.000Z') };
    assert.equal(await wallet.syncRideCommission(oldRide), null);
});

test('a commission that drops the wallet below the minimum takes the driver offline', async (t) => {
    const driver = { _id: 'd2', driverWalletBalance: 500, isOnline: true, onlineSince: new Date(), save: async () => {} };
    t.mock.method(DriverWalletTransaction, 'create', async (fields) => ({ ...fields, save: async () => {} }));
    t.mock.method(User, 'findByIdAndUpdate', async (_id, update) => {
        driver.driverWalletBalance += update.$inc.driverWalletBalance;
        return driver;
    });
    await wallet.chargeRideCommission({
        _id: 'b2', itemType: 'car', rideRequestId: 'r2', driverId: 'd2', status: 'Accepted',
        totalPrice: '3000', itemName: 'Taxi Ride: A ➔ B', createdAt: new Date('2026-10-06T10:00:00.000Z')
    });
    assert.equal(driver.driverWalletBalance, 170);
    assert.equal(driver.isOnline, false);
});

test('admins can credit or debit a wallet with a reason', async (t) => {
    const driver = { _id: 'd3', driverWalletBalance: 200, isOnline: false, save: async () => {} };
    const created = [];
    t.mock.method(DriverWalletTransaction, 'create', async (fields) => { const entry = { ...fields, save: async () => {} }; created.push(entry); return entry; });
    t.mock.method(User, 'findByIdAndUpdate', async (_id, update) => { driver.driverWalletBalance += update.$inc.driverWalletBalance; return driver; });
    const credit = await wallet.adjustBalance('d3', 1000, 'Paid by transfer, top up missing', 'ops@airgo.ng');
    assert.equal(credit.balance, 1200);
    assert.equal(driver.isOnline, true);
    assert.equal(created[0].type, 'adjustment');
    assert.equal(created[0].createdBy, 'ops@airgo.ng');
    assert.match(created[0].description, /^Credit by Airgo/);
    const debit = await wallet.adjustBalance('d3', -500, 'Duplicate credit', 'ops@airgo.ng');
    assert.equal(debit.balance, 700);
    await assert.rejects(() => wallet.adjustBalance('d3', 0, 'x', 'ops@airgo.ng'));
});

test('a top-up that includes Paystack fees is still credited', async (t) => {
    const transaction = { _id: 't9', driverId: 'd9', amount: 1000, status: 'pending', reference: 'AGD-9', save: async () => {} };
    t.mock.method(DriverWalletTransaction, 'findOne', async () => transaction);
    t.mock.method(DriverWalletTransaction, 'findOneAndUpdate', async () => { transaction.status = 'success'; return transaction; });
    t.mock.method(User, 'findByIdAndUpdate', async () => ({ _id: 'd9', driverWalletBalance: 1000, isOnline: true, save: async () => {} }));
    const result = await wallet.creditTopUp('AGD-9', 101500);
    assert.equal(result.credited, true);
});

test('a top-up that is still being paid is not marked failed, and a late success is credited', async (t) => {
    const axios = require('axios');
    process.env.PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY || 'sk_test_x';
    const transaction = { _id: 't7', reference: 'AGD-d7-abc', driverId: 'd7', amount: 2000, status: 'pending', type: 'topup', save: async () => {} };
    const updates = [];
    t.mock.method(DriverWalletTransaction, 'findOne', async () => transaction);
    t.mock.method(DriverWalletTransaction, 'updateOne', async (...args) => { updates.push(args); });
    let paystackStatus = 'abandoned';
    t.mock.method(axios, 'get', async () => ({ data: { data: { status: paystackStatus, amount: 200000 } } }));

    assert.equal((await wallet.verifyTopUp('AGD-d7-abc')).status, 'pending');
    assert.equal(updates.length, 0, 'an unpaid checkout must not be marked failed');

    let claimedFilter;
    t.mock.method(DriverWalletTransaction, 'findOneAndUpdate', async (filter) => { claimedFilter = filter; transaction.status = 'success'; return transaction; });
    t.mock.method(User, 'findByIdAndUpdate', async () => ({ _id: 'd7', driverWalletBalance: 2000, isOnline: true, save: async () => {} }));
    paystackStatus = 'success';
    const result = await wallet.verifyTopUp('AGD-d7-abc');
    assert.equal(result.status, 'success');
    assert.deepEqual(claimedFilter.status, { $in: ['pending', 'failed'] });
});
