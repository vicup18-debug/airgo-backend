const express = require('express');
const axios = require('axios');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../../../utils/jwtSecret');
const router = express.Router();
const recentSends = new Map();

function normalizePhone(value) {
    const digits = String(value || '').replace(/\D/g, '');
    const national = digits.startsWith('234') ? digits.slice(3) : digits.startsWith('0') ? digits.slice(1) : digits;
    if (!/^\d{10}$/.test(national)) throw new Error('Enter a valid Nigerian phone number.');
    return `+234${national}`;
}

function twilioConfig() {
    const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_VERIFY_SERVICE_SID } = process.env;
    if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !TWILIO_VERIFY_SERVICE_SID) return null;
    return { url: `https://verify.twilio.com/v2/Services/${TWILIO_VERIFY_SERVICE_SID}`,
        auth: { username: TWILIO_ACCOUNT_SID, password: TWILIO_AUTH_TOKEN } };
}

router.post('/send-code', async (req, res) => {
    let phone;
    try {
        phone = normalizePhone(req.body.phone);
        const config = twilioConfig();
        if (!config) return res.status(503).json({ message: 'SMS verification is not configured.' });
        const now = Date.now();
        if (now - (recentSends.get(phone) || 0) < 60000) {
            return res.status(429).json({ message: 'Wait one minute before requesting another code.' });
        }
        recentSends.set(phone, now);
        const body = new URLSearchParams({ To: phone, Channel: 'sms' });
        const response = await axios.post(`${config.url}/Verifications`, body.toString(),
            { auth: config.auth, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000 });
        res.json({ phone, status: response.data.status });
    } catch (error) {
        if (phone) recentSends.delete(phone);
        res.status(error.response?.status || 400).json({ message: error.response?.data?.message || error.message });
    }
});

router.post('/verify-code', async (req, res) => {
    try {
        const phone = normalizePhone(req.body.phone);
        const code = String(req.body.code || '').trim();
        if (!/^\d{4,10}$/.test(code)) return res.status(400).json({ message: 'Enter the verification code.' });
        const config = twilioConfig();
        if (!config) return res.status(503).json({ message: 'SMS verification is not configured.' });
        const body = new URLSearchParams({ To: phone, Code: code });
        const response = await axios.post(`${config.url}/VerificationCheck`, body.toString(),
            { auth: config.auth, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000 });
        if (response.data.status !== 'approved') return res.status(400).json({ message: 'Incorrect or expired code.' });
        const verificationToken = jwt.sign({ phone, purpose: 'phone-verification' },
            getJwtSecret(), { expiresIn: '15m' });
        res.json({ phone, verified: true, verificationToken });
    } catch (error) {
        res.status(error.response?.status || 400).json({ message: error.response?.data?.message || error.message });
    }
});

module.exports = router;
module.exports.normalizePhone = normalizePhone;
