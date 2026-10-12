const test = require('node:test');
const assert = require('node:assert/strict');

const { hireJson } = require('../utils/hireDriver');
const { applicationDocuments, registeredVehicleOf } = require('../utils/applicationDocuments');

const booking = {
    _id: 'b1', status: 'Paid - Escrow Secured', clientName: 'Ada', clientPhone: '08030000000',
    pickupAddress: 'Wuse 2', destinationAddress: 'Kaduna', stops: ['Suleja'],
    checkIn: '2026-10-20T08:00:00Z', checkOut: '2026-10-23T08:00:00Z',
    durationUnit: 'day', durationValue: 3, guests: 3, travelScope: 'Inter-State'
};

test('a hire driver sees the customer phone only once the hire is paid', () => {
    assert.equal(hireJson(booking).customerPhone, '08030000000');
    assert.equal(hireJson({ ...booking, status: 'Accepted' }).customerPhone, '');
    assert.equal(hireJson({ ...booking, status: 'Pending Escrow' }).customerPhone, '');
    const hire = hireJson(booking);
    assert.equal(hire.outOfState, true);
    assert.deepEqual(hire.stops, ['Suleja']);
    assert.equal(hire.passengers, 3);
});

test('every uploaded application document is listed once, with its label', () => {
    const user = { profileImageUrl: 'p.jpg', idDocumentUrl: 'id.jpg', driversLicenseUrl: 'lic.jpg' };
    const profile = {
        identityDocumentUrl: 'id.jpg', licenseDocumentUrl: 'lic.jpg',
        vehicleRegistrationDocumentUrl: 'reg.pdf', roadworthinessDocumentUrl: 'road.jpg', insuranceDocumentUrl: 'ins.jpg',
        vehicle: { make: 'Toyota Camry', colour: 'Black', plate: 'ABJ 123 XY' }
    };
    const labels = applicationDocuments(user, profile).map(doc => doc.label);
    assert.deepEqual(labels, ['Profile photo', 'Valid ID', "Driver's licence", 'Vehicle registration', 'Roadworthiness certificate', 'Vehicle insurance']);
    assert.deepEqual(registeredVehicleOf(profile), { make: 'Toyota Camry', colour: 'Black', plate: 'ABJ 123 XY' });
    assert.equal(registeredVehicleOf({}), null);
    assert.deepEqual(applicationDocuments({ driversLicenseUrl: 'lic.jpg' }).map(doc => doc.label), ["Driver's licence"]);
});

// Replaces the lookups hireAssignment makes with in-memory records.
function fakeDb({ driverMembership, carHireOwnerIds = [], car }) {
    const AppMembership = require('../models/appMembership');
    const Car = require('../models/cars');
    const User = require('../models/user');
    const saved = { findOne: AppMembership.findOne, exists: AppMembership.exists, carFindOne: Car.findOne, findById: User.findById };
    const lean = (value) => ({ select: () => ({ lean: async () => value }), lean: async () => value });
    AppMembership.findOne = () => lean(driverMembership);
    AppMembership.exists = async ({ userId }) => carHireOwnerIds.includes(String(userId)) ? { _id: 'm' } : null;
    Car.findOne = (query) => lean(car && car.partnerId === query.partnerId && car.driverId === query.driverId ? car : null);
    User.findById = (id) => lean({ _id: id, name: 'Victor', businessName: "Victor's car hire", phoneNumber: '0807' });
    return () => {
        AppMembership.findOne = saved.findOne; AppMembership.exists = saved.exists;
        Car.findOne = saved.carFindOne; User.findById = saved.findById;
    };
}

const { hireAssignment } = require('../utils/hireDriver');
const DRIVER = '507f191e810c19729de860aa';
const OWNER = '507f191e810c19729de860bb';

test('drivers and dispatch riders who signed up themselves keep the wallet', async () => {
    const restore = fakeDb({ driverMembership: { metadata: { submittedFrom: 'vehicle' } }, carHireOwnerIds: [OWNER], car: { driverId: DRIVER, partnerId: OWNER } });
    try { assert.equal(await hireAssignment(DRIVER), null); } finally { restore(); }
});

test('drivers put on cars by older web fleet partners keep the wallet', async () => {
    const restore = fakeDb({ driverMembership: { metadata: { assignedByPartnerId: OWNER } }, carHireOwnerIds: [], car: { driverId: DRIVER, partnerId: OWNER } });
    try { assert.equal(await hireAssignment(DRIVER), null); } finally { restore(); }
});

test('drivers added by a car-hire owner in Airgo Drive are car-hire drivers', async () => {
    const restore = fakeDb({ driverMembership: { metadata: { assignedByPartnerId: OWNER } }, carHireOwnerIds: [OWNER], car: { _id: 'c1', driverId: DRIVER, partnerId: OWNER } });
    try {
        const hire = await hireAssignment(DRIVER);
        assert.equal(hire.car._id, 'c1');
        assert.equal(hire.owner.name, "Victor's car hire");
    } finally { restore(); }
});
