const express = require('express');
const axios = require('axios');
const router = express.Router();
const User = require('../../models/user');
const { authMiddleware, superadminMiddleware } = require('../../middleware/auth');

const PUSH_APPS = new Set(['client', 'vehicle', 'property']);
const PUSH_PLATFORMS = new Set(['android', 'ios']);
const PUSH_PROVIDERS = new Set(['expo', 'fcm', 'apns']);

function validPushToken(token, provider) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 4096) return false;
    if (provider === 'expo') return /^(ExponentPushToken|ExpoPushToken)\[[^\]]+\]$/.test(token);
    return !/[\s<>]/.test(token);
}

router.post('/push-tokens', authMiddleware, async (req, res) => {
    try {
        const token = typeof req.body.token === 'string' ? req.body.token.trim() : '';
        const provider = req.body.provider || 'expo';
        const platform = req.body.platform;
        const app = req.body.app || 'client';
        if (!PUSH_PROVIDERS.has(provider) || !PUSH_PLATFORMS.has(platform) || !PUSH_APPS.has(app) ||
            !validPushToken(token, provider)) {
            return res.status(400).json({ error: 'A valid push token, provider, platform, and app are required.' });
        }

        // A device token must belong to only one signed-in account at a time.
        await User.updateMany({ 'pushTokens.token': token }, { $pull: { pushTokens: { token } } });
        const user = await User.findByIdAndUpdate(req.user._id, {
            $push: { pushTokens: { $each: [{ token, provider, platform, app, updatedAt: new Date() }], $slice: -10 } }
        }, { new: true, select: '_id' });
        if (!user) return res.status(404).json({ error: 'User not found.' });
        res.status(200).json({ message: 'Push token registered successfully.' });
    } catch (error) {
        console.error('Push token registration error:', error);
        res.status(500).json({ error: 'Server error registering push token.' });
    }
});

// Sends a test notification to the signed-in person's own devices for one app and reports what
// happened to each device, so "notifications aren't arriving" can be checked from the phone.
router.post('/push-test', authMiddleware, async (req, res) => {
    try {
        const app = PUSH_APPS.has(req.body?.app) ? req.body.app : 'client';
        const { sendPushNotification, isPushReady } = require('../../utils/firebase');
        const user = await User.findById(req.user._id).select('pushTokens').lean();
        const devices = (user?.pushTokens || []).filter(item => item.app === app)
            .map(item => ({ provider: item.provider, platform: item.platform, updatedAt: item.updatedAt }));
        const results = await sendPushNotification(String(req.user._id), '🔔 Airgo test notification',
            'If you can see this, notifications are working on this phone.', { type: 'test', targetApp: app });
        res.json({
            app, firebaseReady: isPushReady(), devices, results,
            delivered: results.some(item => item.ok),
            message: !devices.length ? 'This account has no device registered for notifications in this app yet. Open the app while signed in and allow notifications.'
                : results.some(item => item.ok) ? 'Test notification sent.' : 'The test notification could not be sent. See results for the reason.'
        });
    } catch (error) {
        res.status(500).json({ error: 'Could not send a test notification.' });
    }
});

router.delete('/push-tokens', authMiddleware, async (req, res) => {
    try {
        const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
        const app = typeof req.query.app === 'string' ? req.query.app : 'client';
        const condition = token ? { token } : { app };
        await User.findByIdAndUpdate(req.user._id, { $pull: { pushTokens: condition } });
        res.status(200).json({ message: 'Push token removed successfully.' });
    } catch (error) {
        console.error('Push token removal error:', error);
        res.status(500).json({ error: 'Server error removing push token.' });
    }
});

/**
 * PUT /api/user/fcm-token
 *
 * Mobile-only FCM token registration. The Expo app stores userId in
 * AsyncStorage but does not use JWT Bearer tokens, so this endpoint
 * accepts userId directly in the request body instead of reading it
 * from a decoded JWT. Rate-limit protection is handled at the nginx /
 * hosting layer.
 *
 * Body: { userId: string, fcmToken: string }
 */
// Note: authMiddleware verifies the JWT from the headers.
router.put('/fcm-token', authMiddleware, async (req, res) => {
    try {
        const { userId, fcmToken } = req.body;
        // Verify that the JWT token matches the userId they are trying to update
        if (req.user._id.toString() !== userId && req.user.role !== 'admin' && req.user.role !== 'superadmin') {
            return res.status(403).json({ error: 'Forbidden. You cannot update tokens for other users.' });
        }

        if (!userId || !fcmToken) {
            return res.status(400).json({ error: 'userId and fcmToken are required.' });
        }

        const user = await User.findByIdAndUpdate(
            userId,
            { fcmToken },
            { new: true, select: '_id name role' }
        );

        if (!user) {
            return res.status(404).json({ error: 'User not found.' });
        }

        console.log(`📡 FCM Token synced for ${user.role} user: ${user.name} (${user._id})`);
        res.status(200).json({ message: 'FCM token registered successfully.' });
    } catch (error) {
        console.error('Mobile FCM token registration error:', error);
        res.status(500).json({ error: 'Server error registering FCM token.' });
    }
});

// 🟢 NEW: Partner Stats Endpoint
router.get('/partner/stats/:userId', async (req, res) => {
    try {
        const { userId } = req.params;
        const user = await User.findById(userId);
        if (!user) return res.status(404).json({ error: 'User not found' });

        const isCarPartner = user.partnerType === 'car' || user.partnerType === 'shuttle' || user.partnerType === 'airport-shuttle';

        let activeItems = 0;
        if (isCarPartner) {
            const Car = require('../../models/cars');
            activeItems = await Car.countDocuments({ partnerId: userId, available: true });
        } else {
            const Room = require('../../models/room');
            activeItems = await Room.countDocuments({ partnerId: userId, available: true });
        }

        const Booking = require('../../models/booking');
        
        // Bookings Today
        const startOfDay = new Date();
        startOfDay.setHours(0, 0, 0, 0);
        const endOfDay = new Date();
        endOfDay.setHours(23, 59, 59, 999);

        const successfulStatuses = ['Paid - Escrow Secured', 'Approved for Disbursement', 'Paid', 'Paid Out', 'Confirmed', 'Completed', 'Completed & Disbursed', 'Trip Started', 'Trip Start Pending', 'Trip End Pending', 'Trip Ended'];

        const bookingsToday = await Booking.countDocuments({
            partnerId: userId,
            createdAt: { $gte: startOfDay, $lte: endOfDay },
            status: { $in: successfulStatuses }
        });

        // Total Revenue (Past 7 Days approx or all time? User asked for Revenue (Last 7 Days) in the UI originally. Let's do 7 days)
        const sevenDaysAgo = new Date();
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
        
        const recentBookings = await Booking.find({
            partnerId: userId,
            createdAt: { $gte: sevenDaysAgo },
            status: { $in: successfulStatuses }
        });

        const totalRevenue = recentBookings.reduce((sum, booking) => {
            return sum + (booking.netPayout || 0);
        }, 0);

        res.status(200).json({
            activeItems,
            bookingsToday,
            totalRevenue,
            partnerType: user.partnerType || 'hotel'
        });
    } catch (error) {
        console.error('Error fetching partner stats:', error);
        res.status(500).json({ error: 'Server error fetching stats.' });
    }
});

// 🟢 NEW: Superadmin Stats Endpoint
router.get('/superadmin/stats', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        const User = require('../../models/user');
        const Booking = require('../../models/booking');

        const totalUsers = await User.countDocuments({ role: { $in: ['client', 'user'] } });
        const totalPartners = await User.countDocuments({ role: 'partner' });
        
        const successfulStatuses = ['Paid - Escrow Secured', 'Approved for Disbursement', 'Paid', 'Paid Out', 'Confirmed', 'Completed', 'Completed & Disbursed', 'Trip Started', 'Trip Start Pending', 'Trip End Pending', 'Trip Ended'];

        // Active bookings
        const activeBookings = await Booking.countDocuments({ status: { $in: successfulStatuses } });

        const allBookings = await Booking.find({ status: { $in: successfulStatuses } });
        const totalRevenue = allBookings.reduce((sum, b) => {
            const p = typeof b.totalPrice === 'string'
                ? parseInt(b.totalPrice.replace(/\D/g,''), 10)
                : Number(b.totalPrice || 0);
            return sum + (isNaN(p) ? 0 : p);
        }, 0);

        res.status(200).json({
            totalUsers,
            totalPartners,
            activeBookings,
            totalRevenue,
            growth: "+14.5%"
        });
    } catch (error) {
        console.error('Error fetching superadmin stats:', error);
        res.status(500).json({ error: 'Server error fetching stats.' });
    }
});

// GET /banks - Fetch Paystack banks
router.get('/banks', authMiddleware, async (req, res) => {
    try {
        const response = await axios.get('https://api.paystack.co/bank?currency=NGN', {
            headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` }
        });
        res.status(200).json(response.data);
    } catch (error) {
        console.error('Error fetching banks:', error.response?.data || error.message);
        res.status(500).json({ error: 'Failed to fetch banks' });
    }
});

// POST /bank-setup - Verify bank and generate recipient_code
router.post('/bank-setup', authMiddleware, async (req, res) => {
    try {
        const { accountNumber, bankCode } = req.body;
        if (!accountNumber || !bankCode) {
            return res.status(400).json({ error: 'Account number and bank code are required' });
        }

        // 1. Resolve Account Name
        const resolveRes = await axios.get(`https://api.paystack.co/bank/resolve?account_number=${accountNumber}&bank_code=${bankCode}`, {
            headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` }
        });
        
        const accountName = resolveRes.data.data.account_name;

        // 2. Create Transfer Recipient
        const recipientRes = await axios.post('https://api.paystack.co/transferrecipient', {
            type: 'nuban',
            name: accountName,
            account_number: accountNumber,
            bank_code: bankCode,
            currency: 'NGN'
        }, {
            headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` }
        });

        const recipientCode = recipientRes.data.data.recipient_code;
        const bankName = recipientRes.data.data.details.bank_name;

        // 3. Save to User Model
        const user = await User.findById(req.user.id || req.user._id);
        if (!user) return res.status(404).json({ error: 'User not found' });

        user.accountNumber = accountNumber;
        user.bankCode = bankCode;
        user.accountName = accountName;
        user.bankName = bankName;
        user.paystack_recipient_code = recipientCode;
        await user.save();

        res.status(200).json({ message: 'Bank details verified and saved successfully', accountName, recipientCode });
    } catch (error) {
        console.error('Error setting up bank:', error.response?.data || error.message);
        res.status(500).json({ error: error.response?.data?.message || 'Failed to setup bank details' });
    }
});

module.exports = router;
