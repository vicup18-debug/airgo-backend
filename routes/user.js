const express = require('express');
const router = express.Router();
const User = require('../models/user');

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
router.put('/fcm-token', async (req, res) => {
    try {
        const { userId, fcmToken } = req.body;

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

module.exports = router;
