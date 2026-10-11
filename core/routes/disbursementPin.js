const express = require('express');
const { authMiddleware, superadminMiddleware } = require('../../middleware/auth');
const { issuePinEmailCode, pinStatus, sendPinError, setDisbursementPin } = require('../../utils/disbursementPin');

// Each admin's own disbursement PIN: check whether it is set, and set or change it.
const router = express.Router();
router.use(authMiddleware, superadminMiddleware);

const adminId = req => req.identity?._id || req.user?._id;

router.get('/', async (req, res) => {
    try {
        res.json(await pinStatus(adminId(req)));
    } catch (error) {
        if (sendPinError(res, error)) return;
        res.status(500).json({ message: 'Could not load the PIN status.' });
    }
});

router.put('/', async (req, res) => {
    try {
        const { password, emailCode, newPin, confirmPin } = req.body || {};
        if (confirmPin !== undefined && String(confirmPin) !== String(newPin)) {
            return res.status(400).json({ code: 'PIN_MISMATCH', message: 'The two PINs do not match.' });
        }
        const status = await setDisbursementPin(adminId(req), { password, emailCode, newPin });
        res.json({ message: 'Disbursement PIN saved.', ...status });
    } catch (error) {
        if (sendPinError(res, error)) return;
        console.error('Set disbursement PIN error:', error);
        res.status(500).json({ message: 'Could not save the PIN.' });
    }
});

// Emails a one-time code that can be used instead of the password (admins who sign in with Google).
router.post('/code', async (req, res) => {
    try {
        const { code, email, name, minutes } = await issuePinEmailCode(adminId(req));
        const { sendMailWithPreview } = require('./auth');
        await sendMailWithPreview({
            from: `"Airgo Security" <${process.env.EMAIL_USER || 'no-reply@airgo.ng'}>`,
            to: email,
            subject: 'Your Airgo disbursement PIN code',
            text: `Hi ${name || 'there'},\n\nYour code to set your Airgo disbursement PIN is ${code}. It expires in ${minutes} minutes.\n\nIf you did not ask for this, someone may be using your admin account: change your password now.`,
            html: `<p>Hi ${name || 'there'},</p><p>Your code to set your Airgo disbursement PIN is:</p><p style="font-size:28px;font-weight:700;letter-spacing:5px">${code}</p><p>It expires in ${minutes} minutes.</p><p>If you did not ask for this, someone may be using your admin account: change your password now.</p>`
        }, true);
        const [user, domain] = String(email).split('@');
        res.json({ message: `We sent a 6-digit code to ${user.slice(0, 2)}•••@${domain}.` });
    } catch (error) {
        if (sendPinError(res, error)) return;
        console.error('Disbursement PIN code error:', error);
        res.status(500).json({ message: 'Could not send the code. Try again in a minute.' });
    }
});

module.exports = router;
