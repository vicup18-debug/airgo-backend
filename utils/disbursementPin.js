const bcrypt = require('bcryptjs');
const crypto = require('crypto');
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

const EMAIL_CODE_MINUTES = 10;
const EMAIL_CODE_MAX_ATTEMPTS = 5;
const EMAIL_CODE_RESEND_SECONDS = 60;

/**
 * Creates a one-time 6-digit code that proves the admin can read their account email. Admins who sign in
 * with Google have no password they know, so they set or change the PIN with this code instead.
 */
async function issuePinEmailCode(userId, now = new Date()) {
    const user = await User.findById(userId).select('+disbursementPinCodeSentAt name email role');
    if (!user) throw new PinError(404, 'USER_NOT_FOUND', 'Account not found.');
    if (user.disbursementPinCodeSentAt && now - new Date(user.disbursementPinCodeSentAt) < EMAIL_CODE_RESEND_SECONDS * 1000) {
        throw new PinError(429, 'CODE_TOO_SOON', 'A code was just sent. Check your email, or wait a minute to ask for another.');
    }
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    await User.updateOne({ _id: user._id }, {
        $set: {
            disbursementPinCodeHash: await bcrypt.hash(code, 10),
            disbursementPinCodeExpires: new Date(now.getTime() + EMAIL_CODE_MINUTES * 60 * 1000),
            disbursementPinCodeAttempts: 0,
            disbursementPinCodeSentAt: now
        }
    });
    return { code, email: user.email, name: user.name, minutes: EMAIL_CODE_MINUTES };
}

async function checkEmailCode(user, emailCode) {
    const entered = String(emailCode).replace(/\D/g, '');
    const usable = user.disbursementPinCodeHash && user.disbursementPinCodeExpires && new Date(user.disbursementPinCodeExpires) > new Date()
        && (user.disbursementPinCodeAttempts || 0) < EMAIL_CODE_MAX_ATTEMPTS;
    if (!usable) throw new PinError(403, 'CODE_EXPIRED', 'That code has expired. Ask for a new one.');
    if (entered.length === 6 && await bcrypt.compare(entered, user.disbursementPinCodeHash)) {
        await User.updateOne({ _id: user._id }, { $unset: { disbursementPinCodeHash: 1, disbursementPinCodeExpires: 1, disbursementPinCodeAttempts: 1 } });
        return;
    }
    await User.updateOne({ _id: user._id }, { $inc: { disbursementPinCodeAttempts: 1 } });
    await logPinEvent(user, 'DISBURSEMENT_PIN_FAILED', { reason: 'wrong email code while setting PIN' });
    throw new PinError(403, 'CODE_INVALID', 'That code is not correct. Check the latest email from Airgo.');
}

/**
 * Sets or changes the PIN. Needs the account password or a code emailed to the admin, so a hijacked
 * session alone cannot do it.
 */
async function setDisbursementPin(userId, { password, emailCode, newPin }) {
    const pin = String(newPin ?? '');
    if (!PIN_PATTERN.test(pin)) throw new PinError(400, 'PIN_FORMAT', 'The PIN must be exactly 6 digits.');
    if (isWeakPin(pin)) throw new PinError(400, 'PIN_WEAK', 'Choose a PIN that is not repeated or sequential digits.');
    if (!password && !emailCode) throw new PinError(400, 'PASSWORD_REQUIRED', 'Enter your account password, or use a code from your email.');

    const user = await User.findById(userId)
        .select('password +disbursementPinHash +disbursementPinCodeHash +disbursementPinCodeExpires +disbursementPinCodeAttempts name email role');
    if (!user) throw new PinError(404, 'USER_NOT_FOUND', 'Account not found.');
    if (emailCode) {
        await checkEmailCode(user, emailCode);
    } else {
        const passwordOk = user.password ? await bcrypt.compare(String(password), user.password) : false;
        if (!passwordOk) {
            await logPinEvent(user, 'DISBURSEMENT_PIN_FAILED', { reason: 'wrong password while setting PIN' });
            throw new PinError(403, 'PASSWORD_INVALID', "That password is not correct. If you sign in with Google, use 'Email me a code' instead.");
        }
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
    issuePinEmailCode,
    logPinEvent,
    pinStatus,
    requireDisbursementPin,
    sendPinError,
    setDisbursementPin,
    verifyDisbursementPin
};
