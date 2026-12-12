const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const { OAuth2Client } = require('google-auth-library');
const User = require('../../models/user');
const AppMembership = require('../../models/appMembership');
const PropertyPartnerProfile = require('../../models/propertyPartnerProfile');
const VehiclePartnerProfile = require('../../models/vehiclePartnerProfile');
const DriverProfile = require('../../models/driverProfile');
const { applicationDocuments, registeredVehicleOf } = require('../../utils/applicationDocuments');
const fs = require('fs');
const path = require('path');
const { authMiddleware, superadminMiddleware, hotelPartnerMiddleware, accountOwnerOrAdminMiddleware } = require('../../middleware/auth');
const {
    compatibleRole,
    createMembership,
    membershipSummary,
    membershipsForUser,
    normalizeApp,
    profileForRegistration,
    roleForRegistration
} = require('../../services/appAccess');
const { saveProfilePhoto, saveRegistrationDocument } = require('../../utils/registrationDocuments');

const { getJwtSecret } = require('../../utils/jwtSecret');
const DeclinedApplication = require('../../models/declinedApplication');
const { DeclineError, declineApplication, declinedForLogin, declinedMessage } = require('../../services/declineApplication');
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
            family: 4, // Force IPv4 to prevent ENETUNREACH on IPv6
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
const mailerReady = initMailer();

async function sendMailWithPreview(mailOptions, failRequestOnError = false) {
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
            return true;
        } catch (apiError) {
            console.log("❌ Resend API Error:", apiError.response?.data || apiError.message);
        }
    }

    await mailerReady;
    if (!transporter) {
        const error = new Error("Email transporter is not available.");
        console.error("Mail error:", error.message);
        if (failRequestOnError) throw error;
        return false;
    }
    try {
        const info = await transporter.sendMail(mailOptions);
        console.log("======================================");
        console.log(`✉️ Email accepted by SMTP: ${info.messageId}`);
        console.log(`Accepted recipients: ${info.accepted?.length || 0}; rejected recipients: ${info.rejected?.length || 0}`);
        if (info.response) console.log(`SMTP response: ${info.response}`);
        const previewUrl = nodemailer.getTestMessageUrl(info);
        if (previewUrl) {
            console.log(`🔗 Preview URL: ${previewUrl}`);
        }
        console.log("======================================");
        if (info.rejected?.length) throw new Error('The email provider rejected the recipient.');
        return true;
    } catch (e) {
        console.error('Mail error:', e.message);
        if (failRequestOnError) throw e;
        return false;
    }
}

// Apps where people can type the code from the email (Airgo customer app, Stay and Drive). The email
// for these has both the code and a link.
const CODE_APPS = ['rides', 'hotel-partner', 'vehicle'];
const usesEmailCode = (app) => CODE_APPS.includes(app);

function createVerificationToken(app) {
    return usesEmailCode(app)
        ? crypto.randomBytes(4).toString('hex').toUpperCase()
        : crypto.randomBytes(32).toString('hex');
}

function verificationEmailContent(verifyUrl, verificationToken, includeCode) {
    const codeBlock = includeCode
        ? `<p style="margin:24px 0 8px;color:#6E6E68;">Enter this verification code in AirGo:</p>
           <div style="display:inline-block;padding:14px 22px;border-radius:8px;background:#F6F8FB;color:#1A1A18;font-size:28px;font-weight:700;letter-spacing:5px;">${verificationToken}</div>`
        : '';
    const codeText = includeCode ? `\nVerification code: ${verificationToken}\n` : '';
    return {
        html: `<div style="font-family:Arial,sans-serif;color:#1A1A18;line-height:1.5;">
            <h2 style="margin:0 0 12px;">Welcome to AirGo</h2>
            <p>Verify your email address to finish creating your account.</p>
            ${codeBlock}
            <p style="margin:24px 0 12px;">You can also use the button below:</p>
            <a href="${verifyUrl}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#020181;color:#FFFFFF;text-decoration:none;font-weight:600;">Verify email</a>
            <p style="margin-top:24px;color:#6E6E68;font-size:13px;">This verification expires in 24 hours.</p>
        </div>`,
        text: `Welcome to AirGo. Verify your email address to finish creating your account.${codeText}\nVerification link: ${verifyUrl}\nThis verification expires in 24 hours.`,
    };
}

function passwordResetEmailContent(resetUrl, resetToken, includeCode) {
    const codeBlock = includeCode
        ? `<p style="margin:24px 0 8px;color:#6E6E68;">Enter this reset code in AirGo Rides:</p>
           <div style="display:inline-block;padding:14px 22px;border-radius:8px;background:#F6F8FB;color:#1A1A18;font-size:28px;font-weight:700;letter-spacing:5px;">${resetToken}</div>`
        : '';
    const codeText = includeCode ? `\nReset code: ${resetToken}\n` : '';
    return {
        html: `<div style="font-family:Arial,sans-serif;color:#1A1A18;line-height:1.5;">
            <h2 style="margin:0 0 12px;">Reset your AirGo password</h2>
            <p>We received a request to reset your password.</p>
            ${codeBlock}
            <p style="margin:24px 0 12px;">You can also use the button below:</p>
            <a href="${resetUrl}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#020181;color:#FFFFFF;text-decoration:none;font-weight:600;">Reset password</a>
            <p style="margin-top:24px;color:#6E6E68;font-size:13px;">This reset expires in 1 hour. Ignore this email if you did not request it.</p>
        </div>`,
        text: `Reset your AirGo password.${codeText}\nReset link: ${resetUrl}\nThis reset expires in 1 hour.`,
    };
}

// 🟢 REGISTER A NEW USER (Client or Partner)
const VEHICLE_PHOTO_REQUIRED_MESSAGE = 'Add a photo of your bike or car with the number plate showing. If you can\'t see where to add it, update Airgo Drive from the Play Store, or sign up at airgo.ng/join.';

router.post('/register', async (req, res) => {
    try {
        // 🟢 FIXED: Added idNumber, cacCertificateUrl, and driversLicenseUrl to the incoming request
        const {
            name, email, password, phone, role,
            businessName, partnerType, businessAddress,
            idNumber, idDocumentUrl, idDocumentDataUrl,
            cacNumber, cacCertificateUrl, driversLicenseUrl, driversLicenseDataUrl,
            vehicleRegistrationDataUrl, roadworthinessDataUrl, insuranceDataUrl,
            profileImageDataUrl, vehiclePhotoDataUrl,
            bankName, accountNumber, accountName, bankCode, partnerId, city, app
        } = req.body;

        // Every Airgo Drive account (ride drivers, dispatch riders and car-hire owners) signs in with
        // its own email and password. Drivers who work for a car-hire owner don't get accounts at all:
        // the owner manages them (see cars.js).
        if (!email) {
            return res.status(400).json({ message: "Email is required." });
        }
        const normalizedEmail = email.trim().toLowerCase();
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(normalizedEmail)) {
            return res.status(400).json({ message: "Invalid email format." });
        }

        if (!password || String(password).length < 6) {
            return res.status(400).json({ message: "Password must contain at least 6 characters." });
        }

        if (!phone) {
            return res.status(400).json({ message: "Phone number is required." });
        }
        const phoneRegex = /^\+?[0-9]{10,15}$/;
        if (!phoneRegex.test(String(phone).trim())) {
            return res.status(400).json({ message: "Invalid phone number format. It must contain 10-15 digits." });
        }

        // Taxi drivers and dispatch riders must send a photo of their car or bike (Airgo checks it).
        // Older Airgo Drive versions didn't ask for one, so say how to get the version that does.
        if (role === 'driver' && normalizeApp(app) === 'vehicle' && !vehiclePhotoDataUrl) {
            return res.status(400).json({ code: 'VEHICLE_PHOTO_REQUIRED', message: VEHICLE_PHOTO_REQUIRED_MESSAGE });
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
            } else if (partnerType === 'car' || partnerType === 'shuttle') {
                if (!driversLicenseUrl && app !== 'vehicle') {
                    return res.status(400).json({ message: "Car rentals and Taxis must provide a Driver's License." });
                }
            }
        }

        let user = await User.findOne({ email: normalizedEmail });
        if (user) {
            return res.status(409).json({
                code: 'ACCOUNT_EXISTS',
                message: 'An Airgo account already exists with this email. Sign in to add access to another Airgo app.',
                app: normalizeApp(app),
                nextAction: 'LOGIN_AND_ENROLL'
            });
        }

        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        let persistedIdDocumentUrl = idDocumentUrl || '';
        let persistedDriversLicenseUrl = driversLicenseUrl || '';
        if (idDocumentDataUrl) persistedIdDocumentUrl = await saveRegistrationDocument(idDocumentDataUrl, 'vehicle-id');
        if (driversLicenseDataUrl) persistedDriversLicenseUrl = await saveRegistrationDocument(driversLicenseDataUrl, 'vehicle-license');
        const vehicleRegistrationDocumentUrl = vehicleRegistrationDataUrl
            ? await saveRegistrationDocument(vehicleRegistrationDataUrl, 'vehicle-registration') : '';
        const roadworthinessDocumentUrl = roadworthinessDataUrl
            ? await saveRegistrationDocument(roadworthinessDataUrl, 'vehicle-roadworthiness') : '';
        const insuranceDocumentUrl = insuranceDataUrl
            ? await saveRegistrationDocument(insuranceDataUrl, 'vehicle-insurance') : '';
        // Drivers' and riders' car or bike photo: Airgo checks it; customers only see the driver's photo.
        const vehiclePhotoUrl = vehiclePhotoDataUrl
            ? await saveRegistrationDocument(String(vehiclePhotoDataUrl).replace(/\s+/g, ''), 'vehicle-photo') : '';
        // Drivers and dispatch riders add a face photo at sign-up; customers see it on bids and trips.
        const persistedProfileImageUrl = profileImageDataUrl ? await saveProfilePhoto(profileImageDataUrl, 'profile-signup') : '';

        // 🟢 FIXED: Added the missing fields to be saved in MongoDB
        const verificationToken = createVerificationToken(app);
        
        user = new User({
            name,
            email: normalizedEmail,
            password: hashedPassword,
            phoneNumber: String(phone).trim(),
            profileImageUrl: persistedProfileImageUrl,
            idNumber: idNumber || '',
            idDocumentUrl: persistedIdDocumentUrl,
            businessName: businessName || '',
            partnerType: partnerType || 'none',
            businessAddress: businessAddress || '',
            cacNumber: cacNumber || '',
            cacCertificateUrl: cacCertificateUrl || '',
            driversLicenseUrl: persistedDriversLicenseUrl,
            role: role || 'client',
            verificationToken: verificationToken,
            verificationTokenExpires: Date.now() + 24 * 3600000, // 24 hours
            bankName: bankName || '',
            accountNumber: accountNumber || '',
            accountName: accountName || '',
            bankCode: bankCode || '',
            partnerId: partnerId || '',
            city: city || '',
            isApproved: app === 'vehicle' && ['partner', 'driver'].includes(role) ? false : undefined
        });
        await user.save();

        const access = roleForRegistration({ app, role: role || 'client', partnerType });
        const membership = access ? await createMembership(user, access, {
            status: access.app === 'client' ? 'approved' : 'pending',
            metadata: {
                submittedFrom: normalizeApp(app) || 'client',
                ...(access.app === 'property' ? { propertyType: partnerType === 'apartment' ? 'apartment' : 'hotel' } : {})
            },
            profile: profileForRegistration(user, access, {
                ...req.body,
                idDocumentUrl: persistedIdDocumentUrl,
                driversLicenseUrl: persistedDriversLicenseUrl,
                vehicleRegistrationDocumentUrl,
                roadworthinessDocumentUrl,
                insuranceDocumentUrl,
                vehiclePhotoUrl
            })
        }) : null;

        // Send email asynchronously (don't block response if SMTP fails in dev)
        const verifyBaseUrl = app === 'rides'
            ? (process.env.AIRGO_RIDES_VERIFY_URL || 'airgo-rides://verify-email')
            : `${process.env.NEXT_PUBLIC_APP_URL || 'https://airgo.ng'}/verify-email`;
        const verifyUrl = `${verifyBaseUrl}?token=${encodeURIComponent(verificationToken)}`;
        const verificationMessage = verificationEmailContent(verifyUrl, verificationToken, usesEmailCode(app));
        const emailUser = process.env.EMAIL_USER || 'vicup18@gmail.com';
        await sendMailWithPreview({
            from: `"Airgo Security" <${emailUser}>`,
            to: user.email,
            subject: 'Verify your Airgo Account',
            ...verificationMessage,
        }, true);

        res.status(201).json({
            message: "User created successfully! Please check your email to verify.",
            userId: user._id,
            role: user.role,
            membership: membership ? membershipSummary(membership) : null
        });
    } catch (error) {
        console.error('[register] failed:', error.code || '', error.message);
        res.status(error.status || 500).json({
            code: error.code,
            message: error.status ? error.message : "Server error",
            error: error.message
        });
    }
});

// 🟢 RESEND VERIFICATION EMAIL
router.post('/resend-verification', async (req, res) => {
    try {
        const { email, app } = req.body;
        if (!email) return res.status(400).json({ message: "Email is required." });
        
        const user = await User.findOne({ email: email.trim().toLowerCase() });
        if (!user) return res.status(404).json({ message: "User not found." });
        if (user.isEmailVerified) return res.status(400).json({ message: "Email is already verified." });

        const verificationToken = createVerificationToken(app);
        user.verificationToken = verificationToken;
        user.verificationTokenExpires = Date.now() + 24 * 3600000;
        await user.save();

        const verifyBaseUrl = app === 'rides'
            ? (process.env.AIRGO_RIDES_VERIFY_URL || 'airgo-rides://verify-email')
            : `${process.env.NEXT_PUBLIC_APP_URL || 'https://airgo.ng'}/verify-email`;
        const verifyUrl = `${verifyBaseUrl}?token=${encodeURIComponent(verificationToken)}`;
        const verificationMessage = verificationEmailContent(verifyUrl, verificationToken, usesEmailCode(app));
        const emailUser = process.env.EMAIL_USER || 'vicup18@gmail.com';
        await sendMailWithPreview({
            from: `"Airgo Security" <${emailUser}>`,
            to: user.email,
            subject: 'Verify your Airgo Account',
            ...verificationMessage,
        }, true);

        res.status(200).json({ message: "Verification email sent successfully." });
    } catch (error) {
        res.status(500).json({ message: "Server error", error: error.message });
    }
});

// 🟢 LOGIN AN EXISTING USER
const PARTNER_ROLES = ['partner', 'driver'];
const PARTNER_ACCOUNT_MESSAGE = 'This is a partner account. Please sign in with the Airgo partner app, or use a different email for customer bookings.';
const ADMIN_ROLES = ['admin', 'superadmin'];
const ADMIN_ACCOUNT_MESSAGE = 'Airgo admin accounts cannot sign in to the customer app. Use the admin dashboard on airgo.ng, or a separate personal account for bookings.';

/** The last declined application of a kept account for this app (shown when they come back to apply again). */
async function latestDecline(userId, app) {
    const record = await DeclinedApplication.findOne({ userId: String(userId), app }).sort({ declinedAt: -1 }).lean();
    return record ? { app: record.app, reason: record.reason, declinedAt: record.declinedAt, message: declinedMessage(record) } : undefined;
}

router.post('/login', async (req, res) => {
    try {
        const { email, password, app } = req.body;
        if (!email || !password) return res.status(400).json({ message: "Email and password are required." });
        const normalizedEmail = email.trim().toLowerCase();
        const requestedApp = app ? normalizeApp(app) : null;
        if (app && !requestedApp) return res.status(400).json({ code: 'INVALID_APP', message: 'Unknown Airgo application.' });
        
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(normalizedEmail)) {
            return res.status(400).json({ message: "Invalid email format." });
        }

        // 1. Find the user by email
        const user = await User.findOne({ email: normalizedEmail });
        if (!user) {
            // A declined applicant whose account was removed: tell them why (only with their old password).
            const declined = await declinedForLogin(normalizedEmail, password, bcrypt);
            if (declined) {
                return res.status(403).json({ code: 'APPLICATION_DECLINED', app: declined.app, reason: declined.reason, message: declinedMessage(declined) });
            }
            return res.status(400).json({ code: 'INVALID_CREDENTIALS', message: "Invalid credentials" });
        }

        // 🟢 CHECK IF ACCOUNT IS LOCKED
        if (user.lockUntil && user.lockUntil > Date.now()) {
            return res.status(429).json({ message: "Too many failed attempts. Please try again in 15 minutes." });
        }

        // 🟢 THE KILL SWITCH: Block deactivated users from logging in
        if (user.isActive === false) {
            return res.status(403).json({ message: "This account has been deactivated by Airgo. Please contact support." });
        }

        // Block soft-deleted users from logging in
        if (user.isDeleted === true) {
            return res.status(403).json({ message: "This account has been deleted. Please contact support." });
        }

        // 2. Check if the password matches the scrambled password
        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            user.loginAttempts = (user.loginAttempts || 0) + 1;
            if (user.loginAttempts >= 5) {
                user.lockUntil = Date.now() + 15 * 60 * 1000; // 15 mins
            }
            await user.save();
            return res.status(400).json({ code: 'INVALID_CREDENTIALS', message: "Invalid credentials" });
        }

        if (process.env.BYPASS_EMAIL_VERIFICATION !== 'true' && !user.isEmailVerified && user.role !== 'admin') {
            return res.status(403).json({ code: 'EMAIL_NOT_VERIFIED', email: user.email, message: "Please verify your email address before logging in." });
        }

        // Partner and driver accounts belong in the partner apps, not the customer app.
        if (requestedApp === 'client' && PARTNER_ROLES.includes(user.role)) {
            return res.status(403).json({ code: 'PARTNER_ACCOUNT', message: PARTNER_ACCOUNT_MESSAGE });
        }
        if (requestedApp === 'client' && ADMIN_ROLES.includes(user.role)) {
            return res.status(403).json({ code: 'ADMIN_ACCOUNT', message: ADMIN_ACCOUNT_MESSAGE });
        }

        let membership = null;
        if (requestedApp) {
            const memberships = await membershipsForUser(user, requestedApp);
            membership = memberships.find(item => item.status === 'approved') || memberships[0] || null;
            if (membership && !['approved', 'pending'].includes(membership.status)) {
                return res.status(403).json({
                    code: `APP_ACCESS_${membership.status.toUpperCase()}`,
                    message: `Your ${requestedApp} application is ${membership.status}.`,
                    membership: membershipSummary(membership)
                });
            }
        } else if ((user.role === 'partner' || user.role === 'driver') && user.isApproved === false) {
            return res.status(403).json({ message: `Your ${user.role} account is pending approval by the Superadmin. You will receive an email once approved.` });
        }

        // Reset login attempts on successful login
        user.loginAttempts = 0;
        user.lockUntil = undefined;
        await user.save();

        // 3. Create a secure token (VIP Pass)
        const token = jwt.sign(
            { userId: user._id, ...(requestedApp ? { app: requestedApp } : {}) },
            getJwtSecret(),
            { expiresIn: requestedApp && !membership ? '1h' : '7d' }
        );
        const effective = membership ? compatibleRole(membership, user) : { role: user.role, partnerType: user.partnerType };

        res.status(200).json({
            token,
            id: user._id,
            userId: user._id,
            name: user.name,
            email: user.email,
            phone: user.phoneNumber,
            phoneNumber: user.phoneNumber,
            role: effective.role,
            isApproved: membership ? membership.status === 'approved' : user.isApproved,
            partnerType: effective.partnerType,
            businessName: user.businessName,
            profileImageUrl: user.profileImageUrl || '',
            app: requestedApp,
            membershipRole: membership?.role,
            membership: membership ? membershipSummary(membership) : null,
            enrollmentRequired: Boolean(requestedApp && !membership),
            nextAction: requestedApp && !membership ? 'COMPLETE_APP_ENROLLMENT' : undefined,
            declinedApplication: requestedApp && !membership ? await latestDecline(user._id, requestedApp) : undefined
        });
    } catch (error) {
        res.status(500).json({ message: "Server error", error: error.message });
    }
});

// Hotel/shortlet partner mobile login. This endpoint deliberately applies
// stricter role checks than the shared Airgo login endpoint.
router.post('/partner-login', async (req, res) => {
    try {
        const { email, password } = req.body;
        if (!email || !password) {
            return res.status(400).json({ message: 'Email and password are required.' });
        }

        const normalizedEmail = email.trim().toLowerCase();
        const user = await User.findOne({ email: normalizedEmail });
        if (!user) {
            const declined = await declinedForLogin(normalizedEmail, password, bcrypt);
            if (declined) {
                return res.status(403).json({ code: 'APPLICATION_DECLINED', app: declined.app, reason: declined.reason, message: declinedMessage(declined) });
            }
            return res.status(400).json({ message: 'Invalid credentials' });
        }

        if (user.lockUntil && user.lockUntil > Date.now()) {
            return res.status(429).json({ message: 'Too many failed attempts. Please try again in 15 minutes.' });
        }
        if (user.isActive === false || user.isDeleted === true) {
            return res.status(403).json({ message: 'This account is not active. Please contact Airgo support.' });
        }

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            user.loginAttempts = (user.loginAttempts || 0) + 1;
            if (user.loginAttempts >= 5) user.lockUntil = Date.now() + 15 * 60 * 1000;
            await user.save();
            return res.status(400).json({ message: 'Invalid credentials' });
        }

        if (process.env.BYPASS_EMAIL_VERIFICATION !== 'true' && user.isEmailVerified !== true) {
            return res.status(403).json({ code: 'EMAIL_NOT_VERIFIED', email: user.email, message: 'Please verify your email address before logging in.' });
        }

        const memberships = await membershipsForUser(user, 'property');
        const membership = memberships.find(item => item.status === 'approved') || memberships[0] || null;
        if (!membership) {
            const enrollmentToken = jwt.sign({ userId: user._id, app: 'property' }, getJwtSecret(), { expiresIn: '1h' });
            return res.status(200).json({
                token: enrollmentToken,
                enrollmentRequired: true,
                nextAction: 'COMPLETE_APP_ENROLLMENT',
                app: 'property',
                declinedApplication: await latestDecline(user._id, 'property'),
                user: { id: user._id, name: user.name, email: user.email, phoneNumber: user.phoneNumber }
            });
        }
        if (!['approved', 'pending'].includes(membership.status)) {
            return res.status(403).json({
                code: `APP_ACCESS_${membership.status.toUpperCase()}`,
                message: `Your property application is ${membership.status}.`,
                membership: membershipSummary(membership)
            });
        }

        user.loginAttempts = 0;
        user.lockUntil = undefined;
        await user.save();

        const token = jwt.sign({ userId: user._id, app: 'property' }, getJwtSecret(), { expiresIn: '7d' });
        const effective = compatibleRole(membership, user);
        const propertyProfile = await PropertyPartnerProfile.findOne({ membershipId: membership._id }).lean();
        res.status(200).json({
            token,
            user: {
                id: user._id,
                name: user.name,
                email: user.email,
                phoneNumber: user.phoneNumber,
                role: effective.role,
                partnerType: effective.partnerType,
                businessName: propertyProfile?.businessName || user.businessName,
                profileImageUrl: user.profileImageUrl || '',
                isApproved: membership.status === 'approved',
                membershipRole: membership.role
            },
            membership: membershipSummary(membership)
        });
    } catch (error) {
        res.status(500).json({ message: 'Server error', error: error.message });
    }
});

router.post('/partner-register', async (req, res) => {
    try {
        const {
            name, email, password, phone, city, partnerType, businessName, businessAddress,
            bankName, bankCode, accountNumber, accountName, cacNumber,
            idDocumentDataUrl, cacCertificateDataUrl
        } = req.body;
        if (!name || !email || !password || !phone || !city || !accountNumber) {
            return res.status(400).json({ message: 'Name, email, password, phone, city, and account number are required.' });
        }
        if (password.length < 8) return res.status(400).json({ message: 'Password must be at least 8 characters.' });
        const normalizedEmail = email.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) return res.status(400).json({ message: 'Invalid email format.' });
        if (!/^\+?[0-9]{10,15}$/.test(phone.replace(/\s/g, ''))) return res.status(400).json({ message: 'Invalid phone number.' });
        if (!/^\d{10}$/.test(accountNumber)) return res.status(400).json({ message: 'Account number must contain 10 digits.' });
        if (await User.exists({ email: normalizedEmail })) {
            return res.status(409).json({
                code: 'ACCOUNT_EXISTS',
                message: 'An Airgo account already exists with this email. Sign in to add property management access.',
                app: 'property',
                nextAction: 'LOGIN_AND_ENROLL'
            });
        }

        const idDocumentUrl = await saveRegistrationDocument(idDocumentDataUrl, 'partner-id');
        const cacCertificateUrl = await saveRegistrationDocument(cacCertificateDataUrl, 'partner-cac');
        const verificationToken = createVerificationToken('hotel-partner');
        const applicationStatusToken = crypto.randomBytes(24).toString('hex');
        const user = await User.create({
            name: name.trim(), email: normalizedEmail, password: await bcrypt.hash(password, 10),
            phoneNumber: phone.replace(/\s/g, ''), city: city.trim(), role: 'partner',
            partnerType: partnerType === 'apartment' ? 'apartment' : 'hotel',
            businessName: businessName || '', businessAddress: businessAddress || city,
            idDocumentUrl, cacNumber: cacNumber || '', cacCertificateUrl,
            bankName: bankName || '', bankCode: bankCode || '', accountNumber,
            accountName: accountName || '', isApproved: false, isEmailVerified: false,
            verificationToken, verificationTokenExpires: Date.now() + 24 * 3600000,
            applicationStatusToken
        });
        const access = { app: 'property', role: 'property-owner' };
        const membership = await createMembership(user, access, {
            status: 'pending',
            metadata: { submittedFrom: 'property', propertyType: partnerType === 'apartment' ? 'apartment' : 'hotel' },
            profile: profileForRegistration(user, access, {
                ...req.body,
                idDocumentUrl,
                cacCertificateUrl
            })
        });

        const verifyBaseUrl = process.env.AIRGO_HOTEL_PARTNER_VERIFY_URL || 'airgo-hotel-partner://verify-email';
        const verifyUrl = `${verifyBaseUrl}?token=${encodeURIComponent(verificationToken)}`;
        const verificationMessage = verificationEmailContent(verifyUrl, verificationToken, true);
        const emailUser = process.env.EMAIL_USER || 'vicup18@gmail.com';
        const emailSent = await sendMailWithPreview({
            from: `"Airgo Security" <${emailUser}>`, to: user.email,
            subject: 'Verify your Airgo Partner Account', ...verificationMessage
        }, false);

        res.status(201).json({
            message: emailSent
                ? 'Partner application submitted. Verify your email while Airgo reviews your documents.'
                : 'Partner application submitted, but the verification email could not be sent. Use resend verification from sign in.',
            emailSent,
            applicationId: String(user._id), applicationStatusToken, email: user.email,
            membership: membershipSummary(membership)
        });
    } catch (error) {
        res.status(400).json({ message: error.message });
    }
});

router.get('/partner-application/:id', async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Partner application not found.' });
    const user = await User.findById(req.params.id).select('role partnerType isApproved isEmailVerified idDocumentUrl cacCertificateUrl applicationStatusToken');
    const membership = user ? await AppMembership.findOne({ userId: user._id, app: 'property' }).select('+applicationStatusToken').sort({ createdAt: -1 }) : null;
    if (!membership) {
        // Declined: the application (and maybe the account) is gone; the status token still shows why.
        const declined = req.query.token
            ? await DeclinedApplication.findOne({ userId: String(req.params.id), app: 'property', applicationStatusTokens: String(req.query.token) }).sort({ declinedAt: -1 }).lean()
            : null;
        if (declined) {
            return res.json({ isApproved: false, declined: true, reason: declined.reason, declinedAt: declined.declinedAt,
                accountDeleted: declined.accountDeleted, message: declinedMessage(declined), isEmailVerified: true, detailsReceived: true, documentsReceived: true });
        }
    }
    if (!user) return res.status(404).json({ message: 'Partner application not found.' });
    if (!membership && user.role !== 'partner') return res.status(404).json({ message: 'Partner application not found.' });
    const validTokens = [membership?.applicationStatusToken, user.applicationStatusToken].filter(Boolean);
    if (!req.query.token || !validTokens.includes(req.query.token)) return res.status(403).json({ message: 'Invalid application status token.' });
    res.json({
        isApproved: membership ? membership.status === 'approved' : user.isApproved === true,
        isEmailVerified: user.isEmailVerified === true,
        detailsReceived: true,
        documentsReceived: membership ? true : Boolean(user.idDocumentUrl && user.cacCertificateUrl),
        partnerType: membership?.metadata?.propertyType || user.partnerType
    });
});

// Used on every app launch to validate both the token and current account
// authorization. Deactivated or reclassified partners lose access immediately.
router.get('/partner-session', authMiddleware, hotelPartnerMiddleware, async (req, res) => {
    const user = req.user;
    const membership = req.appMembership;
    const effective = compatibleRole(membership, user);
    const propertyProfile = membership?._id
        ? await PropertyPartnerProfile.findOne({ membershipId: membership._id }).lean()
        : null;
    res.status(200).json({
        user: {
            id: user._id,
            name: user.name,
            email: user.email,
            phoneNumber: user.phoneNumber,
            role: effective.role,
            partnerType: effective.partnerType,
            businessName: propertyProfile?.businessName || user.businessName,
            profileImageUrl: user.profileImageUrl || '',
            isApproved: membership ? membership.status === 'approved' : user.isApproved === true,
            membershipRole: membership?.role
        },
        membership: membership ? membershipSummary(membership) : null
    });
});

// ==========================================
// 🛡️ SUPERADMIN ONLY ROUTES
// ==========================================

// 🟢 GET ALL PARTNERS & DRIVERS (For Superadmin Dashboard)
// ==========================================
// SUPERADMIN: HELP SOMEONE WHO COULD NOT VERIFY THEIR EMAIL IN TIME
// ==========================================

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Accounts whose email is not verified yet, newest first; `q` searches email and name. */
router.get('/admin/unverified', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        const q = String(req.query.q || '').trim().slice(0, 100);
        const filter = {
            isEmailVerified: { $ne: true },
            isDeleted: { $ne: true },
            role: { $nin: ['admin', 'superadmin'] }
        };
        if (q) filter.$or = [{ email: { $regex: escapeRegex(q), $options: 'i' } }, { name: { $regex: escapeRegex(q), $options: 'i' } }];
        const users = await User.find(filter)
            .select('name email role partnerType phoneNumber createdAt verificationTokenExpires')
            .sort({ createdAt: -1 }).limit(25).lean();
        const now = Date.now();
        res.json(users.map(user => ({
            id: String(user._id),
            name: user.name || '',
            email: user.email,
            role: user.role,
            partnerType: user.partnerType || '',
            phoneNumber: user.phoneNumber || '',
            createdAt: user.createdAt,
            linkExpiresAt: user.verificationTokenExpires || null,
            linkExpired: !user.verificationTokenExpires || new Date(user.verificationTokenExpires).getTime() <= now
        })));
    } catch (error) {
        res.status(500).json({ message: 'Could not load unverified accounts.', error: error.message });
    }
});

/**
 * Sends the person a new verification email (the old link stops working). It has a link that opens
 * airgo.ng and a code they can type in the app, so it works whichever Airgo app they signed up with.
 */
router.post('/admin/users/:id/resend-verification', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        if (!/^[a-f0-9]{24}$/i.test(String(req.params.id))) return res.status(400).json({ message: 'Invalid account.' });
        const user = await User.findById(req.params.id);
        if (!user || user.isDeleted) return res.status(404).json({ message: 'Account not found.' });
        if (user.isEmailVerified) return res.status(400).json({ message: 'This email address is already verified.' });

        const verificationToken = createVerificationToken('rides'); // a short code that can also be typed
        user.verificationToken = verificationToken;
        user.verificationTokenExpires = Date.now() + 24 * 3600000;
        await user.save();

        const verifyUrl = `${process.env.NEXT_PUBLIC_APP_URL || 'https://airgo.ng'}/verify-email?token=${encodeURIComponent(verificationToken)}`;
        const emailUser = process.env.EMAIL_USER || 'vicup18@gmail.com';
        const sent = await sendMailWithPreview({
            from: `"Airgo Security" <${emailUser}>`,
            to: user.email,
            subject: 'Verify your Airgo Account',
            ...verificationEmailContent(verifyUrl, verificationToken, true),
        }, false);
        console.log(`[admin] ${req.user.email} resent the verification email to ${user.email} (${sent ? 'sent' : 'failed'})`);
        if (!sent) {
            return res.status(502).json({ message: `The email to ${user.email} could not be sent. Try again in a few minutes.` });
        }
        res.json({
            message: `A new verification email was sent to ${user.email}. Its link and code work for 24 hours.`,
            linkExpiresAt: user.verificationTokenExpires
        });
    } catch (error) {
        res.status(500).json({ message: 'Could not resend the verification email.', error: error.message });
    }
});

router.get('/partners', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        const [legacyUsers, memberships] = await Promise.all([
            User.find({ role: { $in: ['partner', 'driver'] } }).select('-password').sort({ createdAt: -1 }).lean(),
            AppMembership.find({ app: { $in: ['vehicle', 'property'] } }).populate('userId', '-password').sort({ createdAt: -1 }).lean()
        ]);
        // Everything each applicant uploaded at sign-up lives on their role profile, not the user record.
        const membershipIds = memberships.map(item => item._id);
        const [vehicleProfiles, driverProfiles, propertyProfiles] = await Promise.all([
            VehiclePartnerProfile.find({ membershipId: { $in: membershipIds } }).lean(),
            DriverProfile.find({ membershipId: { $in: membershipIds } }).lean(),
            PropertyPartnerProfile.find({ membershipId: { $in: membershipIds } }).lean()
        ]);
        const profileByMembership = new Map();
        for (const profile of [...vehicleProfiles, ...driverProfiles, ...propertyProfiles]) {
            profileByMembership.set(String(profile.membershipId), profile);
        }

        const represented = new Set();
        const applications = memberships.filter(item => item.userId).map(item => {
            represented.add(`${item.userId._id}:${item.app}`);
            const effective = compatibleRole(item, item.userId);
            const profile = profileByMembership.get(String(item._id)) || {};
            return {
                ...item.userId,
                ...effective,
                membershipId: String(item._id),
                membershipRole: item.role,
                membershipStatus: item.status,
                app: item.app,
                isApproved: item.status === 'approved',
                businessName: profile.businessName || item.userId.businessName,
                businessAddress: profile.businessAddress || item.userId.businessAddress,
                cacNumber: profile.cacNumber || item.userId.cacNumber,
                licenseNumber: profile.licenseNumber || '',
                registeredVehicle: registeredVehicleOf(profile),
                documents: applicationDocuments(item.userId, profile)
            };
        });
        for (const user of legacyUsers) {
            const app = ['hotel', 'apartment'].includes(user.partnerType) ? 'property' : 'vehicle';
            if (!represented.has(`${user._id}:${app}`)) {
                applications.push({ ...user, documents: applicationDocuments(user, {}), registeredVehicle: null });
            }
        }
        res.status(200).json(applications);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// 🟢 APPROVE A PARTNER (For Superadmin Dashboard)
router.put('/approve-partner/:id', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        const partner = await User.findById(req.params.id);
        if (!partner) {
            return res.status(404).json({ message: "Partner not found." });
        }

        const membershipQuery = req.body.membershipId
            ? { _id: req.body.membershipId, userId: partner._id }
            : { userId: partner._id, status: 'pending', ...(req.body.app ? { app: normalizeApp(req.body.app) } : {}) };
        const membership = await AppMembership.findOneAndUpdate(membershipQuery, {
            $set: { status: 'approved', approvedAt: new Date(), approvedBy: req.user._id }
        }, { new: true, sort: { createdAt: -1 } });

        if (['partner', 'driver'].includes(partner.role)) {
            partner.isApproved = true;
            await partner.save();
        }

        // Send approval email to partner (background dispatch)
        try {
            const emailUser = process.env.EMAIL_USER || 'vicup18@gmail.com';
            sendMailWithPreview({
                from: `"Airgo Concierge" <no-reply@airgo.ng>`,
                to: partner.email,
                subject: `Airgo ${partner.role === 'driver' ? 'Driver' : 'Partner'} Application Approved!`,
                html: `
                    <h3>Hello ${partner.name || (partner.role === 'driver' ? 'Driver' : 'Partner')},</h3>
                    <p>We are excited to inform you that your registration as an Airgo ${partner.role === 'driver' ? 'driver' : 'partner'} has been officially approved!</p>
                    <p>You can now log in to your ${partner.role === 'driver' ? 'driver' : 'partner'} dashboard to ${partner.role === 'driver' ? 'manage your assigned rides' : 'list your properties/vehicles and manage reservations'}.</p>
                    <p>Login URL: <a href="https://airgo.ng/login">https://airgo.ng/login</a></p>
                    <br>
                    <p>Thank you for partnering with Airgo!</p>
                    <p>Best regards,<br>Airgo Operations Team</p>
                `,
                text: `Hello ${partner.name || (partner.role === 'driver' ? 'Driver' : 'Partner')},\n\nWe are excited to inform you that your registration as an Airgo ${partner.role === 'driver' ? 'driver' : 'partner'} has been officially approved!\n\nYou can now log in to your ${partner.role === 'driver' ? 'driver' : 'partner'} dashboard to ${partner.role === 'driver' ? 'manage your assigned rides' : 'list your properties/vehicles and manage reservations'}.\n\nLogin URL: https://airgo.ng/login\n\nThank you for partnering with Airgo!\n\nBest regards,\nAirgo Operations Team`
            }).catch(emailErr => {
                console.error("❌ Failed to send partner approval email:", emailErr.message);
            });
            console.log(`✉️ Partner approval notification email dispatch initiated for ${partner.email}`);
        } catch (err) {
            console.error("Error setting up partner approval mail:", err);
        }

        const updatedPartnerObj = partner.toObject();
        delete updatedPartnerObj.password;

        res.status(200).json({
            ...updatedPartnerObj,
            membership: membership ? membershipSummary(membership) : null
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// 🟢 TOGGLE PARTNER ACTIVE STATUS (Superadmin Kill Switch)
router.put('/toggle-status/:id', authMiddleware, superadminMiddleware, async (req, res) => {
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
router.put('/delete-partner/:id', authMiddleware, superadminMiddleware, async (req, res) => {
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
router.put('/restore-partner/:id', authMiddleware, superadminMiddleware, async (req, res) => {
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

// 🟠 DECLINE A PARTNER / DRIVER APPLICATION (with the reason, emailed to them)
// A fresh applicant's account is removed so the same email can sign up again; someone who also
// uses Airgo another way keeps their account and simply applies again from the app.
const escapeHtmlText = (value) => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

router.put('/decline-partner/:id', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        const reason = String(req.body?.reason || '').trim().replace(/\s+\n/g, '\n');
        if (reason.length < 5) return res.status(400).json({ code: 'REASON_REQUIRED', message: 'Write the reason for declining (at least a few words) so the applicant knows what to fix.' });
        if (reason.length > 1000) return res.status(400).json({ code: 'REASON_TOO_LONG', message: 'Keep the reason under 1,000 characters.' });

        const result = await declineApplication({
            userId: req.params.id,
            membershipId: req.body?.membershipId,
            app: req.body?.app,
            reason,
            admin: req.user
        });

        const firstName = String(result.name || '').trim().split(/\s+/)[0] || 'there';
        const nextStep = result.accountDeleted
            ? `When you're ready, sign up again with this same email in ${result.signupWhere}.`
            : `When you're ready, sign in to ${result.appName} with your usual Airgo email and password and submit your application again.`;
        sendMailWithPreview({
            from: '"Airgo Partner Team" <no-reply@airgo.ng>',
            to: result.email,
            subject: `Your ${result.appName} application`,
            text: `Hi ${firstName},\n\nThank you for applying to ${result.appName}. We reviewed your application and could not approve it yet.\n\nReason:\n${reason}\n\nWhat to do next:\n${nextStep}\n\nIf you have questions, reply to support@airgo.ng.\n\nAirgo Partner Team`,
            html: `<div style="font-family:Arial,sans-serif;color:#1A1A18;line-height:1.5;max-width:560px">
                <p>Hi ${escapeHtmlText(firstName)},</p>
                <p>Thank you for applying to ${escapeHtmlText(result.appName)}. We reviewed your application and could not approve it yet.</p>
                <p style="margin:18px 0 6px;font-weight:700">Reason</p>
                <div style="background:#FFF7E6;border-left:4px solid #FFB71C;padding:12px 14px;white-space:pre-wrap">${escapeHtmlText(reason)}</div>
                <p style="margin:18px 0 6px;font-weight:700">What to do next</p>
                <p style="margin:0">${escapeHtmlText(nextStep)}</p>
                <p style="margin-top:22px">If you have questions, write to <a href="mailto:support@airgo.ng">support@airgo.ng</a>.</p>
                <p>Airgo Partner Team</p></div>`
        }).catch(error => console.error('Decline email failed:', error.message));

        res.json({
            message: result.accountDeleted
                ? `Declined. ${result.email} has been emailed the reason and can sign up again with the same email.`
                : `Declined. ${result.email} has been emailed the reason. Their account was kept because it has ${result.keptBecause.join(' and ')}; they can apply again from ${result.appName}.`,
            accountDeleted: result.accountDeleted,
            declined: {
                id: String(result.record._id), email: result.email, name: result.name, app: result.app,
                reason, declinedAt: result.record.declinedAt, accountDeleted: result.accountDeleted
            }
        });
    } catch (error) {
        if (error instanceof DeclineError) return res.status(error.status).json({ code: error.code, message: error.message });
        console.error('Decline application error:', error);
        res.status(500).json({ message: 'Could not decline this application.' });
    }
});

// Declined applications (newest first) for the admin's "Declined" list.
router.get('/declined-applications', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        const records = await DeclinedApplication.find({}).sort({ declinedAt: -1 }).limit(300).lean();
        res.json(records.map(record => ({
            id: String(record._id), email: record.email, name: record.name, phoneNumber: record.phoneNumber,
            businessName: record.businessName, app: record.app, role: record.role, reason: record.reason,
            declinedAt: record.declinedAt, declinedBy: record.declinedBy, accountDeleted: record.accountDeleted
        })));
    } catch (error) {
        res.status(500).json({ message: 'Could not load declined applications.' });
    }
});

// ==========================================
// 🔐 AUTH UPGRADES (Email, Password, Google)
// ==========================================

router.post('/verify-email', async (req, res) => {
    try {
        // Typed codes ("a1b2 c3d4") are matched however they were typed; links carry the exact token.
        const raw = String(req.body.token || '').trim();
        const compact = raw.replace(/[\s-]/g, '');
        const token = /^[0-9a-f]{8}$/i.test(compact) ? compact.toUpperCase() : raw;
        if (!token) return res.status(400).json({ message: "Invalid or expired token." });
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

// 🟢 RESEND EMAIL VERIFICATION TOKEN
router.post('/resend-verification', async (req, res) => {
    try {
        const { email, app } = req.body;
        if (!email) {
            return res.status(400).json({ message: "Email is required." });
        }
        const normalizedEmail = email.trim().toLowerCase();
        const user = await User.findOne({ email: normalizedEmail });
        if (!user) {
            return res.status(404).json({ message: "No account found with this email." });
        }
        if (user.isEmailVerified) {
            return res.status(400).json({ message: "This email address is already verified." });
        }

        const verificationToken = createVerificationToken(app);
        user.verificationToken = verificationToken;
        user.verificationTokenExpires = Date.now() + 24 * 3600000; // 24 hours
        await user.save();

        const verifyBaseUrl = app === 'rides'
            ? (process.env.AIRGO_RIDES_VERIFY_URL || 'airgo-rides://verify-email')
            : `${process.env.NEXT_PUBLIC_APP_URL || 'https://airgo.ng'}/verify-email`;
        const verifyUrl = `${verifyBaseUrl}?token=${encodeURIComponent(verificationToken)}`;
        const verificationMessage = verificationEmailContent(verifyUrl, verificationToken, app === 'rides');
        const emailUser = process.env.EMAIL_USER || 'vicup18@gmail.com';
        
        await sendMailWithPreview({
            from: `"Airgo Security" <${emailUser}>`,
            to: user.email,
            subject: 'Verify your Airgo Account',
            ...verificationMessage,
        }, true);

        res.status(200).json({ message: "Verification email resent successfully. Please check your inbox." });
    } catch (error) {
        res.status(500).json({ message: "Server error.", error: error.message });
    }
});

router.post('/forgot-password', async (req, res) => {
    try {
        const { email, app } = req.body;
        if (!email) {
            return res.status(400).json({ message: "Email is required." });
        }
        const normalizedEmail = email.trim().toLowerCase();
        const user = await User.findOne({ email: normalizedEmail });
        if (!user) return res.status(404).json({ message: "No account found with this email." });

        const resetToken = app === 'rides'
            ? crypto.randomBytes(4).toString('hex').toUpperCase()
            : crypto.randomBytes(32).toString('hex');
        user.resetPasswordToken = resetToken;
        user.resetPasswordExpires = Date.now() + 3600000; // 1 hour
        await user.save();

        const resetBaseUrl = app === 'rides'
            ? (process.env.AIRGO_RIDES_RESET_URL || 'airgo-rides://reset-password')
            : `${process.env.NEXT_PUBLIC_APP_URL || 'https://airgo.ng'}/reset-password`;
        const resetUrl = `${resetBaseUrl}?token=${encodeURIComponent(resetToken)}`;
        const resetMessage = passwordResetEmailContent(resetUrl, resetToken, app === 'rides');
        const emailUser = process.env.EMAIL_USER || 'vicup18@gmail.com';
        await sendMailWithPreview({
            from: `"Airgo Security" <${emailUser}>`,
            to: user.email,
            subject: 'Password Reset Request',
            ...resetMessage,
        }, true);

        res.status(200).json({ message: "Password reset instructions sent to your email." });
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
        const { credential, app } = req.body;
        const ticket = await googleClient.verifyIdToken({
            idToken: credential,
            audience: process.env.GOOGLE_CLIENT_ID,
        });
        const payload = ticket.getPayload();
        const email = payload.email;
        const name = payload.name;
        
        let user = await User.findOne({ email });
        let isLinked = false;
        
        if (user && normalizeApp(app) === 'client' && PARTNER_ROLES.includes(user.role)) {
            return res.status(403).json({ code: 'PARTNER_ACCOUNT', message: PARTNER_ACCOUNT_MESSAGE });
        }
        if (user && normalizeApp(app) === 'client' && ADMIN_ROLES.includes(user.role)) {
            return res.status(403).json({ code: 'ADMIN_ACCOUNT', message: ADMIN_ACCOUNT_MESSAGE });
        }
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

        const token = jwt.sign({ userId: user._id }, getJwtSecret(), { expiresIn: '7d' });
        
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
            profileImageUrl: user.profileImageUrl || '',
            isLinked
        });
    } catch (error) {
        res.status(400).json({ message: "Google Sign-In failed.", error: error.message });
    }
});

// 🟢 8. POST: Support Ticket / Contact Enquiry
router.post('/support', async (req, res) => {
    try {
        const { name, email, subject, message } = req.body;
        if (!name || !email || !message) {
            return res.status(400).json({ message: "Name, email, and message are required." });
        }

        // Send email to Airgo Support (background dispatch)
        sendMailWithPreview({
            from: `"Airgo Support Form" <no-reply@airgo.ng>`,
            to: `support@airgo.ng, airgotravelandtour@gmail.com`,
            subject: `Airgo Enquiry: ${subject} - ${name}`,
            html: `
                <h3>New Support/Enquiry Message</h3>
                <p><strong>Name:</strong> ${name}</p>
                <p><strong>Email:</strong> ${email}</p>
                <p><strong>Subject:</strong> ${subject}</p>
                <p><strong>Message:</strong></p>
                <div style="padding: 10px; background-color: #f3f4f6; border-radius: 8px; border: 1px solid #e5e7eb;">
                    ${message.replace(/\n/g, '<br>')}
                </div>
            `,
            text: `New Support/Enquiry Message\n\nName: ${name}\nEmail: ${email}\nSubject: ${subject}\nMessage:\n${message}`
        }).catch(err => console.error("Support mail dispatch failed:", err));

        // Optionally send a auto-response email to the client (background dispatch)
        try {
            sendMailWithPreview({
                from: `"Airgo Concierge" <no-reply@airgo.ng>`,
                to: email,
                subject: `Airgo Enquiry Received: ${subject}`,
                html: `
                    <h3>Hello ${name},</h3>
                    <p>Thank you for reaching out to Airgo. We have received your inquiry regarding <strong>"${subject}"</strong> and our concierge team will get back to you as soon as possible.</p>
                    <p>For urgent requests, please contact our 24/7 hotline at +234 707 834 4409.</p>
                    <br>
                    <p>Best regards,</p>
                    <p><strong>Airgo Team</strong></p>
                `,
                text: `Hello ${name},\n\nThank you for reaching out to Airgo. We have received your inquiry regarding "${subject}" and our concierge team will get back to you as soon as possible.\n\nFor urgent requests, please contact our 24/7 hotline at +234 707 834 4409.\n\nBest regards,\nAirgo Team`
            }).catch(clientErr => {
                console.error("Auto-response email to client failed:", clientErr.message);
            });
        } catch (clientErr) {
            console.error("Auto-response email setup failed:", clientErr.message);
        }

        res.status(200).json({ message: "Support ticket received and email dispatched." });
    } catch (error) {
        console.error("Error processing support ticket:", error);
        res.status(500).json({ message: "Server error processing support ticket." });
    }
});

// 🚀 GET USER PROFILE DETAILS
router.get('/profile/:id', authMiddleware, accountOwnerOrAdminMiddleware, async (req, res) => {
    try {
        const user = await User.findById(req.params.id).select('-password');
        if (!user) return res.status(404).json({ message: "User not found" });
        res.json({ user });
    } catch (err) {
        console.error("Fetch profile error:", err);
        res.status(500).json({ message: "Server error" });
    }
});

// 🟢 UPDATE USER PROFILE DETAILS (Task 10)
router.put('/profile/:id', authMiddleware, accountOwnerOrAdminMiddleware, async (req, res) => {
    try {
        const { name, email, phoneNumber, businessName, businessAddress, cacNumber, bankName, accountNumber, accountName, bankCode, city, profileImage } = req.body;
        const user = await User.findById(req.params.id);
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        // Email format validation
        if (email) {
            const normalizedEmail = email.trim().toLowerCase();
            const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
            if (!emailRegex.test(normalizedEmail)) {
                return res.status(400).json({ message: "Invalid email format." });
            }
            // Only admins may change a sign-in email here; otherwise anyone holding a
            // session could move an account to an address they control without verifying it.
            if (normalizedEmail !== user.email) {
                const requester = await User.findById(req.user?.userId).select('role').lean();
                if (!['admin', 'superadmin'].includes(requester?.role)) {
                    return res.status(400).json({ message: 'To change your sign-in email, please contact support.' });
                }
            }
            // Check if email is being updated and is already in use by another user
            if (normalizedEmail !== user.email) {
                const existingUser = await User.findOne({ email: normalizedEmail });
                if (existingUser) {
                    return res.status(400).json({ message: "Email is already in use by another account." });
                }
                user.email = normalizedEmail;
            }
        }

        // Phone format validation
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

        // Profile photo (base64 data URL from the apps). A bad photo is reported instead of silently ignored.
        if (typeof profileImage === 'string' && profileImage.startsWith('data:image/')) {
            try {
                user.profileImageUrl = await saveProfilePhoto(profileImage, `profile-${user._id}`);
            } catch (photoError) {
                return res.status(400).json({ message: photoError.message });
            }
        }

        await user.save();

        // Return updated user object without password
        const updatedUser = user.toObject();
        delete updatedUser.password;

        res.status(200).json({ message: "Profile updated successfully!", user: updatedUser });
    } catch (error) {
        res.status(500).json({ message: "Server error updating profile", error: error.message });
    }
});

// 🟢 RESOLVE BANK ACCOUNT VIA PAYSTACK
router.post('/resolve-bank-account', async (req, res) => {
    try {
        const { accountNumber, bankCode } = req.body;
        if (!accountNumber || !bankCode) {
            return res.status(400).json({ success: false, message: "Account number and bank code are required." });
        }

        const axios = require('axios');
        const paystackSecret = (process.env.PAYSTACK_SECRET_KEY || '').trim();
        if (!paystackSecret) {
            throw new Error("Paystack Secret Key is not configured on the server. Please add PAYSTACK_SECRET_KEY to your environment variables.");
        }

        const response = await axios.get(`https://api.paystack.co/bank/resolve?account_number=${accountNumber.trim()}&bank_code=${bankCode.trim()}`, {
            headers: {
                Authorization: `Bearer ${paystackSecret}`
            }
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
        console.error("Error resolving bank account via Paystack:", error.response?.data || error.message);
        const errMsg = error.response?.data?.message || error.message || "Invalid account details or bank resolution failed.";
        res.status(400).json({ success: false, message: errMsg });
    }
});

// ==========================================
// 🗑️ USER SELF-SERVICE ACCOUNT DELETION
// ==========================================
// Required by Google Play Store & App Store policies.
// Users who created an account must be able to delete it.
// Accepts: userId + password confirmation for security.
// Action: Soft-deletes the account (isDeleted: true) and scrubs
//         all personal data fields from the record.
router.delete('/account', async (req, res) => {
    try {
        const { userId, password } = req.body;

        if (!userId) {
            return res.status(400).json({ message: 'User ID is required.' });
        }

        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).json({ message: 'Account not found.' });
        }

        // If the account has a password, require confirmation
        if (user.password && password) {
            const isMatch = await bcrypt.compare(password, user.password);
            if (!isMatch) {
                return res.status(401).json({ message: 'Incorrect password. Please try again.' });
            }
        } else if (user.password && !password) {
            return res.status(400).json({ message: 'Password is required to delete your account.' });
        }

        // Soft-delete and scrub personal data
        await User.findByIdAndUpdate(userId, {
            isDeleted: true,
            isActive: false,
            // Anonymise personal data fields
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

        // Send a farewell email (fire and forget — don't block response)
        const originalEmail = user.email;
        sendMailWithPreview({
            from: `"Airgo" <no-reply@airgo.ng>`,
            to: originalEmail,
            subject: 'Your Airgo Account Has Been Deleted',
            html: `
                <h3>Account Deletion Confirmed</h3>
                <p>Hello ${user.name || 'Airgo User'},</p>
                <p>We have successfully deleted your Airgo account as requested. Your personal data has been removed from our systems.</p>
                <p>If you believe this was done in error or you change your mind within <strong>30 days</strong>, please contact us at <a href="mailto:support@airgo.ng">support@airgo.ng</a> and we may be able to recover your account.</p>
                <p>Thank you for being part of the Airgo community.</p>
                <p>— The Airgo Team</p>
            `,
            text: `Account Deletion Confirmed\n\nHello ${user.name || 'Airgo User'},\n\nWe have successfully deleted your Airgo account as requested.\n\nIf you believe this was done in error, please contact support@airgo.ng within 30 days.\n\nThank you for being part of the Airgo community.\n\n— The Airgo Team`
        }).catch(err => console.error('Account deletion farewell email failed:', err.message));

        res.status(200).json({ message: 'Your account has been successfully deleted.' });
    } catch (error) {
        console.error('Account deletion error:', error);
        res.status(500).json({ message: 'Server error processing account deletion.', error: error.message });
    }
});

// Other admin routes (the disbursement PIN code) send email through the same mailer.
router.sendMailWithPreview = sendMailWithPreview;

module.exports = router;
