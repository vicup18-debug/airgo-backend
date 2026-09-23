const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const Affiliate = require('../../models/affiliate');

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
        const { name, email, phone, websiteOrChannel, strategy, password } = req.body;
        if (!name || !email || !phone || !websiteOrChannel || !strategy || !password) {
            return res.status(400).json({ message: "All fields are required, including password." });
        }

        if (password.length < 6) {
            return res.status(400).json({ message: "Password must be at least 6 characters long." });
        }

        const normalizedEmail = email.trim().toLowerCase();
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(normalizedEmail)) {
            return res.status(400).json({ message: "Invalid email format." });
        }

        const phoneRegex = /^\+?[0-9]{10,15}$/;
        if (!phoneRegex.test(phone.trim())) {
            return res.status(400).json({ message: "Invalid phone number format. It must contain 10-15 digits." });
        }

        let existing = await Affiliate.findOne({ email: normalizedEmail });
        if (existing) {
            return res.status(400).json({ message: "An application with this email already exists!" });
        }

        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        const app = new Affiliate({
            name,
            email: normalizedEmail,
            phone,
            websiteOrChannel,
            strategy,
            password: hashedPassword
        });

        await app.save();
        res.status(201).json({ message: "Application submitted! Our affiliate team will review your application shortly." });
    } catch (error) {
        res.status(500).json({ message: "Server error submitting application", error: error.message });
    }
});

// POST affiliate portal login (password-based)
router.post('/login', async (req, res) => {
    try {
        const { email, password } = req.body;
        if (!email || !password) {
            return res.status(400).json({ message: "Email and password are required." });
        }

        const normalizedEmail = email.trim().toLowerCase();
        const affiliate = await Affiliate.findOne({ email: normalizedEmail });
        if (!affiliate) {
            return res.status(404).json({ message: "Affiliate not found." });
        }

        if (affiliate.status !== 'Approved') {
            return res.status(403).json({ 
                message: `Access denied. Your affiliate status is currently ${affiliate.status}.`, 
                status: affiliate.status 
            });
        }

        if (affiliate.isActive === false) {
            return res.status(403).json({ message: "This affiliate account has been deactivated. Please contact support." });
        }

        const isMatch = await bcrypt.compare(password, affiliate.password);
        if (!isMatch) {
            return res.status(400).json({ message: "Invalid credentials." });
        }

        const Booking = require('../../models/booking');
        const referredBookings = await Booking.find({ referredBy: normalizedEmail }).sort({ createdAt: -1 });

        res.status(200).json({
            affiliate,
            bookings: referredBookings
        });
    } catch (error) {
        res.status(500).json({ message: "Login error", error: error.message });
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

// PUT toggle active status of affiliate (Deactivate / Reactivate)
router.put('/:id/toggle-active', async (req, res) => {
    try {
        const affiliate = await Affiliate.findById(req.params.id);
        if (!affiliate) {
            return res.status(404).json({ message: "Affiliate not found." });
        }

        affiliate.isActive = affiliate.isActive !== false ? false : true;
        await affiliate.save();

        res.status(200).json({ 
            message: `Affiliate account has been ${affiliate.isActive ? 'Reactivated' : 'Deactivated'} successfully!`, 
            affiliate 
        });
    } catch (error) {
        res.status(500).json({ message: "Error toggling affiliate status.", error: error.message });
    }
});

// DELETE affiliate application
router.delete('/:id', async (req, res) => {
    try {
        const affiliate = await Affiliate.findByIdAndDelete(req.params.id);
        if (!affiliate) {
            return res.status(404).json({ message: "Affiliate not found." });
        }
        res.status(200).json({ message: "Affiliate application deleted successfully!" });
    } catch (error) {
        res.status(500).json({ message: "Error deleting affiliate application.", error: error.message });
    }
});

// GET affiliate details & referred bookings by email (passwordless session fetch/refresh)
router.get('/by-email/:email', async (req, res) => {
    try {
        const email = req.params.email.trim().toLowerCase();
        const affiliate = await Affiliate.findOne({ email });
        if (!affiliate) {
            return res.status(404).json({ message: "Affiliate not found." });
        }

        if (affiliate.status !== 'Approved') {
            return res.status(403).json({ 
                message: `Access denied. Your affiliate status is currently ${affiliate.status}.`, 
                status: affiliate.status 
            });
        }

        if (affiliate.isActive === false) {
            return res.status(403).json({ 
                message: "This affiliate account is deactivated.", 
                status: 'Deactivated' 
            });
        }

        const Booking = require('../../models/booking');
        // Fetch all bookings referred by this affiliate's email
        const referredBookings = await Booking.find({ referredBy: email }).sort({ createdAt: -1 });

        res.status(200).json({
            affiliate,
            bookings: referredBookings
        });
    } catch (error) {
        res.status(500).json({ message: "Error fetching affiliate portal details.", error: error.message });
    }
});

// POST disburse/payout affiliate commission (Superadmin only)
router.post('/:id/disburse', async (req, res) => {
    try {
        const affiliate = await Affiliate.findById(req.params.id);
        if (!affiliate) {
            return res.status(404).json({ message: "Affiliate not found." });
        }

        // Reset commission to 0 after disbursing it
        affiliate.commissionEarned = 0;
        await affiliate.save();

        res.status(200).json({ message: "Affiliate commission paid/disbursed successfully!", affiliate });
    } catch (error) {
        res.status(500).json({ message: "Error processing affiliate disbursement.", error: error.message });
    }
});

module.exports = router;
