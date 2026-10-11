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
