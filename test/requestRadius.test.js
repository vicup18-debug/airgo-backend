const test = require('node:test');
const assert = require('node:assert/strict');
const { parseRequestRadius, requestRadiusKm } = require('../utils/requestRadius');

test('drivers keep the 5 km default until they choose a distance', () => {
    assert.equal(requestRadiusKm({}), 5);
    assert.equal(requestRadiusKm({ requestRadiusKm: 15 }), 15);
    assert.equal(requestRadiusKm({ requestRadiusKm: 400 }), 20);
    assert.equal(requestRadiusKm(null), 5);
});

test('only distances from 1 to 20 km can be saved', () => {
    assert.equal(parseRequestRadius('10'), 10);
    assert.equal(parseRequestRadius(2.4), 2);
    assert.equal(parseRequestRadius(0), null);
    assert.equal(parseRequestRadius(21), null);
    assert.equal(parseRequestRadius('far'), null);
});
