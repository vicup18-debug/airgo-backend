const express = require('express');
const router = express.Router();
const Newsletter = require('../../models/newsletter');
const User = require('../../models/user');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const axios = require('axios');
const { getJwtSecret } = require('../../utils/jwtSecret');

// 🔒 Helper to authenticate Admin / Superadmin
async function getAuthAdmin(req) {
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return null;
        }
        const token = authHeader.split(' ')[1];
        const JWT_SECRET = getJwtSecret();
        const decoded = jwt.verify(token, JWT_SECRET);
        if (!decoded || !decoded.userId) {
            return null;
        }
        const user = await User.findById(decoded.userId);
        if (user && ['admin', 'superadmin'].includes(user.role)) {
            return user;
        }
        return null;
    } catch (err) {
        return null;
    }
}

// ✉️ Central Email Dispatcher (Resend API with Nodemailer fallback)
const sendEmail = async ({ to, subject, html, text }) => {
    const fromAddress = process.env.RESEND_FROM_EMAIL || '"Airgo Concierge" <no-reply@airgo.ng>';
    
    if (process.env.RESEND_API_KEY) {
        try {
            await axios.post('https://api.resend.com/emails', {
                from: fromAddress,
                to,
                subject,
                html,
                text: text || ''
            }, {
                headers: {
                    'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
                    'Content-Type': 'application/json'
                }
            });
            return true;
        } catch (resendError) {
            console.error("Resend Newsletter Email Error:", resendError.response?.data || resendError.message);
        }
    }

    // SMTP Fallback
    try {
        const transporter = nodemailer.createTransport({
            host: 'smtp.gmail.com',
            port: 587,
            secure: false,
            auth: {
                user: process.env.EMAIL_USER || 'vicup18@gmail.com',
                pass: process.env.EMAIL_PASS || 'your-app-password-here'
            }
        });

        await transporter.sendMail({
            from: fromAddress,
            to,
            subject,
            html,
            text: text || ''
        });
        return true;
    } catch (smtpError) {
        console.error("SMTP Newsletter Email Error:", smtpError.message);
        return false;
    }
};

// 🎨 VIP Welcome Email Template
const buildWelcomeEmailHtml = (unsubscribeUrl) => {
    return `
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Welcome to Airgo VIP</title>
        <style>
            body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f4f6f9; margin: 0; padding: 0; }
            .container { max-width: 600px; margin: 20px auto; background: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.08); }
            .header { background: #000080; padding: 36px 24px; text-align: center; border-bottom: 4px solid #FFB81C; }
            .brand { font-size: 28px; font-weight: 900; color: #ffffff; letter-spacing: -0.5px; text-decoration: none; }
            .brand-gold { color: #FFB81C; }
            .content { padding: 36px 28px; color: #1e293b; line-height: 1.6; }
            .headline { font-size: 22px; font-weight: 800; color: #000080; margin-bottom: 16px; }
            .promo-box { background: linear-gradient(135deg, #000080, #000060); color: #ffffff; padding: 24px; border-radius: 12px; text-align: center; margin: 24px 0; border: 1px solid rgba(255,184,28,0.3); }
            .promo-code { display: inline-block; font-size: 24px; font-weight: 900; letter-spacing: 2px; color: #FFB81C; background: rgba(255,255,255,0.1); padding: 8px 20px; border-radius: 8px; margin: 12px 0 6px 0; border: 1px dashed #FFB81C; }
            .btn { display: inline-block; background: #FFB81C; color: #000080; font-weight: 800; font-size: 15px; padding: 14px 32px; border-radius: 30px; text-decoration: none; margin: 20px 0; box-shadow: 0 4px 12px rgba(255,184,28,0.4); text-transform: uppercase; letter-spacing: 0.5px; }
            .footer { background: #0f172a; padding: 24px; text-align: center; color: #94a3b8; font-size: 12px; }
            .footer a { color: #FFB81C; text-decoration: none; }
        </style>
    </head>
    <body>
        <div class="container">
            <div class="header">
                <a href="https://airgo.ng" class="brand">Airgo<span class="brand-gold">.ng</span></a>
                <div style="color: #93c5fd; font-size: 13px; margin-top: 6px; font-weight: 600; text-transform: uppercase; letter-spacing: 1px;">Luxury Escrow Marketplace</div>
            </div>
            <div class="content">
                <div class="headline">✨ Welcome to the VIP Circle</div>
                <p>Thank you for subscribing to <strong>Airgo VIP Updates</strong>. You are now first in line to receive private rates, flash deals on luxury hotel suites, executive chauffeur fleet dispatches, and priority escrow booking benefits across Nigeria.</p>
                
                <div class="promo-box">
                    <div style="font-size: 13px; text-transform: uppercase; letter-spacing: 1px; color: #93c5fd; font-weight: 700;">Exclusive Welcome Perk</div>
                    <div class="promo-code">AIRGOVIP</div>
                    <div style="font-size: 13px; color: #e2e8f0; margin-top: 4px;">Use this code on your next verified luxury stay or chauffeur rental.</div>
                </div>

                <p>Whether you're booking an executive penthouse in Lagos, a diplomat suite in Abuja, or reserving a Mercedes-Benz Maybach with airport tarmac escort, our <strong>100% Escrow Protection</strong> guarantees your funds are held safely until your service is fulfilled flawlessly.</p>

                <div style="text-align: center;">
                    <a href="https://airgo.ng" class="btn">Explore VIP Marketplace</a>
                </div>
            </div>
            <div class="footer">
                <p>&copy; ${new Date().getFullYear()} Airgo Travel & Tour Ltd (Airgo.ng). All rights reserved.</p>
                <p>You received this email because you subscribed on Airgo.ng. <a href="${unsubscribeUrl}">Unsubscribe</a></p>
            </div>
        </div>
    </body>
    </html>
    `;
};

// 🎨 Broadcast Campaign Email Template
const buildBroadcastEmailHtml = ({ headline, bodyText, ctaText, ctaLink, promoCode, unsubscribeUrl }) => {
    const formattedBody = (bodyText || '').replace(/\n/g, '<br/>');
    return `
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <style>
            body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f4f6f9; margin: 0; padding: 0; }
            .container { max-width: 600px; margin: 20px auto; background: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.08); }
            .header { background: #000080; padding: 36px 24px; text-align: center; border-bottom: 4px solid #FFB81C; }
            .brand { font-size: 28px; font-weight: 900; color: #ffffff; letter-spacing: -0.5px; text-decoration: none; }
            .brand-gold { color: #FFB81C; }
            .content { padding: 36px 28px; color: #1e293b; line-height: 1.7; }
            .headline { font-size: 24px; font-weight: 800; color: #000080; margin-bottom: 20px; line-height: 1.3; }
            .promo-box { background: linear-gradient(135deg, #000080, #000060); color: #ffffff; padding: 20px; border-radius: 12px; text-align: center; margin: 24px 0; border: 1px solid rgba(255,184,28,0.3); }
            .promo-code { display: inline-block; font-size: 22px; font-weight: 900; letter-spacing: 2px; color: #FFB81C; background: rgba(255,255,255,0.1); padding: 6px 18px; border-radius: 8px; margin: 8px 0 4px 0; border: 1px dashed #FFB81C; }
            .btn { display: inline-block; background: #FFB81C; color: #000080; font-weight: 800; font-size: 15px; padding: 14px 32px; border-radius: 30px; text-decoration: none; margin: 24px 0; box-shadow: 0 4px 12px rgba(255,184,28,0.4); text-transform: uppercase; letter-spacing: 0.5px; }
            .footer { background: #0f172a; padding: 24px; text-align: center; color: #94a3b8; font-size: 12px; }
            .footer a { color: #FFB81C; text-decoration: none; }
        </style>
    </head>
    <body>
        <div class="container">
            <div class="header">
                <a href="https://airgo.ng" class="brand">Airgo<span class="brand-gold">.ng</span></a>
                <div style="color: #93c5fd; font-size: 13px; margin-top: 6px; font-weight: 600; text-transform: uppercase; letter-spacing: 1px;">VIP Newsletter & Exclusive Dispatches</div>
            </div>
            <div class="content">
                ${headline ? `<div class="headline">${headline}</div>` : ''}
                
                <div style="font-size: 15px; color: #334155;">
                    ${formattedBody}
                </div>

                ${promoCode ? `
                <div class="promo-box">
                    <div style="font-size: 12px; text-transform: uppercase; letter-spacing: 1px; color: #93c5fd; font-weight: 700;">Special Promotion Code</div>
                    <div class="promo-code">${promoCode}</div>
                    <div style="font-size: 12px; color: #e2e8f0; margin-top: 4px;">Apply at checkout for instant escrow discount.</div>
                </div>
                ` : ''}

                ${ctaText && ctaLink ? `
                <div style="text-align: center;">
                    <a href="${ctaLink}" class="btn">${ctaText}</a>
                </div>
                ` : ''}
            </div>
            <div class="footer">
                <p>&copy; ${new Date().getFullYear()} Airgo Travel & Tour Ltd (Airgo.ng). All rights reserved.</p>
                <p>Nigeria's Premier Escrow Protected Luxury Marketplace.</p>
                <p><a href="${unsubscribeUrl}">Unsubscribe from VIP Updates</a></p>
            </div>
        </div>
    </body>
    </html>
    `;
};

// 🟢 1. POST /api/newsletter/subscribe - Public Subscription
router.post('/subscribe', async (req, res) => {
    try {
        const { email, source } = req.body;
        if (!email || typeof email !== 'string' || !email.includes('@')) {
            return res.status(400).json({ message: "Please provide a valid email address." });
        }

        const normalizedEmail = email.toLowerCase().trim();

        let subscriber = await Newsletter.findOne({ email: normalizedEmail });
        let isNewSubscriber = false;

        if (subscriber) {
            if (subscriber.isActive) {
                return res.status(200).json({ 
                    message: "You are already subscribed to Airgo VIP updates!",
                    subscriber 
                });
            } else {
                subscriber.isActive = true;
                subscriber.source = source || subscriber.source || 'web_footer';
                subscriber.subscribedAt = new Date();
                await subscriber.save();
            }
        } else {
            isNewSubscriber = true;
            subscriber = new Newsletter({
                email: normalizedEmail,
                source: source || 'web_footer',
                isActive: true
            });
            await subscriber.save();
        }

        // Send VIP Welcome Email asynchronously
        const backendBaseUrl = process.env.BACKEND_URL || 'https://airgo-backend.onrender.com';
        const unsubscribeUrl = `${backendBaseUrl}/api/newsletter/unsubscribe/${subscriber.unsubscribeToken}`;
        
        setImmediate(async () => {
            try {
                await sendEmail({
                    to: normalizedEmail,
                    subject: '✨ Welcome to Airgo VIP Concierge — Your Exclusive Perks',
                    html: buildWelcomeEmailHtml(unsubscribeUrl),
                    text: `Welcome to Airgo VIP! Use promo code AIRGOVIP on your next luxury escrow booking. Visit https://airgo.ng`
                });
                console.log(`✉️ VIP Welcome email sent to ${normalizedEmail}`);
            } catch (mailErr) {
                console.error(`Failed to send welcome email to ${normalizedEmail}:`, mailErr.message);
            }
        });

        res.status(201).json({ 
            message: "🎉 Thank you for subscribing to Airgo VIP Updates! Check your inbox for your welcome perks.",
            subscriber 
        });
    } catch (error) {
        console.error("Newsletter subscription error:", error);
        res.status(500).json({ message: "Subscription service error. Please try again." });
    }
});

// 🟢 2. GET /api/newsletter/subscribers - Admin List Subscribers
router.get('/subscribers', async (req, res) => {
    try {
        const admin = await getAuthAdmin(req);
        if (!admin) {
            return res.status(403).json({ message: "Forbidden. Admin access required." });
        }

        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 50;
        const search = req.query.search ? String(req.query.search).trim().toLowerCase() : '';
        const filter = req.query.filter || 'all'; // 'all', 'active', 'unsubscribed'

        const query = {};
        if (search) {
            query.email = { $regex: search, $options: 'i' };
        }
        if (filter === 'active') {
            query.isActive = true;
        } else if (filter === 'unsubscribed') {
            query.isActive = false;
        }

        const totalCount = await Newsletter.countDocuments(query);
        const activeCount = await Newsletter.countDocuments({ isActive: true });
        const inactiveCount = await Newsletter.countDocuments({ isActive: false });

        const subscribers = await Newsletter.find(query)
            .sort({ subscribedAt: -1 })
            .skip((page - 1) * limit)
            .limit(limit);

        res.status(200).json({
            subscribers,
            totalCount,
            activeCount,
            inactiveCount,
            totalPages: Math.ceil(totalCount / limit),
            currentPage: page
        });
    } catch (error) {
        console.error("Error fetching subscribers:", error);
        res.status(500).json({ message: "Error retrieving subscribers" });
    }
});

// 🟢 3. DELETE /api/newsletter/subscribers/:id - Admin Delete Subscriber
router.delete('/subscribers/:id', async (req, res) => {
    try {
        const admin = await getAuthAdmin(req);
        if (!admin) {
            return res.status(403).json({ message: "Forbidden. Admin access required." });
        }

        const deleted = await Newsletter.findByIdAndDelete(req.params.id);
        if (!deleted) {
            return res.status(404).json({ message: "Subscriber not found." });
        }

        res.status(200).json({ message: "Subscriber deleted successfully." });
    } catch (error) {
        console.error("Error deleting subscriber:", error);
        res.status(500).json({ message: "Error deleting subscriber" });
    }
});

// 🟢 4. PATCH /api/newsletter/subscribers/:id/toggle - Admin Toggle Active Status
router.patch('/subscribers/:id/toggle', async (req, res) => {
    try {
        const admin = await getAuthAdmin(req);
        if (!admin) {
            return res.status(403).json({ message: "Forbidden. Admin access required." });
        }

        const subscriber = await Newsletter.findById(req.params.id);
        if (!subscriber) {
            return res.status(404).json({ message: "Subscriber not found." });
        }

        subscriber.isActive = !subscriber.isActive;
        await subscriber.save();

        res.status(200).json({ 
            message: `Subscriber ${subscriber.isActive ? 'activated' : 'unsubscribed'} successfully.`, 
            subscriber 
        });
    } catch (error) {
        console.error("Error toggling subscriber:", error);
        res.status(500).json({ message: "Error updating subscriber status" });
    }
});

// 🟢 5. GET /api/newsletter/export - Admin Export CSV
router.get('/export', async (req, res) => {
    try {
        const admin = await getAuthAdmin(req);
        if (!admin) {
            return res.status(403).json({ message: "Forbidden. Admin access required." });
        }

        const subscribers = await Newsletter.find({}).sort({ subscribedAt: -1 });

        let csv = 'Email,Status,Source,Subscribed Date,Last Email Sent\n';
        subscribers.forEach(s => {
            const dateStr = s.subscribedAt ? new Date(s.subscribedAt).toISOString() : '';
            const lastSentStr = s.lastEmailSentAt ? new Date(s.lastEmailSentAt).toISOString() : '';
            const status = s.isActive ? 'Active' : 'Unsubscribed';
            csv += `"${s.email}","${status}","${s.source || 'web'}","${dateStr}","${lastSentStr}"\n`;
        });

        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', 'attachment; filename="airgo_newsletter_subscribers.csv"');
        return res.status(200).send(csv);
    } catch (error) {
        console.error("Error exporting subscribers:", error);
        res.status(500).json({ message: "Error exporting CSV" });
    }
});

// 👥 Helper to resolve recipients based on target audience
async function getAudienceRecipients(targetAudience = 'everyone') {
    const emailMap = new Map(); // normalized email -> recipient details

    // 1. DRIVERS
    if (targetAudience === 'driver' || targetAudience === 'everyone') {
        try {
            const drivers = await User.find({ role: 'driver', isActive: { $ne: false } }).select('name email');
            drivers.forEach(d => {
                if (d.email && d.email.includes('@')) {
                    const norm = d.email.toLowerCase().trim();
                    if (!emailMap.has(norm)) {
                        emailMap.set(norm, { 
                            email: norm, 
                            name: d.name || 'Driver Partner', 
                            segment: 'Driver', 
                            type: 'user', 
                            id: d._id 
                        });
                    }
                }
            });
        } catch (e) {
            console.error("Error querying drivers for broadcast:", e.message);
        }
    }

    // 2. HOTEL & APARTMENT OWNERS / PARTNERS
    if (targetAudience === 'hotel' || targetAudience === 'everyone') {
        try {
            const hotelPartners = await User.find({
                role: 'partner',
                $or: [
                    { partnerType: { $in: ['hotel', 'apartment'] } },
                    { partnerType: { $exists: false } },
                    { partnerType: 'none' },
                    { partnerType: '' }
                ],
                isActive: { $ne: false }
            }).select('name businessName email');
            
            hotelPartners.forEach(p => {
                if (p.email && p.email.includes('@')) {
                    const norm = p.email.toLowerCase().trim();
                    if (!emailMap.has(norm)) {
                        emailMap.set(norm, { 
                            email: norm, 
                            name: p.businessName || p.name || 'Hotel Partner', 
                            segment: 'Hotel Owner', 
                            type: 'user', 
                            id: p._id 
                        });
                    }
                }
            });
        } catch (e) {
            console.error("Error querying hotel partners for broadcast:", e.message);
        }
    }

    // 3. CLIENTS / PASSENGERS
    if (targetAudience === 'client' || targetAudience === 'everyone') {
        try {
            const clients = await User.find({ role: 'client', isActive: { $ne: false } }).select('name email');
            clients.forEach(c => {
                if (c.email && c.email.includes('@')) {
                    const norm = c.email.toLowerCase().trim();
                    if (!emailMap.has(norm)) {
                        emailMap.set(norm, { 
                            email: norm, 
                            name: c.name || 'Valued Client', 
                            segment: 'Client', 
                            type: 'user', 
                            id: c._id 
                        });
                    }
                }
            });
        } catch (e) {
            console.error("Error querying clients for broadcast:", e.message);
        }
    }

    // 4. NEWSLETTER VIP SUBSCRIBERS
    if (targetAudience === 'newsletter' || targetAudience === 'everyone') {
        try {
            const subs = await Newsletter.find({ isActive: true });
            subs.forEach(s => {
                if (s.email && s.email.includes('@')) {
                    const norm = s.email.toLowerCase().trim();
                    if (!emailMap.has(norm)) {
                        emailMap.set(norm, { 
                            email: norm, 
                            name: 'VIP Member', 
                            segment: 'Newsletter VIP', 
                            type: 'newsletter', 
                            token: s.unsubscribeToken, 
                            id: s._id 
                        });
                    } else if (s.unsubscribeToken) {
                        // Attach unsubscribe token if existing in map
                        const existing = emailMap.get(norm);
                        existing.token = s.unsubscribeToken;
                    }
                }
            });
        } catch (e) {
            console.error("Error querying newsletter subscribers for broadcast:", e.message);
        }
    }

    return Array.from(emailMap.values());
}

// 🟢 6. GET /api/newsletter/audience-counts - Admin Fetch Live Segment Counts
router.get('/audience-counts', async (req, res) => {
    try {
        const admin = await getAuthAdmin(req);
        if (!admin) {
            return res.status(403).json({ message: "Forbidden. Admin access required." });
        }

        const [driverCount, hotelCount, clientCount, newsletterCount] = await Promise.all([
            User.countDocuments({ role: 'driver', isActive: { $ne: false } }),
            User.countDocuments({ 
                role: 'partner', 
                $or: [
                    { partnerType: { $in: ['hotel', 'apartment'] } },
                    { partnerType: { $exists: false } },
                    { partnerType: 'none' },
                    { partnerType: '' }
                ], 
                isActive: { $ne: false } 
            }),
            User.countDocuments({ role: 'client', isActive: { $ne: false } }),
            Newsletter.countDocuments({ isActive: true })
        ]);

        const everyoneRecipients = await getAudienceRecipients('everyone');

        res.status(200).json({
            everyone: everyoneRecipients.length,
            driver: driverCount,
            hotel: hotelCount,
            client: clientCount,
            newsletter: newsletterCount
        });
    } catch (error) {
        console.error("Error fetching audience counts:", error);
        res.status(500).json({ message: "Error calculating audience counts" });
    }
});

// 🟢 7. POST /api/newsletter/broadcast - Admin Send Broadcast Campaign by Audience
router.post('/broadcast', async (req, res) => {
    try {
        const admin = await getAuthAdmin(req);
        if (!admin) {
            return res.status(403).json({ message: "Forbidden. Admin access required." });
        }

        const { subject, headline, bodyText, ctaText, ctaLink, promoCode, targetAudience = 'everyone', testEmail } = req.body;

        if (!subject || !bodyText) {
            return res.status(400).json({ message: "Subject and body text are required." });
        }

        const backendBaseUrl = process.env.BACKEND_URL || 'https://airgo-backend.onrender.com';

        // Case A: Send a test email to admin
        if (testEmail) {
            const testUnsubscribeUrl = `${backendBaseUrl}/api/newsletter/unsubscribe/test-preview-token`;
            const testHtml = buildBroadcastEmailHtml({
                headline: headline || subject,
                bodyText,
                ctaText,
                ctaLink,
                promoCode,
                unsubscribeUrl: testUnsubscribeUrl
            });

            const sent = await sendEmail({
                to: testEmail.trim(),
                subject: `[TEST PREVIEW] ${subject}`,
                html: testHtml,
                text: `${headline || subject}\n\n${bodyText}`
            });

            if (sent) {
                return res.status(200).json({ message: `Test preview email successfully sent to ${testEmail}` });
            } else {
                return res.status(500).json({ message: "Failed to dispatch test email." });
            }
        }

        // Case B: Segmented broadcast
        const recipients = await getAudienceRecipients(targetAudience);
        if (recipients.length === 0) {
            return res.status(400).json({ message: `No active recipients found for audience segment: '${targetAudience}'.` });
        }

        let sentCount = 0;
        let failedCount = 0;

        // Process in background batches to prevent blocking the HTTP worker
        setImmediate(async () => {
            console.log(`📢 Starting Targeted Broadcast (${targetAudience}) '${subject}' to ${recipients.length} recipients...`);
            
            for (const recipient of recipients) {
                try {
                    const token = recipient.token || 'user-pref';
                    const unsubscribeUrl = `${backendBaseUrl}/api/newsletter/unsubscribe/${token}`;
                    const html = buildBroadcastEmailHtml({
                        headline: headline || subject,
                        bodyText,
                        ctaText,
                        ctaLink,
                        promoCode,
                        unsubscribeUrl
                    });

                    const ok = await sendEmail({
                        to: recipient.email,
                        subject: subject,
                        html,
                        text: `${headline || subject}\n\n${bodyText}`
                    });

                    if (ok) {
                        sentCount++;
                        if (recipient.type === 'newsletter') {
                            await Newsletter.findByIdAndUpdate(recipient.id, { lastEmailSentAt: new Date() });
                        }
                    } else {
                        failedCount++;
                    }

                    // Rate-limit buffer (50ms between dispatches)
                    await new Promise(resolve => setTimeout(resolve, 50));
                } catch (subErr) {
                    failedCount++;
                    console.error(`Broadcast error for ${recipient.email}:`, subErr.message);
                }
            }

            console.log(`✅ Broadcast complete for ${targetAudience}: ${sentCount} sent, ${failedCount} failed out of ${recipients.length}.`);
        });

        const audienceLabels = {
            everyone: 'Everyone across platform',
            driver: 'Registered Drivers',
            hotel: 'Hotel & Apartment Owners',
            client: 'Clients & Passengers',
            newsletter: 'Newsletter VIP Subscribers'
        };

        res.status(200).json({
            message: `Broadcast initiated for ${recipients.length} recipients in '${audienceLabels[targetAudience] || targetAudience}'. Emails are being delivered in background.`,
            totalTargeted: recipients.length,
            targetAudience
        });
    } catch (error) {
        console.error("Broadcast campaign error:", error);
        res.status(500).json({ message: "Error launching broadcast campaign" });
    }
});

// 🟢 7. GET /api/newsletter/unsubscribe/:token - 1-Click Unsubscribe Page
router.get('/unsubscribe/:token', async (req, res) => {
    try {
        const { token } = req.params;
        if (!token) {
            return res.status(400).send("Invalid unsubscribe request.");
        }

        const subscriber = await Newsletter.findOne({ unsubscribeToken: token });
        if (subscriber) {
            subscriber.isActive = false;
            await subscriber.save();
        }

        // Return styled confirmation page
        res.send(`
            <!DOCTYPE html>
            <html>
            <head>
                <meta charset="utf-8">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <title>Unsubscribed — Airgo.ng</title>
                <style>
                    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #000080; color: #ffffff; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 20px; }
                    .card { background: #ffffff; color: #1e293b; max-width: 460px; width: 100%; border-radius: 20px; padding: 36px 28px; text-align: center; box-shadow: 0 20px 40px rgba(0,0,0,0.3); border-top: 6px solid #FFB81C; }
                    .icon { width: 64px; height: 64px; background: #fee2e2; color: #dc2626; border-radius: 50%; display: flex; align-items: center; justify-content: center; margin: 0 auto 20px auto; font-size: 28px; }
                    h2 { margin: 0 0 12px 0; color: #000080; font-size: 22px; font-weight: 800; }
                    p { color: #64748b; line-height: 1.5; font-size: 14px; margin-bottom: 24px; }
                    .btn { display: inline-block; background: #000080; color: #ffffff; text-decoration: none; padding: 12px 28px; border-radius: 30px; font-weight: 700; font-size: 14px; }
                </style>
            </head>
            <body>
                <div class="card">
                    <div class="icon">✓</div>
                    <h2>You Have Been Unsubscribed</h2>
                    <p>Your email <strong>${subscriber ? subscriber.email : 'address'}</strong> has been removed from Airgo VIP marketing dispatches. You will no longer receive promotional emails from us.</p>
                    <a href="https://airgo.ng" class="btn">Return to Airgo.ng</a>
                </div>
            </body>
            </html>
        `);
    } catch (error) {
        console.error("Unsubscribe error:", error);
        res.status(500).send("Error processing unsubscribe request.");
    }
});

module.exports = router;

