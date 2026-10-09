const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../../utils/jwtSecret');
const Affiliate = require('../../models/affiliate');
const AuditLog = require('../../models/auditLog');
const { authMiddleware, superadminMiddleware } = require('../../middleware/auth');
const { requireDisbursementPin } = require('../../utils/disbursementPin');

const adminOnly = [authMiddleware, superadminMiddleware];

// Affiliate portal sessions: a signed token from /login, checked on every portal request.
const AFFILIATE_SESSION = '7d';
const affiliateToken = affiliate => jwt.sign({ affiliateId: String(affiliate._id), kind: 'affiliate' }, getJwtSecret(), { expiresIn: AFFILIATE_SESSION });

async function affiliateSession(req, res, next) {
    try {
        const header = req.headers.authorization || '';
        const token = header.startsWith('Bearer ') ? header.slice(7) : '';
        const decoded = token ? jwt.verify(token, getJwtSecret()) : null;
        if (!decoded || decoded.kind !== 'affiliate' || !decoded.affiliateId) {
            return res.status(401).json({ code: 'AFFILIATE_SESSION', message: 'Please sign in to your affiliate account.' });
        }
        const affiliate = await Affiliate.findById(decoded.affiliateId);
        if (!affiliate) return res.status(401).json({ code: 'AFFILIATE_SESSION', message: 'Please sign in to your affiliate account.' });
        if (affiliate.status !== 'Approved') {
            return res.status(403).json({ message: `Access denied. Your affiliate status is currently ${affiliate.status}.`, status: affiliate.status });
        }
        if (affiliate.isActive === false) {
            return res.status(403).json({ message: 'This affiliate account is deactivated.', status: 'Deactivated' });
        }
        req.affiliate = affiliate;
        next();
    } catch (error) {
        return res.status(401).json({ code: 'AFFILIATE_SESSION', message: 'Your session has ended. Please sign in again.' });
    }
}

// Affiliates see their referrals' booking, amount and status, never the customer's details.
async function referredBookings(email) {
    const Booking = require('../../models/booking');
    return Booking.find({ referredBy: email })
        .select('_id itemName itemType totalPrice status createdAt affiliateCredited')
        .sort({ createdAt: -1 }).limit(500).lean();
}

// Affiliate records as sent to browsers: never the password hash.
const safe = affiliate => {
    if (!affiliate) return affiliate;
    const plain = typeof affiliate.toObject === 'function' ? affiliate.toObject() : { ...affiliate };
    delete plain.password;
    return plain;
};

// GET all affiliates (Superadmin only)
router.get('/', ...adminOnly, async (req, res) => {
    try {
        const affiliates = await Affiliate.find().select('-password').sort({ createdAt: -1 });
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

        res.status(200).json({
            token: affiliateToken(affiliate),
            affiliate: safe(affiliate),
            bookings: await referredBookings(normalizedEmail)
        });
    } catch (error) {
        res.status(500).json({ message: "Login error", error: error.message });
    }
});

// PUT update status of application (Approve / Reject)
router.put('/:id/status', ...adminOnly, async (req, res) => {
    try {
        const { status } = req.body;
        if (!['Pending', 'Approved', 'Rejected'].includes(status)) {
            return res.status(400).json({ message: "Invalid status." });
        }

        const app = await Affiliate.findByIdAndUpdate(req.params.id, { status }, { new: true });
        if (!app) return res.status(404).json({ message: "Affiliate not found." });

        res.status(200).json({ message: `Affiliate status updated to ${status}!`, affiliate: safe(app) });
    } catch (error) {
        res.status(500).json({ message: "Error updating affiliate status.", error: error.message });
    }
});

// PUT toggle active status of affiliate (Deactivate / Reactivate)
router.put('/:id/toggle-active', ...adminOnly, async (req, res) => {
    try {
        const affiliate = await Affiliate.findById(req.params.id);
        if (!affiliate) {
            return res.status(404).json({ message: "Affiliate not found." });
        }

        affiliate.isActive = affiliate.isActive !== false ? false : true;
        await affiliate.save();

        res.status(200).json({ 
            message: `Affiliate account has been ${affiliate.isActive ? 'Reactivated' : 'Deactivated'} successfully!`,
            affiliate: safe(affiliate)
        });
    } catch (error) {
        res.status(500).json({ message: "Error toggling affiliate status.", error: error.message });
    }
});

// DELETE affiliate application
router.delete('/:id', ...adminOnly, async (req, res) => {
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

// GET the signed-in affiliate's details and referrals (needs the token from /login).
router.get('/me', affiliateSession, async (req, res) => {
    try {
        res.status(200).json({ affiliate: safe(req.affiliate), bookings: await referredBookings(req.affiliate.email) });
    } catch (error) {
        res.status(500).json({ message: "Error fetching affiliate portal details." });
    }
});

// The old passwordless lookup let anyone read an affiliate's referrals by typing their email.
router.get('/by-email/:email', (req, res) => {
    res.status(401).json({ code: 'AFFILIATE_SESSION', message: 'Please sign in to your affiliate account.' });
});

// POST disburse/payout affiliate commission (Superadmin only, with the disbursement PIN)
router.post('/:id/disburse', ...adminOnly, requireDisbursementPin('affiliate_disburse'), async (req, res) => {
    try {
        const affiliate = await Affiliate.findById(req.params.id);
        if (!affiliate) {
            return res.status(404).json({ message: "Affiliate not found." });
        }

        // Reset commission to 0 after disbursing it
        const amount = affiliate.commissionEarned || 0;
        affiliate.commissionEarned = 0;
        await affiliate.save();

        const admin = req.identity || req.user;
        await AuditLog.create({
            actorId: String(admin._id), actorEmail: admin.email, actorName: admin.name, actorRole: admin.role,
            action: 'AFFILIATE_DISBURSED',
            details: { affiliateId: String(affiliate._id), affiliateEmail: affiliate.email, amount }
        }).catch(err => console.error('Audit log failed:', err.message));

        res.status(200).json({ message: "Affiliate commission paid/disbursed successfully!", affiliate: safe(affiliate) });
    } catch (error) {
        res.status(500).json({ message: "Error processing affiliate disbursement.", error: error.message });
    }
});

module.exports = router;
