const express = require('express');
const router = express.Router();
const Affiliate = require('../models/affiliate');

// GET all affiliates (Superadmin only)
router.get('/', async (req, res) => {
    try {
        const affiliates = await Affiliate.find().sort({ createdAt: -1 });
        res.status(200).json(affiliates);
    } catch (error) {
        res.status(500).json({ message: "Error fetching affiliates." });
    }
});

// POST submit affiliate application
router.post('/apply', async (req, res) => {
    try {
        const { name, email, phone, websiteOrChannel, strategy } = req.body;
        if (!name || !email || !phone || !websiteOrChannel || !strategy) {
            return res.status(400).json({ message: "All fields are required." });
        }

        let existing = await Affiliate.findOne({ email: email.toLowerCase() });
        if (existing) {
            return res.status(400).json({ message: "An application with this email already exists!" });
        }

        const app = new Affiliate({
            name,
            email: email.toLowerCase(),
            phone,
            websiteOrChannel,
            strategy
        });

        await app.save();
        res.status(201).json({ message: "Application submitted! Our affiliate team will review your application shortly." });
    } catch (error) {
        res.status(500).json({ message: "Server error submitting application", error: error.message });
    }
});

// PUT update status of application (Approve / Reject)
router.put('/:id/status', async (req, res) => {
    try {
        const { status } = req.body;
        if (!['Pending', 'Approved', 'Rejected'].includes(status)) {
            return res.status(400).json({ message: "Invalid status." });
        }

        const app = await Affiliate.findByIdAndUpdate(req.params.id, { status }, { new: true });
        if (!app) return res.status(404).json({ message: "Affiliate not found." });

        res.status(200).json({ message: `Affiliate status updated to ${status}!`, affiliate: app });
    } catch (error) {
        res.status(500).json({ message: "Error updating affiliate status.", error: error.message });
    }
});

module.exports = router;
