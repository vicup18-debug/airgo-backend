const nodemailer = require('nodemailer');

// Shared email sender (same Gmail account as the booking emails). Never throws: an email that can't be
// sent is logged and the booking carries on.
let transporter = null;
function getTransporter() {
    if (transporter) return transporter;
    const user = process.env.EMAIL_USER;
    const pass = process.env.EMAIL_PASS;
    if (!user || !pass) return null;
    transporter = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 587, secure: false, auth: { user, pass } });
    return transporter;
}

async function sendMail({ to, subject, html, text }) {
    try {
        const mailer = getTransporter();
        if (!mailer || !to) return false;
        await mailer.sendMail({ from: `"Airgo.ng" <${process.env.EMAIL_USER}>`, to, subject, html, text });
        return true;
    } catch (error) {
        console.error(`Email "${subject}" to ${to} failed:`, error.message);
        return false;
    }
}

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

module.exports = { sendMail, escapeHtml };
