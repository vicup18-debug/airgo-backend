const express = require('express');
const router = express.Router();
const Newsletter = require('../models/newsletter');

// POST /api/newsletter/subscribe
router.post('/subscribe', async (req, res) => {
    try {
        const { email } = req.body;
        if (!email) {
            return res.status(400).json({ message: "Email is required." });
        }

        // Check if already subscribed
        let subscriber = await Newsletter.findOne({ email: email.toLowerCase() });
        if (subscriber) {
            return res.status(400).json({ message: "This email is already subscribed!" });
        }

        subscriber = new Newsletter({ email: email.toLowerCase() });
        await subscriber.save();

        res.status(201).json({ message: "Thank you for subscribing to Airgo.ng VIP updates!" });
    } catch (error) {
        res.status(500).json({ message: "Server error", error: error.message });
    }
});

module.exports = router;
