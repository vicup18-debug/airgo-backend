const test = require('node:test');
const assert = require('node:assert/strict');

const {
    compatibleRole,
    legacyMemberships,
    normalizeApp,
    profileForRegistration,
    roleForRegistration
} = require('../services/appAccess');
const { requireAppAccess } = require('../middleware/auth');

function responseRecorder() {
    return {
        statusCode: 200,
        payload: null,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.payload = payload; return this; }
    };
}

test('normalizes the three Airgo application identifiers', () => {
    assert.equal(normalizeApp('rides'), 'client');
    assert.equal(normalizeApp('vehicle'), 'vehicle');
    assert.equal(normalizeApp('hotel-partner'), 'property');
    assert.equal(normalizeApp('unknown'), null);
});

test('maps registrations to independent app roles', () => {
    assert.deepEqual(roleForRegistration({ app: 'rides', role: 'client' }), { app: 'client', role: 'customer' });
    assert.deepEqual(roleForRegistration({ app: 'vehicle', role: 'driver', partnerType: 'none' }), { app: 'vehicle', role: 'driver' });
    assert.deepEqual(roleForRegistration({ app: 'vehicle', role: 'driver', partnerType: 'shuttle' }), { app: 'vehicle', role: 'dispatcher' });
    assert.deepEqual(roleForRegistration({ app: 'vehicle', role: 'partner', partnerType: 'shuttle' }), { app: 'vehicle', role: 'dispatcher' });
    assert.deepEqual(roleForRegistration({ app: 'vehicle', role: 'partner', partnerType: 'car' }), { app: 'vehicle', role: 'car-hire-partner' });
});

test('maps vehicle partner verification documents into the review profile', () => {
    const profile = profileForRegistration({}, { app: 'vehicle', role: 'car-hire-partner' }, {
        idDocumentUrl: '/uploads/id.pdf',
        driversLicenseUrl: '/uploads/licence.pdf',
        vehicleRegistrationDocumentUrl: '/uploads/registration.pdf',
        roadworthinessDocumentUrl: '/uploads/roadworthy.pdf',
        insuranceDocumentUrl: '/uploads/insurance.pdf',
        vehicle: { make: 'Honda', colour: 'Black', plate: 'LAG-123-AA' }
    });
    assert.equal(profile.identityDocumentUrl, '/uploads/id.pdf');
    assert.equal(profile.licenseDocumentUrl, '/uploads/licence.pdf');
    assert.equal(profile.vehicleRegistrationDocumentUrl, '/uploads/registration.pdf');
    assert.equal(profile.roadworthinessDocumentUrl, '/uploads/roadworthy.pdf');
    assert.equal(profile.insuranceDocumentUrl, '/uploads/insurance.pdf');
    assert.deepEqual(profile.vehicle, { make: 'Honda', colour: 'Black', plate: 'LAG-123-AA' });
});

test('converts legacy users without changing their identity record', () => {
    assert.deepEqual(legacyMemberships({ role: 'client', isApproved: true }), [
        { app: 'client', role: 'customer', status: 'approved', source: 'legacy' }
    ]);
    assert.equal(legacyMemberships({ role: 'partner', partnerType: 'hotel', isApproved: false })[0].status, 'pending');
    assert.equal(legacyMemberships({ role: 'driver', isApproved: true })[0].role, 'driver');
});

test('presents a membership as the legacy role expected by each mobile app', () => {
    assert.deepEqual(compatibleRole({ app: 'vehicle', role: 'driver' }), { role: 'driver', partnerType: 'none' });
    assert.deepEqual(compatibleRole({ app: 'vehicle', role: 'car-hire-partner' }), { role: 'partner', partnerType: 'car' });
    assert.deepEqual(compatibleRole({ app: 'property', role: 'property-owner' }, { partnerType: 'apartment' }), { role: 'partner', partnerType: 'apartment' });
});

test('vehicle middleware authorizes an approved driver membership for a client identity', async () => {
    const middleware = requireAppAccess('vehicle', ['driver']);
    const req = {
        identityRole: 'client',
        user: { _id: 'customer-1', role: 'client', isActive: true, isDeleted: false },
        appMemberships: [{ app: 'vehicle', role: 'driver', status: 'approved' }]
    };
    const res = responseRecorder();
    let nextCalled = false;
    await middleware(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    assert.equal(req.appMembership.role, 'driver');
});

test('pending vehicle partners can manage draft car inventory when explicitly allowed', async () => {
    const middleware = requireAppAccess('vehicle', ['car-hire-partner'], { allowPending: true });
    const req = {
        identityRole: 'partner',
        user: { _id: 'partner-1', role: 'partner', partnerType: 'car', isActive: true, isDeleted: false },
        appMemberships: [{ app: 'vehicle', role: 'car-hire-partner', status: 'pending' }]
    };
    const res = responseRecorder();
    let nextCalled = false;
    await middleware(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    assert.equal(req.appMembership.status, 'pending');
});

test('app middleware keeps approval status independent', async () => {
    const middleware = requireAppAccess('vehicle', ['driver']);
    const req = {
        identityRole: 'client',
        user: { _id: 'customer-1', role: 'client', isActive: true, isDeleted: false },
        appMemberships: [{ app: 'vehicle', role: 'driver', status: 'pending' }]
    };
    const res = responseRecorder();
    let nextCalled = false;
    await middleware(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 403);
    assert.equal(res.payload.code, 'APP_ACCESS_PENDING');
});
