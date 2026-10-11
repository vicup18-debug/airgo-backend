const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');

const User = require('../models/user');
const AuditLog = require('../models/auditLog');
const {
    MAX_ATTEMPTS,
    PIN_PROTECTED_STATUSES,
    isWeakPin,
    issuePinEmailCode,
    setDisbursementPin,
    verifyDisbursementPin
} = require('../utils/disbursementPin');

const adminId = '507f191e810c19729de860ea';

// Replaces the database calls the PIN check makes with an in-memory admin record.
function fakeAdmin(record) {
    const saved = {
        findById: User.findById, findOneAndUpdate: User.findOneAndUpdate, updateOne: User.updateOne, create: AuditLog.create
    };
    const logs = [];
    User.findById = () => ({ select: async () => record });
    User.findOneAndUpdate = async (_query, update) => {
        record.disbursementPinFailures = (record.disbursementPinFailures || 0) + (update.$inc?.disbursementPinFailures || 0);
        return { disbursementPinFailures: record.disbursementPinFailures };
    };
    User.updateOne = async (_query, update) => Object.assign(record, update.$set || {});
    AuditLog.create = async entry => { logs.push(entry); return entry; };
    return {
        logs,
        restore() {
            User.findById = saved.findById;
            User.findOneAndUpdate = saved.findOneAndUpdate;
            User.updateOne = saved.updateOne;
            AuditLog.create = saved.create;
        }
    };
}

const errorCode = code => error => error.code === code;

test('weak and badly formed PINs are refused before anything is saved', async () => {
    assert.equal(isWeakPin('111111'), true);
    assert.equal(isWeakPin('123456'), true);
    assert.equal(isWeakPin('654321'), true);
    assert.equal(isWeakPin('583920'), false);
    await assert.rejects(setDisbursementPin(adminId, { password: 'x', newPin: '12345' }), errorCode('PIN_FORMAT'));
    await assert.rejects(setDisbursementPin(adminId, { password: 'x', newPin: '12a456' }), errorCode('PIN_FORMAT'));
    await assert.rejects(setDisbursementPin(adminId, { password: 'x', newPin: '000000' }), errorCode('PIN_WEAK'));
    await assert.rejects(setDisbursementPin(adminId, { newPin: '583920' }), errorCode('PASSWORD_REQUIRED'));
});

test('payout statuses are the ones that need the PIN', () => {
    assert.deepEqual(PIN_PROTECTED_STATUSES, ['Approved for Disbursement', 'Paid Out', 'Completed & Disbursed']);
});

test('an admin with no PIN cannot disburse', async () => {
    const db = fakeAdmin({ _id: adminId, role: 'admin' });
    try {
        await assert.rejects(verifyDisbursementPin(adminId, '583920'), errorCode('PIN_NOT_SET'));
    } finally { db.restore(); }
});

test('the right PIN passes and clears earlier wrong tries', async () => {
    const record = { _id: adminId, role: 'admin', disbursementPinHash: await bcrypt.hash('583920', 4), disbursementPinFailures: 2 };
    const db = fakeAdmin(record);
    try {
        assert.equal(await verifyDisbursementPin(adminId, '583920'), true);
        assert.equal(record.disbursementPinFailures, 0);
        await assert.rejects(verifyDisbursementPin(adminId, ''), errorCode('PIN_REQUIRED'));
    } finally { db.restore(); }
});

test('wrong PINs count down, then lock disbursements', async () => {
    const record = { _id: adminId, role: 'admin', disbursementPinHash: await bcrypt.hash('583920', 4), disbursementPinFailures: 0 };
    const db = fakeAdmin(record);
    try {
        for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt += 1) {
            await assert.rejects(verifyDisbursementPin(adminId, '111222'), error => {
                assert.equal(error.code, 'PIN_INVALID');
                assert.equal(error.extra.attemptsLeft, MAX_ATTEMPTS - attempt);
                return true;
            });
        }
        await assert.rejects(verifyDisbursementPin(adminId, '111222'), errorCode('PIN_LOCKED'));
        assert.ok(record.disbursementPinLockedUntil > new Date());
        // Locked: even the right PIN is refused until the lock ends.
        await assert.rejects(verifyDisbursementPin(adminId, '583920'), errorCode('PIN_LOCKED'));
        assert.ok(db.logs.some(entry => entry.action === 'DISBURSEMENT_PIN_LOCKED'));
    } finally { db.restore(); }
});

test('an admin who signs in with Google can set the PIN with an emailed code', async () => {
    const record = { _id: adminId, role: 'admin', email: 'admin@airgo.ng', password: await bcrypt.hash('unknown-google-password', 4) };
    const db = fakeAdmin(record);
    try {
        const { code } = await issuePinEmailCode(adminId);
        assert.match(code, /^\d{6}$/);
        await assert.rejects(issuePinEmailCode(adminId), error => error.code === 'CODE_TOO_SOON');
        await assert.rejects(setDisbursementPin(adminId, { emailCode: code === '000000' ? '111111' : '000000', newPin: '583920' }), error => error.code === 'CODE_INVALID');
        await setDisbursementPin(adminId, { emailCode: code, newPin: '583920' }).catch(error => {
            // pinStatus reads with .lean(); the fake only covers .select(), so only that final read may fail.
            if (error.code) throw error;
        });
        assert.ok(await bcrypt.compare('583920', record.disbursementPinHash));
    } finally { db.restore(); }
});
