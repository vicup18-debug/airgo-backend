const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/user'); // Ensure this matches your exact filename

// 🟢 REGISTER A NEW USER (Client or Partner)
router.post('/register', async (req, res) => {
    try {
        // 🟢 FIXED: Added idNumber, cacCertificateUrl, and driversLicenseUrl to the incoming request
        const {
            name, email, password, phone, role,
            businessName, partnerType, businessAddress,
            idNumber, idDocumentUrl,
            cacNumber, cacCertificateUrl, driversLicenseUrl
        } = req.body;

        // Inside your router.post('/register', ...)
        if (!phone) {
            return res.status(400).json({ message: "Phone number is required." });
        }

        // 🟢 STRICT CHECK ONLY FOR PARTNERS
        if (role === 'partner' && !idDocumentUrl && !cacCertificateUrl && !driversLicenseUrl) {
            return res.status(400).json({ message: "Partners must provide valid verification documents." });
        }

        let user = await User.findOne({ email });
        if (user) return res.status(400).json({ message: "User already exists" });

        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        // 🟢 FIXED: Added the missing fields to be saved in MongoDB
        user = new User({
            name,
            email,
            password: hashedPassword,
            phoneNumber: phone,
            idNumber: idNumber || '',
            idDocumentUrl: idDocumentUrl || '',
            businessName: businessName || '',
            partnerType: partnerType || 'none',
            businessAddress: businessAddress || '',
            cacNumber: cacNumber || '',
            cacCertificateUrl: cacCertificateUrl || '',
            driversLicenseUrl: driversLicenseUrl || '',
            role: role || 'client'
        });
        await user.save();

        res.status(201).json({ message: "User created successfully!", userId: user._id, role: user.role });
    } catch (error) {
        res.status(500).json({ message: "Server error", error: error.message });
    }
});

// 🟢 LOGIN AN EXISTING USER
router.post('/login', async (req, res) => {
    try {
        const { email, password } = req.body;

        // 1. Find the user by email
        const user = await User.findOne({ email });
        if (!user) return res.status(400).json({ message: "Invalid credentials" });

        // 🟢 THE KILL SWITCH: Block deactivated users from logging in
        if (user.isActive === false) {
            return res.status(403).json({ message: "This account has been deactivated by Airgo. Please contact support." });
        }

        // 2. Check if the password matches the scrambled password
        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) return res.status(400).json({ message: "Invalid credentials" });

        // 3. Create a secure token (VIP Pass)
        const token = jwt.sign({ userId: user._id }, 'soma_concepts_secret_key', { expiresIn: '7d' });

        res.status(200).json({
            token,
            id: user._id,
            userId: user._id,
            name: user.name,
            email: user.email,
            role: user.role,
            isApproved: user.isApproved
        });
    } catch (error) {
        res.status(500).json({ message: "Server error", error: error.message });
    }
});

// ==========================================
// 🛡️ SUPERADMIN ONLY ROUTES
// ==========================================

// 🟢 GET ALL PARTNERS (For Superadmin Dashboard)
router.get('/partners', async (req, res) => {
    try {
        // Fetches only partners, hides passwords, sorts newest first
        const partners = await User.find({ role: 'partner' }).select('-password').sort({ createdAt: -1 });
        res.status(200).json(partners);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// 🟢 APPROVE A PARTNER (For Superadmin Dashboard)
router.put('/approve-partner/:id', async (req, res) => {
    try {
        const updatedPartner = await User.findByIdAndUpdate(
            req.params.id,
            { isApproved: true },
            { new: true } // Returns the updated document
        ).select('-password');

        res.status(200).json(updatedPartner);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// 🟢 TOGGLE PARTNER ACTIVE STATUS (Superadmin Kill Switch)
router.put('/toggle-status/:id', async (req, res) => {
    try {
        const user = await User.findById(req.params.id);
        if (!user) return res.status(404).json({ message: "User not found" });

        user.isActive = !user.isActive; // Flip the status
        await user.save();

        res.status(200).json({
            message: `Partner account has been ${user.isActive ? 'Reactivated' : 'Deactivated'}`,
            isActive: user.isActive
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

module.exports = router;