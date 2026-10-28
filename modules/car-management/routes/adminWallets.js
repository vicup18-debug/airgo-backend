const express = require('express');
const router = express.Router();
const User = require('../../../models/user');
const DriverWalletTransaction = require('../../../models/driverWalletTransaction');
const { authMiddleware, superadminMiddleware } = require('../../../middleware/auth');
const { walletBalance, verifyTopUp, adjustBalance, MIN_ONLINE_BALANCE } = require('../../../utils/driverWallet');
const AuditLog = require('../../../models/auditLog');
const AppMembership = require('../../../models/appMembership');
const mongoose = require('mongoose');
const { requireDisbursementPin } = require('../../../utils/disbursementPin');

// Airgo HQ: every driver-wallet payment (top ups, commissions, refunds, manual adjustments).
router.use(authMiddleware, superadminMiddleware);

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Only Airgo Drive drivers and dispatch riders have a prepaid wallet. Customers, hotel partners and car
// owners don't, so they never appear here and their accounts can't be credited or debited.
async function walletHolders() {
    const memberIds = await AppMembership.distinct('userId', { app: 'vehicle', role: { $in: ['driver', 'dispatcher'] } });
    return { isDeleted: { $ne: true }, $or: [{ role: 'driver' }, { _id: { $in: memberIds } }] };
}

async function driversMatching(q) {
    if (!q) return null;
    const pattern = new RegExp(escapeRegex(q.trim()), 'i');
    const drivers = await User.find({ $or: [{ name: pattern }, { email: pattern }, { phoneNumber: pattern }] }).select('_id').limit(200).lean();
    return drivers.map(driver => driver._id);
}

router.get('/transactions', async (req, res) => {
    try {
        const query = {};
        if (['topup', 'debit', 'refund', 'adjustment', 'bonus', 'transfer'].includes(req.query.type)) query.type = req.query.type;
        if (['pending', 'success', 'failed'].includes(req.query.status)) query.status = req.query.status;
        if (req.query.reference) query.reference = String(req.query.reference).trim();
        const driverIds = await driversMatching(req.query.q);
        if (driverIds) query.driverId = { $in: driverIds };
        const limit = Math.min(Number(req.query.limit) || 100, 500);
        const transactions = await DriverWalletTransaction.find(query).sort({ createdAt: -1 }).limit(limit)
            .populate('driverId', 'name email phoneNumber driverWalletBalance driverBonusBalance').lean();
        const [totals] = await DriverWalletTransaction.aggregate([
            { $match: { status: 'success' } },
            { $group: {
                _id: null,
                topups: { $sum: { $cond: [{ $eq: ['$type', 'topup'] }, '$amount', 0] } },
                commissions: { $sum: { $cond: [{ $eq: ['$type', 'debit'] }, '$amount', 0] } },
                refunds: { $sum: { $cond: [{ $eq: ['$type', 'refund'] }, '$amount', 0] } },
                adjustments: { $sum: { $cond: [{ $eq: ['$type', 'adjustment'] }, '$amount', 0] } },
                bonuses: { $sum: { $cond: [{ $eq: ['$type', 'bonus'] }, '$amount', 0] } },
                bonusMoved: { $sum: { $cond: [{ $and: [{ $eq: ['$type', 'transfer'] }, { $eq: ['$wallet', 'main'] }] }, '$amount', 0] } }
            } }
        ]);
        const pending = await DriverWalletTransaction.countDocuments({ type: 'topup', status: 'pending' });
        res.json({
            transactions: transactions.map(item => ({
                ...item,
                driver: item.driverId ? {
                    _id: item.driverId._id, name: item.driverId.name, email: item.driverId.email,
                    phoneNumber: item.driverId.phoneNumber, balance: walletBalance(item.driverId),
                    bonusBalance: Math.max(0, Number(item.driverId.driverBonusBalance) || 0)
                } : null,
                driverId: item.driverId?._id || item.driverId
            })),
            summary: { ...(totals || { topups: 0, commissions: 0, refunds: 0, adjustments: 0, bonuses: 0, bonusMoved: 0 }), pendingTopups: pending },
            minimumOnlineBalance: MIN_ONLINE_BALANCE
        });
    } catch (error) {
        res.status(500).json({ message: 'Could not load wallet payments.', error: error.message });
    }
});

router.get('/drivers', async (req, res) => {
    try {
        const pattern = req.query.q ? new RegExp(escapeRegex(String(req.query.q).trim()), 'i') : null;
        const holders = await walletHolders();
        const filter = pattern ? { $and: [holders, { $or: [{ name: pattern }, { email: pattern }, { phoneNumber: pattern }] }] } : holders;
        const drivers = await User.find(filter).select('name email phoneNumber driverWalletBalance driverBonusBalance isOnline role').sort({ name: 1 }).limit(50).lean();
        res.json({ drivers: drivers.map(driver => ({ ...driver, balance: walletBalance(driver), bonusBalance: Math.max(0, Number(driver.driverBonusBalance) || 0) })) });
    } catch (error) {
        res.status(500).json({ message: 'Could not load drivers.', error: error.message });
    }
});

// Re-check a top-up with Paystack and credit it if it went through (for "I paid but my wallet is empty").
router.post('/transactions/:reference/verify', async (req, res) => {
    try {
        const transaction = await DriverWalletTransaction.findOne({ reference: req.params.reference, type: 'topup' });
        if (!transaction) return res.status(404).json({ message: 'Top up not found.' });
        if (transaction.status === 'success') return res.json({ status: 'success', message: 'Already credited.', transaction });
        if (!(process.env.PAYSTACK_SECRET_KEY || '').trim()) return res.status(503).json({ message: 'Paystack is not configured.' });
        const checked = await verifyTopUp(transaction.reference);
        if (checked.status === 'amount_mismatch') return res.status(409).json({ message: 'Paystack shows less than the top up amount.' });
        if (checked.status === 'success') {
            await DriverWalletTransaction.updateOne({ _id: transaction._id }, { $set: { createdBy: req.user.email || '' } });
            return res.json({ status: 'success', message: 'Payment confirmed and credited.', balance: checked.balance });
        }
        if (checked.status === 'failed') return res.json({ status: 'failed', message: `Paystack marks this payment as ${checked.paystackStatus}.` });
        res.json({ status: 'pending', message: `Paystack status: ${checked.paystackStatus || 'not started'}.` });
    } catch (error) {
        res.status(502).json({ message: 'Could not verify with Paystack.', error: error.response?.data?.message || error.message });
    }
});

// Manual credit or debit, e.g. a driver paid but the top up did not reach the wallet.
// Needs the admin's disbursement PIN, like every other admin money movement.
router.post('/drivers/:driverId/adjust', requireDisbursementPin('driver_wallet_adjust'), async (req, res) => {
    try {
        const reason = String(req.body.reason || '').trim();
        if (!reason) return res.status(400).json({ message: 'Give a reason for the adjustment.' });
        if (!mongoose.isValidObjectId(req.params.driverId)) return res.status(404).json({ message: 'Driver not found.' });
        const holder = await User.exists({ $and: [{ _id: req.params.driverId }, await walletHolders()] });
        if (!holder) {
            return res.status(400).json({
                code: 'NOT_A_WALLET_HOLDER',
                message: 'Only Airgo Drive drivers and dispatch riders have a wallet. This account is not one, so it cannot be credited or debited.'
            });
        }
        const result = await adjustBalance(req.params.driverId, req.body.amount, reason, req.user.email);
        const admin = req.identity || req.user;
        await AuditLog.create({
            actorId: String(admin._id), actorEmail: admin.email, actorName: admin.name, actorRole: admin.role,
            action: 'DRIVER_WALLET_ADJUSTED',
            details: { driverId: req.params.driverId, amount: Number(req.body.amount), reason }
        }).catch(err => console.error('Audit log failed:', err.message));
        res.json({ message: 'Wallet updated.', ...result });
    } catch (error) {
        res.status(400).json({ message: error.message || 'Could not adjust the wallet.' });
    }
});

module.exports = router;
