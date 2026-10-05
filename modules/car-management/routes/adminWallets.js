const express = require('express');
const axios = require('axios');
const router = express.Router();
const User = require('../../../models/user');
const DriverWalletTransaction = require('../../../models/driverWalletTransaction');
const { authMiddleware, superadminMiddleware } = require('../../../middleware/auth');
const { walletBalance, creditTopUp, adjustBalance, MIN_ONLINE_BALANCE } = require('../../../utils/driverWallet');

// Airgo HQ: every driver-wallet payment (top ups, commissions, refunds, manual adjustments).
router.use(authMiddleware, superadminMiddleware);

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function driversMatching(q) {
    if (!q) return null;
    const pattern = new RegExp(escapeRegex(q.trim()), 'i');
    const drivers = await User.find({ $or: [{ name: pattern }, { email: pattern }, { phoneNumber: pattern }] }).select('_id').limit(200).lean();
    return drivers.map(driver => driver._id);
}

router.get('/transactions', async (req, res) => {
    try {
        const query = {};
        if (['topup', 'debit', 'refund', 'adjustment'].includes(req.query.type)) query.type = req.query.type;
        if (['pending', 'success', 'failed'].includes(req.query.status)) query.status = req.query.status;
        if (req.query.reference) query.reference = String(req.query.reference).trim();
        const driverIds = await driversMatching(req.query.q);
        if (driverIds) query.driverId = { $in: driverIds };
        const limit = Math.min(Number(req.query.limit) || 100, 500);
        const transactions = await DriverWalletTransaction.find(query).sort({ createdAt: -1 }).limit(limit)
            .populate('driverId', 'name email phoneNumber driverWalletBalance').lean();
        const [totals] = await DriverWalletTransaction.aggregate([
            { $match: { status: 'success' } },
            { $group: {
                _id: null,
                topups: { $sum: { $cond: [{ $eq: ['$type', 'topup'] }, '$amount', 0] } },
                commissions: { $sum: { $cond: [{ $eq: ['$type', 'debit'] }, '$amount', 0] } },
                refunds: { $sum: { $cond: [{ $eq: ['$type', 'refund'] }, '$amount', 0] } },
                adjustments: { $sum: { $cond: [{ $eq: ['$type', 'adjustment'] }, '$amount', 0] } }
            } }
        ]);
        const pending = await DriverWalletTransaction.countDocuments({ type: 'topup', status: 'pending' });
        res.json({
            transactions: transactions.map(item => ({
                ...item,
                driver: item.driverId ? {
                    _id: item.driverId._id, name: item.driverId.name, email: item.driverId.email,
                    phoneNumber: item.driverId.phoneNumber, balance: walletBalance(item.driverId)
                } : null,
                driverId: item.driverId?._id || item.driverId
            })),
            summary: { ...(totals || { topups: 0, commissions: 0, refunds: 0, adjustments: 0 }), pendingTopups: pending },
            minimumOnlineBalance: MIN_ONLINE_BALANCE
        });
    } catch (error) {
        res.status(500).json({ message: 'Could not load wallet payments.', error: error.message });
    }
});

router.get('/drivers', async (req, res) => {
    try {
        const pattern = req.query.q ? new RegExp(escapeRegex(String(req.query.q).trim()), 'i') : null;
        const filter = pattern ? { $or: [{ name: pattern }, { email: pattern }, { phoneNumber: pattern }] } : { role: 'driver' };
        const drivers = await User.find(filter).select('name email phoneNumber driverWalletBalance isOnline role').sort({ name: 1 }).limit(50).lean();
        res.json({ drivers: drivers.map(driver => ({ ...driver, balance: walletBalance(driver) })) });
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
        const secret = (process.env.PAYSTACK_SECRET_KEY || '').trim();
        if (!secret) return res.status(503).json({ message: 'Paystack is not configured.' });
        let data;
        try {
            const response = await axios.get(`https://api.paystack.co/transaction/verify/${encodeURIComponent(transaction.reference)}`,
                { headers: { Authorization: `Bearer ${secret}` }, timeout: 10000 });
            data = response.data?.data;
        } catch (error) {
            if (error.response?.status === 400 || error.response?.status === 404) {
                return res.json({ status: 'pending', message: 'Paystack has no completed payment for this reference.' });
            }
            throw error;
        }
        if (data?.status === 'success') {
            const result = await creditTopUp(transaction.reference, data.requested_amount || data.amount);
            if (result.reason === 'amount_mismatch') return res.status(409).json({ message: `Paystack shows ₦${(data.amount / 100).toLocaleString('en-NG')}, less than the top up amount.` });
            await DriverWalletTransaction.updateOne({ _id: transaction._id }, { $set: { createdBy: req.user.email || '' } });
            return res.json({ status: 'success', message: 'Payment confirmed and credited.', balance: result.balance });
        }
        if (['failed', 'abandoned', 'reversed'].includes(data?.status)) {
            await DriverWalletTransaction.updateOne({ _id: transaction._id, status: 'pending' }, { $set: { status: 'failed', completedAt: new Date() } });
            return res.json({ status: 'failed', message: `Paystack marks this payment as ${data.status}.` });
        }
        res.json({ status: 'pending', message: `Paystack status: ${data?.status || 'unknown'}.` });
    } catch (error) {
        res.status(502).json({ message: 'Could not verify with Paystack.', error: error.response?.data?.message || error.message });
    }
});

// Manual credit or debit, e.g. a driver paid but the top up did not reach the wallet.
router.post('/drivers/:driverId/adjust', async (req, res) => {
    try {
        const reason = String(req.body.reason || '').trim();
        if (!reason) return res.status(400).json({ message: 'Give a reason for the adjustment.' });
        const result = await adjustBalance(req.params.driverId, req.body.amount, reason, req.user.email);
        res.json({ message: 'Wallet updated.', ...result });
    } catch (error) {
        res.status(400).json({ message: error.message || 'Could not adjust the wallet.' });
    }
});

module.exports = router;
