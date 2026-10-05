const { dateKey, onlineMinutesToday } = require('./driverMetrics');

/** Drivers are taken offline once their wallet gets down to this amount. */
const MIN_ONLINE_BALANCE = Number(process.env.DRIVER_MIN_ONLINE_BALANCE) || 300;
/** Smallest top-up a driver can make. */
const MIN_TOP_UP = Number(process.env.DRIVER_MIN_TOP_UP) || 1000;
const MAX_TOP_UP = 1000000;

const walletBalance = (driver) => Math.max(0, Number(driver?.driverWalletBalance) || 0);
const canGoOnline = (driver) => walletBalance(driver) > MIN_ONLINE_BALANCE;

/** Validates a top-up amount in naira; returns the whole-naira amount or null. */
function topUpAmount(value) {
    const amount = Number(value);
    if (!Number.isInteger(amount) || amount < MIN_TOP_UP || amount > MAX_TOP_UP) return null;
    return amount;
}

/** Switches a driver on/offline and keeps the "online today" minutes correct. Does not save. */
function applyAvailability(driver, isOnline, now = new Date()) {
    const todayKey = dateKey(now);
    if (driver.onlineMinutesDate !== todayKey) {
        driver.onlineMinutesToday = 0;
        driver.onlineMinutesDate = todayKey;
    }
    if (driver.isOnline && !isOnline && driver.onlineSince) {
        driver.onlineMinutesToday = onlineMinutesToday(driver, now);
        driver.onlineSince = undefined;
    } else if (!driver.isOnline && isOnline) driver.onlineSince = now;
    driver.isOnline = isOnline;
    return driver;
}

/**
 * Credits a successful Paystack top-up exactly once (status poll and webhook can both call this)
 * and puts the driver online automatically once the balance reaches the minimum.
 * paidKobo is what Paystack says was charged. It must cover the amount the driver chose; it can be
 * higher when Paystack fees are passed on to the payer (common for bank transfers).
 */
async function creditTopUp(reference, paidKobo) {
    const User = require('../models/user');
    const DriverWalletTransaction = require('../models/driverWalletTransaction');
    const pending = await DriverWalletTransaction.findOne({ reference, type: 'topup' });
    if (!pending) return { credited: false, reason: 'not_found' };
    if (pending.status === 'success') return { credited: false, reason: 'already_credited', transaction: pending };
    if (!(Number(paidKobo) >= Math.round(pending.amount * 100))) return { credited: false, reason: 'amount_mismatch' };

    const claimed = await DriverWalletTransaction.findOneAndUpdate(
        { _id: pending._id, status: 'pending' },
        { $set: { status: 'success', completedAt: new Date() } },
        { new: true });
    if (!claimed) return { credited: false, reason: 'already_credited', transaction: pending };

    const driver = await User.findByIdAndUpdate(claimed.driverId,
        { $inc: { driverWalletBalance: claimed.amount } }, { new: true });
    if (!driver) return { credited: false, reason: 'driver_not_found' };
    claimed.balanceAfter = walletBalance(driver);
    await claimed.save();
    if (!driver.isOnline && canGoOnline(driver)) {
        applyAvailability(driver, true);
        await driver.save();
    }
    return { credited: true, transaction: claimed, balance: walletBalance(driver), isOnline: driver.isOnline };
}

/** Airgo's share of each ride, taken from the driver's wallet when the ride is accepted. */
const COMMISSION_RATE = 0.11;
// Rides created before the wallet went live keep the old escrow arrangement and are never charged.
// Override with DRIVER_WALLET_COMMISSION_START (an ISO date) to move the switch-over.
const WALLET_COMMISSION_START = new Date(process.env.DRIVER_WALLET_COMMISSION_START || '2026-10-05T00:00:00+01:00');
// A ride is "accepted" once it reaches any of these; 'Pending Escrow' is a counter-offer still being agreed.
const CHARGEABLE_STATUSES = new Set([
    'Accepted', 'Paid', 'Paid - Escrow Secured', 'Confirmed', 'Approved for Disbursement',
    'Trip Start Pending', 'Trip Started', 'Trip End Pending', 'Trip Ended', 'Completed',
    'Completed & Awaiting Disbursement', 'Completed & Disbursed', 'Paid Out'
]);

const fareOf = (booking) => Math.round(Number(String(booking?.totalPrice ?? '').replace(/[^0-9.]/g, '')) || 0);
const commissionFor = (fare) => Math.round(Math.max(0, Number(fare) || 0) * COMMISSION_RATE);
const rideCommission = (booking) => Number(booking.commissionAmount) > 0 ? Math.round(booking.commissionAmount) : commissionFor(fareOf(booking));

function isWalletRide(booking) {
    if (!booking || booking.itemType !== 'car' || !booking.rideRequestId || !booking.driverId) return false;
    const created = booking.createdAt ? new Date(booking.createdAt) : new Date();
    return created >= WALLET_COMMISSION_START;
}

function routeLabel(booking) {
    const route = String(booking.itemName || '').split(': ').slice(1).join(': ') || 'ride';
    return route.replace(/\s*➔\s*/g, ' to ');
}

/** Why a driver may not bid on / accept a ride at this fare, or null if their wallet covers it. */
function walletBlockReason(driver, fare) {
    const balance = walletBalance(driver);
    const commission = commissionFor(fare);
    if (canGoOnline(driver) && balance >= commission) return null;
    const topUp = Math.max(MIN_TOP_UP, commission - balance);
    return `Your wallet balance is too low to take this trip. Top up at least ₦${topUp.toLocaleString('en-NG')} to keep working.`;
}

async function moveBalance(driverId, change) {
    const User = require('../models/user');
    const driver = await User.findByIdAndUpdate(driverId, { $inc: { driverWalletBalance: change } }, { new: true });
    if (driver && driver.isOnline && !canGoOnline(driver)) {
        applyAvailability(driver, false);
        await driver.save();
    }
    return driver;
}

/** Records a wallet entry once per reference; returns null if it already exists. */
async function recordOnce(fields) {
    const DriverWalletTransaction = require('../models/driverWalletTransaction');
    try {
        return await DriverWalletTransaction.create({ ...fields, status: 'success', completedAt: new Date() });
    } catch (error) {
        if (error && error.code === 11000) return null;
        throw error;
    }
}

/** Takes Airgo's commission from the driver's wallet once per accepted ride. */
async function chargeRideCommission(booking) {
    const amount = rideCommission(booking);
    if (!isWalletRide(booking) || amount <= 0) return null;
    const entry = await recordOnce({
        driverId: booking.driverId, type: 'debit', amount, reference: `COM-${booking._id}`,
        description: `Commission · ${routeLabel(booking)}`
    });
    if (!entry) return null;
    const driver = await moveBalance(booking.driverId, -amount);
    entry.balanceAfter = walletBalance(driver);
    await entry.save();
    return entry;
}

/** Gives the commission back when a ride it was taken for is cancelled. */
async function refundRideCommission(booking) {
    const DriverWalletTransaction = require('../models/driverWalletTransaction');
    const charge = await DriverWalletTransaction.findOne({ reference: `COM-${booking._id}`, status: 'success' });
    if (!charge) return null;
    const entry = await recordOnce({
        driverId: charge.driverId, type: 'refund', amount: charge.amount, reference: `REF-${booking._id}`,
        description: `Refund · cancelled ${routeLabel(booking)}`
    });
    if (!entry) return null;
    const driver = await moveBalance(charge.driverId, charge.amount);
    entry.balanceAfter = walletBalance(driver);
    await entry.save();
    return entry;
}

/**
 * Manual credit (positive amount) or debit (negative) by an Airgo admin, e.g. after a complaint.
 * Puts the driver online automatically when a credit lifts them above the minimum.
 */
async function adjustBalance(driverId, amount, reason, adminEmail) {
    const crypto = require('crypto');
    const value = Math.round(Number(amount));
    if (!Number.isFinite(value) || value === 0) throw new Error('Enter an amount other than zero.');
    const entry = await recordOnce({
        driverId, type: 'adjustment', amount: value, reference: `ADJ-${driverId}-${crypto.randomBytes(5).toString('hex')}`,
        description: `${value > 0 ? 'Credit' : 'Debit'} by Airgo · ${String(reason || 'Manual adjustment').slice(0, 120)}`,
        createdBy: adminEmail || ''
    });
    const driver = await moveBalance(driverId, value);
    if (!driver) throw new Error('Driver not found.');
    if (value > 0 && !driver.isOnline && canGoOnline(driver)) {
        applyAvailability(driver, true);
        await driver.save();
    }
    entry.balanceAfter = walletBalance(driver);
    await entry.save();
    return { entry, balance: walletBalance(driver), isOnline: driver.isOnline };
}

/** Called after every booking save: charges on acceptance, refunds on cancellation. */
async function syncRideCommission(booking) {
    if (!isWalletRide(booking)) return null;
    if (booking.status === 'Cancelled') return refundRideCommission(booking);
    if (CHARGEABLE_STATUSES.has(booking.status)) return chargeRideCommission(booking);
    return null;
}

module.exports = {
    MIN_ONLINE_BALANCE, MIN_TOP_UP, MAX_TOP_UP, COMMISSION_RATE, WALLET_COMMISSION_START,
    walletBalance, canGoOnline, topUpAmount, applyAvailability, creditTopUp,
    fareOf, commissionFor, isWalletRide, walletBlockReason, adjustBalance, chargeRideCommission, refundRideCommission, syncRideCommission
};
