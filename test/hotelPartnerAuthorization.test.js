const test = require('node:test');
const assert = require('node:assert/strict');
const { accountOwnerOrAdminMiddleware, hotelPartnerMiddleware, hotelPartnerOrAdminMiddleware } = require('../middleware/auth');

function responseRecorder() {
    return {
        statusCode: 200,
        payload: null,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.payload = payload; return this; }
    };
}

test('approved hotel and apartment partners are authorized', async () => {
    for (const partnerType of ['hotel', 'apartment']) {
        const req = { user: { role: 'partner', partnerType, isActive: true, isDeleted: false, isApproved: true, isEmailVerified: true } };
        const res = responseRecorder();
        let nextCalled = false;
        await hotelPartnerMiddleware(req, res, () => { nextCalled = true; });
        assert.equal(nextCalled, true);
        assert.equal(res.statusCode, 200);
    }
});

test('client, driver, and car partner accounts are forbidden', async () => {
    for (const user of [
        { role: 'client', partnerType: 'none' },
        { role: 'driver', partnerType: 'none' },
        { role: 'partner', partnerType: 'car' }
    ]) {
        const res = responseRecorder();
        let nextCalled = false;
        await hotelPartnerMiddleware({ user: { ...user, isActive: true, isApproved: true, isEmailVerified: true } }, res, () => { nextCalled = true; });
        assert.equal(nextCalled, false);
        assert.equal(res.statusCode, 403);
    }
});

test('pending hotel partners can manage listings before approval', async () => {
    const res = responseRecorder();
    let nextCalled = false;
    const membership = { app: 'property', role: 'property-owner', status: 'pending' };
    const req = {
        user: { role: 'partner', partnerType: 'hotel', isActive: true, isApproved: false, isEmailVerified: true },
        appMemberships: [membership]
    };
    await hotelPartnerMiddleware(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    assert.equal(req.appMembership, membership);
    assert.equal(res.statusCode, 200);
});

test('rejected property memberships remain forbidden', async () => {
    const res = responseRecorder();
    let nextCalled = false;
    await hotelPartnerMiddleware({
        user: { role: 'partner', partnerType: 'hotel', isActive: true, isEmailVerified: true },
        appMemberships: [{ app: 'property', role: 'property-owner', status: 'rejected' }]
    }, res, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 403);
});

test('admins retain access to partner management routes', async () => {
    const res = responseRecorder();
    let nextCalled = false;
    await hotelPartnerOrAdminMiddleware({ user: { role: 'admin' } }, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
});

test('profile access is limited to the account owner or an admin', async () => {
    const forbidden = responseRecorder();
    let forbiddenNext = false;
    await accountOwnerOrAdminMiddleware(
        { params: { id: 'account-b' }, user: { _id: 'account-a', role: 'partner' } },
        forbidden,
        () => { forbiddenNext = true; }
    );
    assert.equal(forbiddenNext, false);
    assert.equal(forbidden.statusCode, 403);

    const allowed = responseRecorder();
    let allowedNext = false;
    await accountOwnerOrAdminMiddleware(
        { params: { id: 'account-a' }, user: { _id: 'account-a', role: 'partner' } },
        allowed,
        () => { allowedNext = true; }
    );
    assert.equal(allowedNext, true);
});
