const express = require('express');
const router = express.Router();
const User = require('../models/user');
const { authMiddleware, superadminMiddleware } = require('../middleware/auth');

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
            const Car = require('../models/cars');
            activeItems = await Car.countDocuments({ partnerId: userId, isApproved: true });
        } else {
            const Room = require('../models/room');
            activeItems = await Room.countDocuments({ partnerId: userId, isApproved: true });
        }

        const Booking = require('../models/booking');
        
        // Bookings Today
        const startOfDay = new Date();
        startOfDay.setHours(0, 0, 0, 0);
        const endOfDay = new Date();
        endOfDay.setHours(23, 59, 59, 999);

        const bookingsToday = await Booking.countDocuments({
            partnerId: userId,
            createdAt: { $gte: startOfDay, $lte: endOfDay }
        });

        // Total Revenue (Past 7 Days approx or all time? User asked for Revenue (Last 7 Days) in the UI originally. Let's do 7 days)
        const sevenDaysAgo = new Date();
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
        
        const recentBookings = await Booking.find({
            partnerId: userId,
            createdAt: { $gte: sevenDaysAgo },
            status: { $nin: ['cancelled', 'Cancelled', 'Pending Escrow', 'Rejected'] }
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
        const User = require('../models/user');
        const Booking = require('../models/booking');

        const totalUsers = await User.countDocuments({ role: { $in: ['client', 'user'] } });
        const totalPartners = await User.countDocuments({ role: 'partner' });
        
        // Active bookings (excluding cancelled and pending escrow offers)
        const activeBookings = await Booking.countDocuments({ status: { $nin: ['cancelled', 'Cancelled', 'Pending Escrow', 'Rejected'] } });

        const allBookings = await Booking.find({ status: { $nin: ['cancelled', 'Cancelled', 'Pending Escrow', 'Rejected'] } });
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

module.exports = router;
