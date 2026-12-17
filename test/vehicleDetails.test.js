const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeVehicleDetails } = require('../utils/vehicleDetails');

test('a driver with no saved vehicle can add make, colour and plate', () => {
    const result = mergeVehicleDetails({}, { make: ' Toyota  Camry ', colour: 'Silver', plate: 'abc 123 de' });
    assert.deepEqual(result, { vehicle: { make: 'Toyota Camry', colour: 'Silver', plate: 'ABC 123 DE' } });
});

test('one field can be corrected without resending the others', () => {
    const existing = { make: 'Daylong motorcycles', colour: 'Black', plate: 'BD 423 Rr' };
    assert.deepEqual(mergeVehicleDetails(existing, { plate: 'bd 432 rr' }).vehicle,
        { make: 'Daylong motorcycles', colour: 'Black', plate: 'BD 432 RR' });
});

test('missing profile data and a missing body are handled', () => {
    assert.match(mergeVehicleDetails(undefined, { make: 'Honda' }).error, /make and plate/);
    assert.match(mergeVehicleDetails({}, undefined).error, /Send your vehicle/);
    assert.match(mergeVehicleDetails({ make: 'Honda', plate: 'AB1' }, {}).error, /Send your vehicle/);
});

test('make and plate are required, colour is optional', () => {
    assert.match(mergeVehicleDetails({}, { colour: 'Red', plate: 'AB1' }).error, /make and plate/);
    assert.match(mergeVehicleDetails({}, { make: 'Honda', colour: 'Red' }).error, /make and plate/);
    assert.equal(mergeVehicleDetails({}, { make: 'Honda', plate: 'AB1' }).vehicle.colour, '');
});

test('values must be text, short, and free of markup', () => {
    assert.match(mergeVehicleDetails({}, { make: 123, plate: 'AB1' }).error, /must be text/);
    assert.match(mergeVehicleDetails({}, { make: 'x'.repeat(61), plate: 'AB1' }).error, /too long/);
    assert.match(mergeVehicleDetails({}, { make: '<img src=x onerror=alert(1)>', plate: 'AB1' }).error, /letters, numbers/);
    assert.match(mergeVehicleDetails({}, { make: 'Honda', plate: 'AB1;DROP' }).error, /letters, numbers/);
});
