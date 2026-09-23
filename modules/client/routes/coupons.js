const express = require('express');
const router = express.Router();
const Coupon = require('../../../models/coupon');

// 🟢 1. POST: Validate a coupon code
router.post('/validate', async (req, res) => {
    try {
        const { code } = req.body;
        if (!code) {
            return res.status(400).json({ success: false, message: "Coupon code is required" });
        }

        const coupon = await Coupon.findOne({ code: code.trim().toUpperCase(), isActive: true });
        if (!coupon) {
            return res.status(404).json({ success: false, message: "Invalid coupon code" });
        }

        // Check expiry date
        if (coupon.expiresAt && new Date() > new Date(coupon.expiresAt)) {
            return res.status(400).json({ success: false, message: "This coupon code has expired" });
        }

        res.status(200).json({
            success: true,
            code: coupon.code,
            discountType: coupon.discountType,
            discountValue: coupon.discountValue
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 🟢 2. POST: Create a new coupon (For admin/testing setup)
router.post('/', async (req, res) => {
    try {
        const { code, discountType, discountValue, expiresAt } = req.body;
        if (!code || !discountValue) {
            return res.status(400).json({ message: "Code and discountValue are required" });
        }

        const existing = await Coupon.findOne({ code: code.trim().toUpperCase() });
        if (existing) {
            return res.status(400).json({ message: "Coupon code already exists" });
        }

        const coupon = new Coupon({
            code: code.trim().toUpperCase(),
            discountType: discountType || 'percentage',
            discountValue: Number(discountValue),
            expiresAt: expiresAt ? new Date(expiresAt) : undefined
        });

        const saved = await coupon.save();
        res.status(201).json(saved);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 🟢 3. GET: List all coupons (Admin view)
router.get('/', async (req, res) => {
    try {
        const coupons = await Coupon.find().sort({ createdAt: -1 });
        res.status(200).json(coupons);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
