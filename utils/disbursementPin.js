const bcrypt = require('bcryptjs');
const User = require('../models/user');
const AuditLog = require('../models/auditLog');

// Moving money out of Airgo (approving or sending a partner payout, settling affiliate commission,
// crediting or debiting a driver wallet) needs the admin's own 6-digit disbursement PIN as well as
// their login, so a stolen session or an unattended laptop cannot pay anyone.
const PIN_PATTERN = /^\d{6}$/;
const MAX_ATTEMPTS = 5;
const LOCK_MINUTES = 30;
// Booking statuses an admin can only set with the PIN.
const PIN_PROTECTED_STATUSES = ['Approved for Disbursement', 'Paid Out', 'Completed & Disbursed'];

class PinError extends Error {
    constructor(status, code, message, extra = {}) {
        super(message);
        this.status = status;
        this.code = code;
        this.extra = extra;
    }
}

function isWeakPin(pin) {
    return /^(\d)\1{5}$/.test(pin) || '01234567890'.includes(pin) || '09876543210'.includes(pin);
}

function lockMessage(lockedUntil) {
    const time = new Date(lockedUntil).toLocaleTimeString('en-NG', { hour: 'numeric', minute: '2-digit', timeZone: 'Africa/Lagos' });
    return `Too many wrong PINs. Disbursements are locked for this account until ${time}.`;
}

async function logPinEvent(user, action, details = {}) {
    try {
        await AuditLog.create({
            actorId: String(user._id),
            actorEmail: user.email,
            actorName: user.name,
            actorRole: user.role,
            action,
            details
        });
    } catch (error) {
        console.error('Could not write disbursement audit log:', error.message);
    }
}

async function pinStatus(userId) {
    const user = await User.findById(userId).select('+disbursementPinHash disbursementPinSetAt disbursementPinLockedUntil').lean();
    if (!user) throw new PinError(404, 'USER_NOT_FOUND', 'Account not found.');
    const locked = user.disbursementPinLockedUntil && new Date(user.disbursementPinLockedUntil) > new Date();
    return {
        hasPin: Boolean(user.disbursementPinHash),
        setAt: user.disbursementPinSetAt || null,
        lockedUntil: locked ? user.disbursementPinLockedUntil : null
    };
}

/** Sets or changes the PIN. Always needs the account password, so a hijacked session alone cannot. */
async function setDisbursementPin(userId, { password, newPin }) {
    const pin = String(newPin ?? '');
    if (!PIN_PATTERN.test(pin)) throw new PinError(400, 'PIN_FORMAT', 'The PIN must be exactly 6 digits.');
    if (isWeakPin(pin)) throw new PinError(400, 'PIN_WEAK', 'Choose a PIN that is not repeated or sequential digits.');
    if (!password) throw new PinError(400, 'PASSWORD_REQUIRED', 'Enter your account password to set the PIN.');

    const user = await User.findById(userId).select('password +disbursementPinHash name email role');
    if (!user) throw new PinError(404, 'USER_NOT_FOUND', 'Account not found.');
    const passwordOk = user.password ? await bcrypt.compare(String(password), user.password) : false;
    if (!passwordOk) {
        await logPinEvent(user, 'DISBURSEMENT_PIN_FAILED', { reason: 'wrong password while setting PIN' });
        throw new PinError(403, 'PASSWORD_INVALID', 'That password is not correct.');
    }

    const changed = Boolean(user.disbursementPinHash);
    await User.updateOne({ _id: user._id }, {
        $set: {
            disbursementPinHash: await bcrypt.hash(pin, 10),
            disbursementPinSetAt: new Date(),
            disbursementPinFailures: 0
        },
        $unset: { disbursementPinLockedUntil: 1 }
    });
    await logPinEvent(user, 'DISBURSEMENT_PIN_SET', { changed });
    return pinStatus(user._id);
}

/** Throws a PinError unless `pin` is this admin's correct PIN. Locks after repeated wrong tries. */
async function verifyDisbursementPin(userId, pin, context = {}) {
    const user = await User.findById(userId)
        .select('+disbursementPinHash +disbursementPinFailures disbursementPinLockedUntil name email role');
    if (!user) throw new PinError(404, 'USER_NOT_FOUND', 'Account not found.');
    if (!user.disbursementPinHash) {
        throw new PinError(403, 'PIN_NOT_SET', 'Set your disbursement PIN before moving any money.');
    }
    if (user.disbursementPinLockedUntil && user.disbursementPinLockedUntil > new Date()) {
        throw new PinError(423, 'PIN_LOCKED', lockMessage(user.disbursementPinLockedUntil), { lockedUntil: user.disbursementPinLockedUntil });
    }
    const entered = String(pin ?? '');
    if (!PIN_PATTERN.test(entered)) {
        throw new PinError(403, 'PIN_REQUIRED', 'Enter your 6-digit disbursement PIN.');
    }

    if (await bcrypt.compare(entered, user.disbursementPinHash)) {
        if (user.disbursementPinFailures) await User.updateOne({ _id: user._id }, { $set: { disbursementPinFailures: 0 } });
        return true;
    }

    const updated = await User.findOneAndUpdate(
        { _id: user._id },
        { $inc: { disbursementPinFailures: 1 } },
        { new: true, projection: { disbursementPinFailures: 1 } }
    );
    const failures = updated?.disbursementPinFailures || MAX_ATTEMPTS;
    if (failures >= MAX_ATTEMPTS) {
        const lockedUntil = new Date(Date.now() + LOCK_MINUTES * 60 * 1000);
        await User.updateOne({ _id: user._id }, { $set: { disbursementPinLockedUntil: lockedUntil, disbursementPinFailures: 0 } });
        await logPinEvent(user, 'DISBURSEMENT_PIN_LOCKED', { ...context, lockedUntil });
        throw new PinError(423, 'PIN_LOCKED', lockMessage(lockedUntil), { lockedUntil });
    }
    await logPinEvent(user, 'DISBURSEMENT_PIN_FAILED', { ...context, attempt: failures });
    const attemptsLeft = MAX_ATTEMPTS - failures;
    throw new PinError(403, 'PIN_INVALID', `Wrong PIN. ${attemptsLeft} ${attemptsLeft === 1 ? 'try' : 'tries'} left before disbursements are locked.`, { attemptsLeft });
}

function sendPinError(res, error) {
    if (!(error instanceof PinError)) return false;
    res.status(error.status).json({ code: error.code, message: error.message, ...error.extra });
    return true;
}

/** Express middleware for admin money routes (use after authMiddleware + superadminMiddleware). */
function requireDisbursementPin(action) {
    return async (req, res, next) => {
        try {
            const pin = req.body?.disbursementPin ?? req.get('x-disbursement-pin');
            await verifyDisbursementPin(req.identity?._id || req.user?._id, pin, { action, path: req.originalUrl });
            next();
        } catch (error) {
            if (sendPinError(res, error)) return;
            console.error('Disbursement PIN check failed:', error);
            res.status(500).json({ message: 'Could not check the disbursement PIN.' });
        }
    };
}

module.exports = {
    LOCK_MINUTES,
    MAX_ATTEMPTS,
    PIN_PROTECTED_STATUSES,
    PinError,
    isWeakPin,
    logPinEvent,
    pinStatus,
    requireDisbursementPin,
    sendPinError,
    setDisbursementPin,
    verifyDisbursementPin
};
