const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const { OAuth2Client } = require('google-auth-library');
const User = require('../models/user');
const fs = require('fs');
const path = require('path');
const { authMiddleware, superadminMiddleware } = require('../middleware/auth');
const { loginLimiter, registerLimiter, emailActionLimiter, bankResolveLimiter } = require('../middleware/rateLimiter');

if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is not set — refusing to start.');
}

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);
const ALLOWED_ROLES = ['client', 'partner', 'driver'];

// Hash a token before storing (same pattern as a password, cheaper — sha256 is fine
// for random 32-byte tokens since there's no brute-force risk, just DB-leak risk)
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

let transporter;

async function initMailer() {
    const emailUser = process.env.EMAIL_USER || 'vicup18@gmail.com';
    const emailPass = process.env.EMAIL_PASS;

    if (emailPass) {
        transporter = nodemailer.createTransport({
            host: 'smtp.gmail.com',
            port: 587,
            secure: false,
            family: 4,
            auth: { user: emailUser, pass: emailPass }
        });
        console.log(`Gmail SMTP Mailer Ready for ${emailUser}`);
    } else if (process.env.SMTP_HOST) {
        transporter = nodemailer.createTransport({
            host: process.env.SMTP_HOST,
            port: process.env.SMTP_PORT || 587,
            secure: false,
            auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
        });
        console.log(`Custom SMTP Mailer Ready for ${process.env.SMTP_USER}`);
    } else {
        const testAccount = await nodemailer.createTestAccount();
        transporter = nodemailer.createTransport({
            host: "smtp.ethereal.email",
            port: 587,
            secure: false,
            auth: { user: testAccount.user, pass: testAccount.pass }
        });
        console.log("Ethereal Email Ready. Preview URLs will be logged below.");
    }
}
initMailer();

async function sendMailWithPreview(mailOptions) {
    if (process.env.RESEND_API_KEY) {
        try {
            const axios = require('axios');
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
        console.log(`✉️ Email sent: ${info.messageId}`);
        const previewUrl = nodemailer.getTestMessageUrl(info);
        if (previewUrl) console.log(`🔗 Preview URL: ${previewUrl}`);
    } catch (e) {
        console.log('Mail error:', e.message);
    }
}

// REGISTER A NEW USER (Client or Partner)
router.post('/register', registerLimiter, async (req, res) => {
    try {
        const {
            name, email, password, phone, role,
            businessName, partnerType, businessAddress,
            idNumber, idDocumentUrl,
            cacNumber, cacCertificateUrl, driversLicenseUrl,
            profileImageUrl,
            bankName, accountNumber, accountName, bankCode, partnerId
        } = req.body;

        if (!email) return res.status(400).json({ message: "Email is required." });
        const normalizedEmail = email.trim().toLowerCase();
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(normalizedEmail)) {
            return res.status(400).json({ message: "Invalid email format." });
        }

        if (!phone) return res.status(400).json({ message: "Phone number is required." });
        const phoneRegex = /^\+?[0-9]{10,15}$/;
        if (!phoneRegex.test(phone.trim())) {
            return res.status(400).json({ message: "Invalid phone number format. It must contain 10-15 digits." });
        }

        // FIX: whitelist role — never trust the client for admin/superadmin
        const safeRole = ALLOWED_ROLES.includes(role) ? role : 'client';

        if (safeRole === 'partner') {
            if (!businessAddress) {
                return res.status(400).json({ message: "Business address is required." });
            }
            if (partnerType === 'hotel' || partnerType === 'apartment') {
                if (!cacNumber || !cacCertificateUrl) {
                    return res.status(400).json({ message: "Hotels and apartments must provide CAC number and certificate." });
                }
            } else if (partnerType === 'car' || partnerType === 'shuttle') {
                if (!driversLicenseUrl) {
                    return res.status(400).json({ message: "Car rentals and Taxis must provide a Driver's License." });
                }
            }
        }

        let user = await User.findOne({ email: normalizedEmail });
        if (user) return res.status(400).json({ message: "User already exists" });

        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        const verificationToken = crypto.randomBytes(32).toString('hex');

        user = new User({
            name,
            email: normalizedEmail,
            password: hashedPassword,
            phoneNumber: phone,
            profileImageUrl: profileImageUrl || '',
            idNumber: idNumber || '',
            idDocumentUrl: idDocumentUrl || '',
            businessName: businessName || '',
            partnerType: partnerType || 'none',
            businessAddress: businessAddress || '',
            cacNumber: cacNumber || '',
            cacCertificateUrl: cacCertificateUrl || '',
            driversLicenseUrl: driversLicenseUrl || '',
            role: safeRole,
            verificationToken: hashToken(verificationToken), // store hash, not raw
            verificationTokenExpires: Date.now() + 24 * 3600000,
            bankName: bankName || '',
            accountNumber: accountNumber || '',
            accountName: accountName || '',
            bankCode: bankCode || '',
            partnerId: partnerId || ''
        });
        await user.save();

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
        res.status(500).json({ message: "Server error" }); // don't leak error.message
    }
});

// LOGIN AN EXISTING USER
router.post('/login', loginLimiter, async (req, res) => {
    try {
        const { email, password } = req.body;
        if (!email) return res.status(400).json({ message: "Email is required." });
        const normalizedEmail = email.trim().toLowerCase();

        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(normalizedEmail)) {
            return res.status(400).json({ message: "Invalid email format." });
        }

        const user = await User.findOne({ email: normalizedEmail });
        if (!user) return res.status(400).json({ message: "Invalid credentials" });

        if (user.lockUntil && user.lockUntil > Date.now()) {
            return res.status(429).json({ message: "Too many failed attempts. Please try again in 15 minutes." });
        }

        if (user.isActive === false) {
            return res.status(403).json({ message: "This account has been deactivated by Airgo. Please contact support." });
        }

        if (user.isDeleted === true) {
            return res.status(403).json({ message: "This account has been deleted. Please contact support." });
        }

        if ((user.role === 'partner' || user.role === 'driver') && user.isApproved === false) {
            return res.status(403).json({ message: `Your ${user.role} account is pending approval by the Superadmin. You will receive an email once approved.` });
        }

        if (process.env.BYPASS_EMAIL_VERIFICATION !== 'true') {
            if (!user.isEmailVerified && user.role !== 'admin') {
                return res.status(403).json({ message: "Please verify your email address before logging in." });
            }
        }

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            user.loginAttempts = (user.loginAttempts || 0) + 1;
            if (user.loginAttempts >= 5) {
                user.lockUntil = Date.now() + 15 * 60 * 1000;
            }
            await user.save();
            return res.status(400).json({ message: "Invalid credentials" });
        }

        user.loginAttempts = 0;
        user.lockUntil = undefined;
        await user.save();

        const token = jwt.sign({ userId: user._id }, process.env.JWT_SECRET, { expiresIn: '7d' });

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
            partnerType: user.partnerType,
            businessName: user.businessName
        });
    } catch (error) {
        res.status(500).json({ message: "Server error" });
    }
});

// ==========================================
//SUPERADMIN ONLY ROUTES — now locked down
// ==========================================

router.get('/partners', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        const partners = await User.find({ role: { $in: ['partner', 'driver'] } }).select('-password').sort({ createdAt: -1 });
        res.status(200).json(partners);
    } catch (error) {
        res.status(500).json({ error: "Server error" });
    }
});

router.put('/approve-partner/:id', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        const partner = await User.findById(req.params.id);
        if (!partner) return res.status(404).json({ message: "Partner not found." });

        partner.isApproved = true;
        await partner.save();

        try {
            const emailUser = process.env.EMAIL_USER || 'vicup18@gmail.com';
            sendMailWithPreview({
                from: `"Airgo Concierge" <no-reply@airgo.ng>`,
                to: partner.email,
                subject: `Airgo ${partner.role === 'driver' ? 'Driver' : 'Partner'} Application Approved!`,
                html: `<h3>Hello ${partner.name || (partner.role === 'driver' ? 'Driver' : 'Partner')},</h3><p>Your registration has been approved!</p><p>Login URL: <a href="https://airgo.ng/login">https://airgo.ng/login</a></p>`,
                text: `Hello ${partner.name}, your registration has been approved! Login: https://airgo.ng/login`
            }).catch(emailErr => console.error("❌ Failed to send partner approval email:", emailErr.message));
        } catch (err) {
            console.error("Error setting up partner approval mail:", err);
        }

        const updatedPartnerObj = partner.toObject();
        delete updatedPartnerObj.password;
        res.status(200).json(updatedPartnerObj);
    } catch (error) {
        res.status(500).json({ error: "Server error" });
    }
});

router.put('/toggle-status/:id', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        const user = await User.findById(req.params.id);
        if (!user) return res.status(404).json({ message: "User not found" });

        user.isActive = !user.isActive;
        await user.save();

        res.status(200).json({
            message: `Partner account has been ${user.isActive ? 'Reactivated' : 'Deactivated'}`,
            isActive: user.isActive
        });
    } catch (error) {
        res.status(500).json({ error: "Server error" });
    }
});

router.put('/delete-partner/:id', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        const updatedPartner = await User.findByIdAndUpdate(req.params.id, { isDeleted: true }, { new: true }).select('-password');
        res.status(200).json(updatedPartner);
    } catch (error) {
        res.status(500).json({ error: "Server error" });
    }
});

router.put('/restore-partner/:id', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        const updatedPartner = await User.findByIdAndUpdate(req.params.id, { isDeleted: false }, { new: true }).select('-password');
        res.status(200).json(updatedPartner);
    } catch (error) {
        res.status(500).json({ error: "Server error" });
    }
});

// ==========================================
// AUTH UPGRADES (Email, Password, Google)
// ==========================================

router.post('/verify-email', async (req, res) => {
    try {
        const { token } = req.body;
        if (!token) return res.status(400).json({ message: "Token is required." });

        const user = await User.findOne({
            verificationToken: hashToken(token),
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

router.post('/resend-verification', emailActionLimiter, async (req, res) => {
    try {
        const { email } = req.body;
        if (!email) return res.status(400).json({ message: "Email is required." });
        const normalizedEmail = email.trim().toLowerCase();
        const user = await User.findOne({ email: normalizedEmail });

        // Don't reveal whether an account exists — always respond the same way
        if (!user || user.isEmailVerified) {
            return res.status(200).json({ message: "If an account exists, a verification email has been sent." });
        }

        const verificationToken = crypto.randomBytes(32).toString('hex');
        user.verificationToken = hashToken(verificationToken);
        user.verificationTokenExpires = Date.now() + 24 * 3600000;
        await user.save();

        const verifyUrl = `${process.env.NEXT_PUBLIC_APP_URL || 'https://airgo.ng'}/verify-email?token=${verificationToken}`;
        const emailUser = process.env.EMAIL_USER || 'vicup18@gmail.com';

        sendMailWithPreview({
            from: `"Airgo Security" <${emailUser}>`,
            to: user.email,
            subject: 'Verify your Airgo Account',
            html: `<h3>Welcome to Airgo!</h3><p>Click <a href="${verifyUrl}">here</a> to verify your account.</p>`
        });

        res.status(200).json({ message: "If an account exists, a verification email has been sent." });
    } catch (error) {
        res.status(500).json({ message: "Server error." });
    }
});

router.post('/forgot-password', emailActionLimiter, async (req, res) => {
    try {
        const { email } = req.body;
        if (!email) return res.status(400).json({ message: "Email is required." });
        const normalizedEmail = email.trim().toLowerCase();
        const user = await User.findOne({ email: normalizedEmail });

        // Same fix — no user enumeration via this endpoint
        if (!user) {
            return res.status(200).json({ message: "If an account exists, a reset link has been sent." });
        }

        const resetToken = crypto.randomBytes(32).toString('hex');
        user.resetPasswordToken = hashToken(resetToken);
        user.resetPasswordExpires = Date.now() + 3600000;
        await user.save();

        const resetUrl = `${process.env.NEXT_PUBLIC_APP_URL || 'https://airgo.ng'}/reset-password?token=${resetToken}`;
        const emailUser = process.env.EMAIL_USER || 'vicup18@gmail.com';
        sendMailWithPreview({
            from: `"Airgo Security" <${emailUser}>`,
            to: user.email,
            subject: 'Password Reset Request',
            html: `<p>Click <a href="${resetUrl}">here</a> to reset your password. This link is valid for 1 hour.</p>`
        });

        res.status(200).json({ message: "If an account exists, a reset link has been sent." });
    } catch (error) {
        res.status(500).json({ message: "Server error." });
    }
});

router.post('/reset-password', async (req, res) => {
    try {
        const { token, newPassword } = req.body;
        if (!token || !newPassword) {
            return res.status(400).json({ message: "Token and new password are required." });
        }
        const user = await User.findOne({
            resetPasswordToken: hashToken(token),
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
                role: 'client' // Google sign-up is always client — never trust role here either
            });
            await user.save();
        }

        const token = jwt.sign({ userId: user._id }, process.env.JWT_SECRET, { expiresIn: '7d' });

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
        res.status(400).json({ message: "Google Sign-In failed." });
    }
});

// Support Ticket / Contact Enquiry
router.post('/support', async (req, res) => {
    try {
        const { name, email, subject, message } = req.body;
        if (!name || !email || !message) {
            return res.status(400).json({ message: "Name, email, and message are required." });
        }

        sendMailWithPreview({
            from: `"Airgo Support Form" <no-reply@airgo.ng>`,
            to: `support@airgo.ng, airgotravelandtour@gmail.com`,
            subject: `Airgo Enquiry: ${subject} - ${name}`,
            html: `<h3>New Support/Enquiry Message</h3><p><strong>Name:</strong> ${name}</p><p><strong>Email:</strong> ${email}</p><p><strong>Subject:</strong> ${subject}</p><p><strong>Message:</strong></p><div>${message.replace(/\n/g, '<br>')}</div>`,
            text: `New Support/Enquiry Message\n\nName: ${name}\nEmail: ${email}\nSubject: ${subject}\nMessage:\n${message}`
        }).catch(err => console.error("Support mail dispatch failed:", err));

        try {
            sendMailWithPreview({
                from: `"Airgo Concierge" <no-reply@airgo.ng>`,
                to: email,
                subject: `Airgo Enquiry Received: ${subject}`,
                html: `<h3>Hello ${name},</h3><p>Thank you for reaching out to Airgo. We have received your inquiry regarding <strong>"${subject}"</strong> and our concierge team will get back to you as soon as possible.</p><p>For urgent requests, please contact our 24/7 hotline at +234 707 834 4409.</p>`,
                text: `Hello ${name},\n\nThank you for reaching out to Airgo. We have received your inquiry regarding "${subject}".\n\nFor urgent requests, call +234 707 834 4409.`
            }).catch(clientErr => console.error("Auto-response email to client failed:", clientErr.message));
        } catch (clientErr) {
            console.error("Auto-response email setup failed:", clientErr.message);
        }

        res.status(200).json({ message: "Support ticket received and email dispatched." });
    } catch (error) {
        res.status(500).json({ message: "Server error processing support ticket." });
    }
});

// PROFILE — now requires auth + ownership check
router.get('/profile/:id', authMiddleware, async (req, res) => {
    try {
        const isOwner = req.user._id.toString() === req.params.id;
        const isAdmin = ['admin', 'superadmin'].includes(req.user.role);
        if (!isOwner && !isAdmin) {
            return res.status(403).json({ message: "Forbidden." });
        }

        const user = await User.findById(req.params.id).select('-password');
        if (!user) return res.status(404).json({ message: "User not found" });
        res.json({ user });
    } catch (err) {
        res.status(500).json({ message: "Server error" });
    }
});

router.put('/profile/:id', authMiddleware, async (req, res) => {
    try {
        if (req.user._id.toString() !== req.params.id) {
            return res.status(403).json({ message: "Forbidden." });
        }

        const { name, email, phoneNumber, businessName, businessAddress, cacNumber, bankName, accountNumber, accountName, bankCode, city, profileImage } = req.body;
        const user = req.user; // already fetched by authMiddleware, minus password

        if (email) {
            const normalizedEmail = email.trim().toLowerCase();
            const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
            if (!emailRegex.test(normalizedEmail)) {
                return res.status(400).json({ message: "Invalid email format." });
            }
            if (normalizedEmail !== user.email) {
                const existingUser = await User.findOne({ email: normalizedEmail });
                if (existingUser) {
                    return res.status(400).json({ message: "Email is already in use by another account." });
                }
                user.email = normalizedEmail;
            }
        }

        if (phoneNumber) {
            const phoneRegex = /^\+?[0-9]{10,15}$/;
            if (!phoneRegex.test(phoneNumber.trim())) {
                return res.status(400).json({ message: "Invalid phone number format." });
            }
            user.phoneNumber = phoneNumber;
        }

        if (name !== undefined) user.name = name;
        if (businessName !== undefined) user.businessName = businessName;
        if (businessAddress !== undefined) user.businessAddress = businessAddress;
        if (cacNumber !== undefined) user.cacNumber = cacNumber;
        if (bankName !== undefined) user.bankName = bankName;
        if (accountNumber !== undefined) user.accountNumber = accountNumber;
        if (accountName !== undefined) user.accountName = accountName;
        if (bankCode !== undefined) user.bankCode = bankCode;
        if (city !== undefined) user.city = city;

        if (profileImage && profileImage.startsWith('data:image/')) {
            const matches = profileImage.match(/^data:image\/([A-Za-z-+\/]+);base64,(.+)$/);
            if (matches && matches.length === 3) {
                const extension = matches[1] === 'jpeg' ? 'jpg' : matches[1];
                const imageBuffer = Buffer.from(matches[2], 'base64');
                const fileName = `profile-${user._id}-${Date.now()}.${extension}`;
                const uploadDir = path.join(__dirname, '../public/images');

                if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

                fs.writeFileSync(path.join(uploadDir, fileName), imageBuffer);
                user.profileImageUrl = `/images/${fileName}`;
            }
        }

        await user.save();

        const updatedUser = user.toObject();
        delete updatedUser.password;

        res.status(200).json({ message: "Profile updated successfully!", user: updatedUser });
    } catch (error) {
        res.status(500).json({ message: "Server error updating profile" });
    }
});

// Public: called during registration before the user has an account/token.
// Rate-limited (not auth-gated) since it triggers a paid Paystack lookup.
router.post('/resolve-bank-account', bankResolveLimiter, async (req, res) => {
    try {
        const { accountNumber, bankCode } = req.body;
        if (!accountNumber || !bankCode) {
            return res.status(400).json({ success: false, message: "Account number and bank code are required." });
        }

        const axios = require('axios');
        const paystackSecret = (process.env.PAYSTACK_SECRET_KEY || '').trim();
        if (!paystackSecret) {
            throw new Error("Paystack Secret Key is not configured on the server.");
        }

        const response = await axios.get(`https://api.paystack.co/bank/resolve?account_number=${accountNumber.trim()}&bank_code=${bankCode.trim()}`, {
            headers: { Authorization: `Bearer ${paystackSecret}` }
        });

        if (response.data && response.data.status) {
            return res.status(200).json({
                success: true,
                accountName: response.data.data.account_name,
                accountNumber: response.data.data.account_number,
                bankId: response.data.data.bank_id
            });
        } else {
            return res.status(400).json({ success: false, message: response.data.message || "Failed to resolve account." });
        }
    } catch (error) {
        const errMsg = error.response?.data?.message || "Invalid account details or bank resolution failed.";
        res.status(400).json({ success: false, message: errMsg });
    }
});

// 🗑️ SELF-SERVICE ACCOUNT DELETION — identity comes from the token, not the body
router.delete('/account', authMiddleware, async (req, res) => {
    try {
        const userId = req.user._id;
        const { password } = req.body;
        const user = await User.findById(userId);
        if (!user) return res.status(404).json({ message: 'Account not found.' });

        if (user.password && password) {
            const isMatch = await bcrypt.compare(password, user.password);
            if (!isMatch) {
                return res.status(401).json({ message: 'Incorrect password. Please try again.' });
            }
        } else if (user.password && !password) {
            return res.status(400).json({ message: 'Password is required to delete your account.' });
        }

        await User.findByIdAndUpdate(userId, {
            isDeleted: true,
            isActive: false,
            name: 'Deleted User',
            email: `deleted_${userId}@airgo.ng`,
            password: '',
            phoneNumber: '',
            idNumber: '',
            idDocumentUrl: '',
            businessName: '',
            businessAddress: '',
            cacNumber: '',
            cacCertificateUrl: '',
            driversLicenseUrl: '',
            bankName: '',
            accountNumber: '',
            accountName: '',
            bankCode: '',
            fcmToken: '',
            verificationToken: undefined,
            verificationTokenExpires: undefined,
            resetPasswordToken: undefined,
            resetPasswordExpires: undefined,
        });

        const originalEmail = user.email;
        sendMailWithPreview({
            from: `"Airgo" <no-reply@airgo.ng>`,
            to: originalEmail,
            subject: 'Your Airgo Account Has Been Deleted',
            html: `<h3>Account Deletion Confirmed</h3><p>Hello ${user.name || 'Airgo User'},</p><p>We have successfully deleted your Airgo account. Contact <a href="mailto:support@airgo.ng">support@airgo.ng</a> within 30 days to recover it.</p>`,
            text: `Account Deletion Confirmed.\n\nContact support@airgo.ng within 30 days to recover your account.`
        }).catch(err => console.error('Account deletion farewell email failed:', err.message));

        res.status(200).json({ message: 'Your account has been successfully deleted.' });
    } catch (error) {
        res.status(500).json({ message: 'Server error processing account deletion.' });
    }
});

module.exports = router;