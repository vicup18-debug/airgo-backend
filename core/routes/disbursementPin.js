const express = require('express');
const { authMiddleware, superadminMiddleware } = require('../../middleware/auth');
const { pinStatus, sendPinError, setDisbursementPin } = require('../../utils/disbursementPin');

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
        const { password, newPin, confirmPin } = req.body || {};
        if (confirmPin !== undefined && String(confirmPin) !== String(newPin)) {
            return res.status(400).json({ code: 'PIN_MISMATCH', message: 'The two PINs do not match.' });
        }
        const status = await setDisbursementPin(adminId(req), { password, newPin });
        res.json({ message: 'Disbursement PIN saved.', ...status });
    } catch (error) {
        if (sendPinError(res, error)) return;
        console.error('Set disbursement PIN error:', error);
        res.status(500).json({ message: 'Could not save the PIN.' });
    }
});

module.exports = router;
