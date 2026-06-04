const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const { OAuth2Client } = require('google-auth-library');
const User = require('../models/user');

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

let transporter;

async function initMailer() {
    const emailUser = process.env.EMAIL_USER || 'vicup18@gmail.com';
    const emailPass = process.env.EMAIL_PASS;

    if (emailPass) {
        transporter = nodemailer.createTransport({
            host: 'smtp.gmail.com',
            port: 587,
            secure: false,
            auth: {
                user: emailUser,
                pass: emailPass
            }
        });
        console.log(`🟢 Gmail SMTP Mailer Ready for ${emailUser}`);
    } else if (process.env.SMTP_HOST) {
        transporter = nodemailer.createTransport({
            host: process.env.SMTP_HOST,
            port: process.env.SMTP_PORT || 587,
            secure: false,
            auth: {
                user: process.env.SMTP_USER,
                pass: process.env.SMTP_PASS
            }
        });
        console.log(`🟢 Custom SMTP Mailer Ready for ${process.env.SMTP_USER}`);
    } else {
        const testAccount = await nodemailer.createTestAccount();
        transporter = nodemailer.createTransport({
            host: "smtp.ethereal.email",
            port: 587,
            secure: false,
            auth: {
                user: testAccount.user,
                pass: testAccount.pass
            }
        });
        console.log("🟢 Ethereal Email Ready. Preview URLs will be logged below.");
    }
}
initMailer();

async function sendMailWithPreview(mailOptions) {
    // 🟢 RESEND HTTPS API BYPASS (Bypasses Render/Hosting SMTP port blocks)
    if (process.env.RESEND_API_KEY) {
        try {
            const axios = require('axios');
            console.log("🔄 Sending email via Resend HTTPS API (Port 443)...");
            const response = await axios.post('https://api.resend.com/emails', {
                from: process.env.RESEND_FROM_EMAIL || mailOptions.from || `"Airgo Security" <no-reply@airgo.ng>`,
                to: mailOptions.to,
                subject: mailOptions.subject,
                html: mailOptions.html,
                text: mailOptions.text
            }, {
                headers: {
                    'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
                    'Content-Type': 'application/json'
                }
            });
            console.log(`✅ Email sent via Resend API: ${response.data.id}`);
            return;
        } catch (apiError) {
            console.log("❌ Resend API Error:", apiError.response?.data || apiError.message);
        }
    }

    if (!transporter) {
        console.log("Mail error: Transporter not ready yet.");
        return;
    }
    try {
        const info = await transporter.sendMail(mailOptions);
        console.log("======================================");
        console.log(`✉️ Email sent: ${info.messageId}`);
        const previewUrl = nodemailer.getTestMessageUrl(info);
        if (previewUrl) {
            console.log(`🔗 Preview URL: ${previewUrl}`);
        }
        console.log("======================================");
    } catch (e) {
        console.log('Mail error:', e.message);
    }
}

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

        if (!email) {
            return res.status(400).json({ message: "Email is required." });
        }
        const normalizedEmail = email.trim().toLowerCase();
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(normalizedEmail)) {
            return res.status(400).json({ message: "Invalid email format." });
        }

        if (!phone) {
            return res.status(400).json({ message: "Phone number is required." });
        }
        const phoneRegex = /^\+?[0-9]{10,15}$/;
        if (!phoneRegex.test(phone.trim())) {
            return res.status(400).json({ message: "Invalid phone number format. It must contain 10-15 digits." });
        }

        // 🟢 STRICT CHECK ONLY FOR PARTNERS
        if (role === 'partner') {
            if (!businessAddress) {
                return res.status(400).json({ message: "Business address is required." });
            }
            if (partnerType === 'hotel' || partnerType === 'apartment') {
                if (!cacNumber || !cacCertificateUrl) {
                    return res.status(400).json({ message: "Hotels and apartments must provide CAC number and certificate." });
                }
            } else if (partnerType === 'car') {
                if (!driversLicenseUrl) {
                    return res.status(400).json({ message: "Car rentals must provide a Driver's License." });
                }
            }
        }

        let user = await User.findOne({ email: normalizedEmail });
        if (user) return res.status(400).json({ message: "User already exists" });

        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        // 🟢 FIXED: Added the missing fields to be saved in MongoDB
        const verificationToken = crypto.randomBytes(32).toString('hex');
        
        user = new User({
            name,
            email: normalizedEmail,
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
            role: role || 'client',
            verificationToken: verificationToken,
            verificationTokenExpires: Date.now() + 24 * 3600000 // 24 hours
        });
        await user.save();

        // Send email asynchronously (don't block response if SMTP fails in dev)
        const verifyUrl = `${process.env.NEXT_PUBLIC_APP_URL || 'https://airgo.ng'}/verify-email?token=${verificationToken}`;
        const emailUser = process.env.EMAIL_USER || 'vicup18@gmail.com';
        sendMailWithPreview({
            from: `"Airgo Security" <${emailUser}>`,
            to: user.email,
            subject: 'Verify your Airgo Account',
            html: `<h3>Welcome to Airgo!</h3><p>Click <a href="${verifyUrl}">here</a> to verify your account.</p>`
        });

        res.status(201).json({ message: "User created successfully! Please check your email to verify.", userId: user._id, role: user.role });
    } catch (error) {
        res.status(500).json({ message: "Server error", error: error.message });
    }
});

// 🟢 LOGIN AN EXISTING USER
router.post('/login', async (req, res) => {
    try {
        const { email, password } = req.body;
        if (!email) {
            return res.status(400).json({ message: "Email is required." });
        }
        const normalizedEmail = email.trim().toLowerCase();
        
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(normalizedEmail)) {
            return res.status(400).json({ message: "Invalid email format." });
        }

        // 1. Find the user by email
        const user = await User.findOne({ email: normalizedEmail });
        if (!user) return res.status(400).json({ message: "Invalid credentials" });

        // 🟢 THE KILL SWITCH: Block deactivated users from logging in
        if (user.isActive === false) {
            return res.status(403).json({ message: "This account has been deactivated by Airgo. Please contact support." });
        }

        // Block soft-deleted users from logging in
        if (user.isDeleted === true) {
            return res.status(403).json({ message: "This account has been deleted. Please contact support." });
        }

        // Block unapproved partners from logging in
        if (user.role === 'partner' && user.isApproved === false) {
            return res.status(403).json({ message: "Your partner registration is pending approval by the Superadmin. You will receive an email once approved." });
        }
        
        // 🟢 EMAIL VERIFICATION CHECK
        if (!user.isEmailVerified && user.role !== 'admin') {
            return res.status(403).json({ message: "Please verify your email address before logging in." });
        }

        // 2. Check if the password matches the scrambled password
        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) return res.status(400).json({ message: "Invalid credentials" });

        // 3. Create a secure token (VIP Pass)
        const token = jwt.sign({ userId: user._id }, process.env.JWT_SECRET || 'airgo_secret_key', { expiresIn: '7d' });

        res.status(200).json({
            token,
            id: user._id,
            userId: user._id,
            name: user.name,
            email: user.email,
            phone: user.phoneNumber,
            phoneNumber: user.phoneNumber,
            role: user.role,
            isApproved: user.isApproved,
            partnerType: user.partnerType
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

// 🟢 DELETE A PARTNER (Soft Delete)
router.put('/delete-partner/:id', async (req, res) => {
    try {
        const updatedPartner = await User.findByIdAndUpdate(
            req.params.id,
            { isDeleted: true },
            { new: true }
        ).select('-password');
        res.status(200).json(updatedPartner);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// 🟢 RESTORE A PARTNER (Add back / Soft Restore)
router.put('/restore-partner/:id', async (req, res) => {
    try {
        const updatedPartner = await User.findByIdAndUpdate(
            req.params.id,
            { isDeleted: false },
            { new: true }
        ).select('-password');
        res.status(200).json(updatedPartner);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ==========================================
// 🔐 AUTH UPGRADES (Email, Password, Google)
// ==========================================

router.post('/verify-email', async (req, res) => {
    try {
        const { token } = req.body;
        const user = await User.findOne({ 
            verificationToken: token,
            verificationTokenExpires: { $gt: Date.now() }
        });
        if (!user) return res.status(400).json({ message: "Invalid or expired token." });
        
        user.isEmailVerified = true;
        user.verificationToken = undefined;
        user.verificationTokenExpires = undefined;
        await user.save();
        
        res.status(200).json({ message: "Email verified successfully." });
    } catch (error) {
        res.status(500).json({ message: "Server error." });
    }
});

router.post('/forgot-password', async (req, res) => {
    try {
        const { email } = req.body;
        if (!email) {
            return res.status(400).json({ message: "Email is required." });
        }
        const normalizedEmail = email.trim().toLowerCase();
        const user = await User.findOne({ email: normalizedEmail });
        if (!user) return res.status(404).json({ message: "No account found with this email." });

        const resetToken = crypto.randomBytes(32).toString('hex');
        user.resetPasswordToken = resetToken;
        user.resetPasswordExpires = Date.now() + 3600000; // 1 hour
        await user.save();

        const resetUrl = `${process.env.NEXT_PUBLIC_APP_URL || 'https://airgo.ng'}/reset-password?token=${resetToken}`;
        const emailUser = process.env.EMAIL_USER || 'vicup18@gmail.com';
        sendMailWithPreview({
            from: `"Airgo Security" <${emailUser}>`,
            to: user.email,
            subject: 'Password Reset Request',
            html: `<p>Click <a href="${resetUrl}">here</a> to reset your password. This link is valid for 1 hour.</p>`
        });

        res.status(200).json({ message: "Password reset link sent to your email." });
    } catch (error) {
        res.status(500).json({ message: "Server error." });
    }
});

router.post('/reset-password', async (req, res) => {
    try {
        const { token, newPassword } = req.body;
        const user = await User.findOne({ 
            resetPasswordToken: token,
            resetPasswordExpires: { $gt: Date.now() }
        });
        if (!user) return res.status(400).json({ message: "Invalid or expired token." });

        const salt = await bcrypt.genSalt(10);
        user.password = await bcrypt.hash(newPassword, salt);
        user.resetPasswordToken = undefined;
        user.resetPasswordExpires = undefined;
        await user.save();

        res.status(200).json({ message: "Password successfully reset." });
    } catch (error) {
        res.status(500).json({ message: "Server error." });
    }
});

router.post('/google', async (req, res) => {
    try {
        const { credential } = req.body;
        const ticket = await googleClient.verifyIdToken({
            idToken: credential,
            audience: process.env.GOOGLE_CLIENT_ID,
        });
        const payload = ticket.getPayload();
        const email = payload.email;
        const name = payload.name;
        
        let user = await User.findOne({ email });
        let isLinked = false;
        
        if (user) {
            isLinked = true;
            user.isEmailVerified = true;
            await user.save();
        } else {
            const randomPass = crypto.randomBytes(16).toString('hex');
            const salt = await bcrypt.genSalt(10);
            const hashedPassword = await bcrypt.hash(randomPass, salt);
            
            user = new User({
                name,
                email,
                password: hashedPassword,
                isEmailVerified: true,
                role: 'client'
            });
            await user.save();
        }

        const token = jwt.sign({ userId: user._id }, process.env.JWT_SECRET || 'airgo_secret_key', { expiresIn: '7d' });
        
        res.status(200).json({
            token,
            id: user._id,
            userId: user._id,
            name: user.name,
            email: user.email,
            phone: user.phoneNumber,
            phoneNumber: user.phoneNumber,
            role: user.role,
            isApproved: user.isApproved,
            isLinked
        });
    } catch (error) {
        res.status(400).json({ message: "Google Sign-In failed.", error: error.message });
    }
});

module.exports = router;