const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../models/user');
const DriverWalletTransaction = require('../models/driverWalletTransaction');
const Booking = require('../models/booking');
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
    t.mock.method(DriverWalletTransaction, 'exists', async ({ reference }) => entries.has(reference));
    t.mock.method(User, 'findById', () => ({ select: () => ({ lean: async () => ({ _id: 'd1' }) }) }));
    t.mock.method(Booking, 'findById', () => ({ select: () => ({ lean: () => Promise.resolve(null) }) }));
    t.mock.method(DriverWalletTransaction, 'countDocuments', async () => 0);
    t.mock.method(User, 'findByIdAndUpdate', async (_id, update) => {
        driver.driverWalletBalance += update.$inc.driverWalletBalance;
        return driver;
    });

    await wallet.syncRideCommission(ride);
    await wallet.syncRideCommission({ ...ride, status: 'Trip Started' });
    assert.equal(driver.driverWalletBalance, 505);
    assert.equal(entries.get('COM-b1').description, 'Commission · Wuse 2 to Jabi');

    await wallet.syncRideCommission({ ...ride, status: 'Cancelled', cancelledBy: 'client' });
    await wallet.syncRideCommission({ ...ride, status: 'Cancelled', cancelledBy: 'client' });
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

test('cancellation refunds follow the two refund cases, the drop-off trail and the weekly limit', async (t) => {
    // Pickup in Wuse 2, drop-off in Jabi (about 4 km apart).
    const PICKUP = [7.4700, 9.0800];
    const DROPOFF = [7.4300, 9.0650];
    const NEAR_PICKUP = [7.4710, 9.0805];
    const now = Date.now();
    const min = (n) => n * 60000;
    const charge = { driverId: 'd9', amount: 440, completedAt: new Date(now - min(5)) };
    const base = {
        _id: 'b9', itemType: 'car', rideRequestId: 'r', driverId: 'd9', status: 'Cancelled', totalPrice: '4000', commissionAmount: 440,
        itemName: 'Taxi Ride: Wuse 2 ➔ Jabi', createdAt: new Date('2026-10-06T10:00:00.000Z'), cancelledAt: new Date(now),
        pickupCoords: { type: 'Point', coordinates: PICKUP }, dropoffCoords: { type: 'Point', coordinates: DROPOFF }
    };
    let driverAt = PICKUP;
    let locatedAt = new Date(now);
    let trail = null;
    let refundsThisWeek = 0;
    t.mock.method(User, 'findById', () => ({ select: () => ({ lean: async () => ({ _id: 'd9', currentLocation: { coordinates: driverAt }, locationUpdatedAt: locatedAt }) }) }));
    t.mock.method(Booking, 'findById', () => ({ select: () => ({ lean: () => Promise.resolve(trail) }) }));
    t.mock.method(DriverWalletTransaction, 'countDocuments', async () => refundsThisWeek);
    const reason = (fields, withCharge = charge) => wallet.refundWithheldReason({ ...base, ...fields }, withCharge);

    // Case 1: change of mind.
    driverAt = [7.50, 9.10]; // driver still on the way
    assert.equal(await reason({ cancelledBy: 'client' }), null, 'customer cancels 5 min after acceptance: refunded');
    assert.equal(await reason({ cancelledBy: 'admin' }), null, 'Airgo cancels early: refunded');
    assert.match(await reason({ cancelledBy: 'client' }, { ...charge, completedAt: new Date(now - min(25)) }), /more than 10 minutes/,
        'customer cancels 25 min after acceptance, driver never arrived (late, or a trip done off the app): kept');
    assert.match(await reason({ cancelledBy: 'partner' }), /driver cancelled the trip/, 'driver backs out: kept');

    // Case 2: at the pickup.
    driverAt = NEAR_PICKUP;
    const arrived = (ago) => ({ driverArrivedAt: new Date(now - min(ago)) });
    locatedAt = new Date(now - min(8)); // last update as they pulled up (a parked phone sends no new location)
    assert.equal(await reason({ cancelledBy: 'partner', ...arrived(7) }), null, 'no-show after 7 min, still at pickup: refunded');
    locatedAt = new Date(now - min(2));
    assert.equal(await reason({ cancelledBy: 'client', ...arrived(1) }), null, 'customer cancels while driver waits at pickup: refunded');
    assert.match(await reason({ cancelledBy: 'partner', ...arrived(2) }), /less than 5 minutes/, 'driver gives up after 2 min: kept');
    locatedAt = new Date(now - min(40));
    assert.match(await reason({ cancelledBy: 'partner', ...arrived(7) }), /no longer at the pickup/, 'no location since well before arrival: kept');
    locatedAt = new Date(now);
    driverAt = [7.45, 9.07];
    assert.match(await reason({ cancelledBy: 'client', ...arrived(15) }), /no longer at the pickup/, 'driver left the pickup with the customer: kept');

    // The drop-off trail beats both cases.
    driverAt = NEAR_PICKUP;
    trail = { reachedPickupAt: new Date(now - min(30)), closestToDropoffMeters: 120 };
    assert.match(await reason({ cancelledBy: 'partner', ...arrived(30) }), /reached the drop-off/, 'drove to the drop-off and came back for a "no-show": kept');
    assert.match(await reason({ cancelledBy: 'client' }), /reached the drop-off/, 'customer cancels after a trip done without pressing anything: kept');
    trail = null;
    driverAt = DROPOFF;
    assert.match(await reason({ cancelledBy: 'client', ...arrived(20) }), /reached the drop-off/, 'at the drop-off when cancelled: kept');
    assert.equal(await reason({ cancelledBy: 'client' }), null, 'accepted from near the drop-off, never went to the pickup, customer cancels early: refunded');

    // Trip started, and the weekly limit.
    assert.match(await reason({ cancelledBy: 'client', tripStartedAt: new Date(now - min(3)) }), /already started/);
    driverAt = [7.50, 9.10];
    refundsThisWeek = 3;
    assert.match(await reason({ cancelledBy: 'client' }), /3 cancellation refunds in the last 7 days/, 'fourth refund in a week: kept');
});

test('Drive location updates record reaching the pickup and the closest approach to the drop-off', async (t) => {
    const ride = { _id: 'b7', pickupCoords: { coordinates: [7.47, 9.08] }, dropoffCoords: { coordinates: [7.43, 9.065] } };
    const updates = [];
    t.mock.method(Booking, 'find', () => ({ select: () => ({ lean: async () => [{ ...ride, ...(updates.length ? { reachedPickupAt: new Date() } : {}) }] }) }));
    t.mock.method(Booking, 'updateOne', async (_filter, update) => { updates.push(update); });
    await wallet.trackRideLocation('d7', [7.50, 9.10]);           // on the way: nothing to record
    assert.equal(updates.length, 0);
    await wallet.trackRideLocation('d7', [7.4705, 9.0802]);       // at the pickup
    assert.ok(updates[0].$set.reachedPickupAt);
    await wallet.trackRideLocation('d7', [7.4301, 9.0651]);       // at the drop-off
    assert.ok(updates[1].$min.closestToDropoffMeters < 50);
});

test('a withheld refund is recorded on the booking, not credited', async (t) => {
    const entries = new Map([['COM-b5', { driverId: 'd5', amount: 440, reference: 'COM-b5', status: 'success', completedAt: new Date() }]]);
    const updates = [];
    let credited = 0;
    t.mock.method(DriverWalletTransaction, 'findOne', async ({ reference }) => entries.get(reference) || null);
    t.mock.method(DriverWalletTransaction, 'exists', async ({ reference }) => entries.has(reference));
    t.mock.method(DriverWalletTransaction, 'countDocuments', async () => 0);
    t.mock.method(DriverWalletTransaction, 'create', async () => { credited += 1; return { save: async () => {} }; });
    t.mock.method(User, 'findById', () => ({ select: () => ({ lean: async () => ({ _id: 'd5' }) }) }));
    t.mock.method(Booking, 'findById', () => ({ select: () => ({ lean: () => Promise.resolve(null) }) }));
    t.mock.method(Booking, 'updateOne', async (filter, update) => { updates.push(update.$set); });
    const result = await wallet.syncRideCommission({
        _id: 'b5', itemType: 'car', rideRequestId: 'r5', driverId: 'd5', status: 'Cancelled', cancelledBy: 'partner',
        totalPrice: '4000', commissionAmount: 440, itemName: 'Taxi Ride: A ➔ B', createdAt: new Date('2026-10-06T10:00:00.000Z')
    });
    assert.equal(result, null);
    assert.equal(credited, 0);
    assert.match(updates[0].commissionRefundWithheld, /driver cancelled/);
});
