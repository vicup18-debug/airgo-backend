const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/user'); // Ensure capital 'U' matches your model file

// 🟢 REGISTER A NEW USER (Client or Partner)
router.post('/register', async (req, res) => {
    try {
        // ADDED: businessName to catch partner registrations
        const { name, email, password, phone, role, businessName } = req.body;

        // 1. Check if user already exists
        let user = await User.findOne({ email });
        if (user) return res.status(400).json({ message: "User already exists" });

        // 2. Scramble (Hash) the password
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        // 3. Save the new user to MongoDB via Mongoose
        user = new User({
            name,
            email,
            password: hashedPassword,
            phoneNumber: phone || '',
            businessName: businessName || '', // Saves business name if they are a partner
            role: role || 'client' // Aligned with the schema default
        });
        await user.save();

        res.status(201).json({
            message: "User created successfully!",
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

// 🟢 LOGIN AN EXISTING USER
router.post('/login', async (req, res) => {
    try {
        const { email, password } = req.body;

        // 1. Find the user by email
        const user = await User.findOne({ email });
        if (!user) return res.status(400).json({ message: "Invalid credentials" });

        // 2. Check if the password matches the scrambled password
        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) return res.status(400).json({ message: "Invalid credentials" });

        // 3. Create a secure token (VIP Pass)
        const token = jwt.sign({ userId: user._id }, 'soma_concepts_secret_key', { expiresIn: '7d' });

        res.status(200).json({
            token,
            id: user._id, // Added 'id' to map perfectly to your Next.js frontend logic
            userId: user._id,
            name: user.name,
            email: user.email,
            role: user.role,
            isApproved: user.isApproved // 🟢 CRITICAL: Tells the frontend if the partner is approved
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

module.exports = router;