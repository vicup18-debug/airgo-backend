// Pure Mathematical Haversine Distance Test Suite
function calculateHaversineDistanceKm(lat1, lon1, lat2, lon2) {
    const lat1Num = parseFloat(lat1);
    const lon1Num = parseFloat(lon1);
    const lat2Num = parseFloat(lat2);
    const lon2Num = parseFloat(lon2);

    if (isNaN(lat1Num) || isNaN(lon1Num) || isNaN(lat2Num) || isNaN(lon2Num)) {
        return Infinity;
    }

    const R = 6371; // Earth radius in km
    const toRad = deg => (deg * Math.PI) / 180;
    const dLat = toRad(lat2Num - lat1Num);
    const dLon = toRad(lon2Num - lon1Num);
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(lat1Num)) * Math.cos(toRad(lat2Num)) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

let passed = 0;
let failed = 0;

function assert(condition, testName, details = '') {
    if (condition) {
        console.log('  [PASS] ' + testName + (details ? ' (' + details + ')' : ''));
        passed++;
    } else {
        console.error('  [FAIL] ' + testName + (details ? ' (' + details + ')' : ''));
        failed++;
    }
}

console.log('\n======================================================');
console.log('--- 1. REAL-WORLD NIGERIAN GEOGRAPHICAL TEST CASES ---');
console.log('======================================================');

// Case A: Passenger at Victoria Island, Lagos
const passengerVI = { name: 'Passenger at VI', lat: 6.4281, lon: 3.4219 };
const driverOniru = { name: 'Driver at Oniru (VI)', lat: 6.4350, lon: 3.4350 };
const driverLekki = { name: 'Driver at Lekki Phase 1', lat: 6.4474, lon: 3.4731 };
const driverIkeja = { name: 'Driver at Ikeja', lat: 6.6018, lon: 3.3515 };

const distOniru = calculateHaversineDistanceKm(passengerVI.lat, passengerVI.lon, driverOniru.lat, driverOniru.lon);
assert(distOniru <= 5.0, 'Nearby driver (Oniru to VI) is WITHIN 5km', distOniru.toFixed(2) + ' km');

const distLekki = calculateHaversineDistanceKm(passengerVI.lat, passengerVI.lon, driverLekki.lat, driverLekki.lon);
assert(distLekki > 5.0, 'Distant driver (Lekki to VI) is EXCLUDED (>5km)', distLekki.toFixed(2) + ' km');

const distIkeja = calculateHaversineDistanceKm(passengerVI.lat, passengerVI.lon, driverIkeja.lat, driverIkeja.lon);
assert(distIkeja > 5.0, 'Far driver (Ikeja to VI) is EXCLUDED (>5km)', distIkeja.toFixed(2) + ' km');

// Case B: Passenger at Abuja CBD
const passengerAbujaCBD = { name: 'Passenger at Abuja CBD', lat: 9.0579, lon: 7.4951 };
const driverWuse2 = { name: 'Driver at Wuse 2', lat: 9.0765, lon: 7.4720 };
const driverGwarinpa = { name: 'Driver at Gwarinpa', lat: 9.1108, lon: 7.3912 };
const driverAbuja10km = { name: 'Driver 10km away (Reported Bug Case)', lat: 9.1300, lon: 7.4300 };

const distWuse2 = calculateHaversineDistanceKm(passengerAbujaCBD.lat, passengerAbujaCBD.lon, driverWuse2.lat, driverWuse2.lon);
assert(distWuse2 <= 5.0, 'Nearby driver (Wuse 2 to CBD) is WITHIN 5km', distWuse2.toFixed(2) + ' km');

const distGwarinpa = calculateHaversineDistanceKm(passengerAbujaCBD.lat, passengerAbujaCBD.lon, driverGwarinpa.lat, driverGwarinpa.lon);
assert(distGwarinpa > 5.0, 'Distant driver (Gwarinpa to CBD) is EXCLUDED (>5km)', distGwarinpa.toFixed(2) + ' km');

const dist10km = calculateHaversineDistanceKm(passengerAbujaCBD.lat, passengerAbujaCBD.lon, driverAbuja10km.lat, driverAbuja10km.lon);
assert(dist10km > 5.0, 'User Bug Scenario: 10km driver is STRICTLY BLOCKED', dist10km.toFixed(2) + ' km');

console.log('\n======================================================');
console.log('--- 2. MATHEMATICAL BOUNDARY & PRECISION TESTS ---');
console.log('======================================================');

// Precise coordinate delta (1 degree lat ~= 111.32 km -> 0.0449157 deg ~= 5.0 km)
const baseLat = 9.000000;
const baseLon = 7.000000;

// Test exact 0.0km (same position)
const d0 = calculateHaversineDistanceKm(baseLat, baseLon, baseLat, baseLon);
assert(d0 === 0 && d0 <= 5.0, 'Distance to same point is exactly 0.00 km', d0.toFixed(4) + ' km');

// Test 2.0km
const lat2km = baseLat + (2.0 / 111.32);
const d2 = calculateHaversineDistanceKm(baseLat, baseLon, lat2km, baseLon);
assert(d2 <= 5.0, '2.00 km distance is ACCEPTED', d2.toFixed(2) + ' km');

// Test 4.90km
const lat4_9km = baseLat + (4.90 / 111.32);
const d4_9 = calculateHaversineDistanceKm(baseLat, baseLon, lat4_9km, baseLon);
assert(d4_9 <= 5.0, '4.90 km distance is ACCEPTED', d4_9.toFixed(2) + ' km');

// Test 5.01km (just over threshold)
const lat5_01km = baseLat + (5.01 / 111.32);
const d5_01 = calculateHaversineDistanceKm(baseLat, baseLon, lat5_01km, baseLon);
assert(d5_01 > 5.0, '5.01 km distance is STRICTLY REJECTED', d5_01.toFixed(3) + ' km');

// Test 10.0km
const lat10km = baseLat + (10.0 / 111.32);
const d10 = calculateHaversineDistanceKm(baseLat, baseLon, lat10km, baseLon);
assert(d10 > 5.0, '10.00 km distance is STRICTLY REJECTED', d10.toFixed(2) + ' km');

console.log('\n======================================================');
console.log('--- 3. EDGE CASES & INVALID DATA DEFENSES ---');
console.log('======================================================');

const dInvalidLat = calculateHaversineDistanceKm('invalid', baseLon, baseLat, baseLon);
assert(!isFinite(dInvalidLat), 'Invalid latitude returns Infinity', String(dInvalidLat));

const dNull = calculateHaversineDistanceKm(null, undefined, baseLat, baseLon);
assert(!isFinite(dNull), 'Null/Undefined coordinates return Infinity', String(dNull));

console.log('\n======================================================');
console.log('--- 4. MOCK DISPATCH FILTERING SIMULATION ---');
console.log('======================================================');

const mockPickupCoords = [7.4951, 9.0579]; // [lon, lat] for Abuja CBD
const mockDrivers = [
    { name: 'Driver A (1.2km away)', currentLocation: { coordinates: [7.4850, 9.0650] } },
    { name: 'Driver B (3.1km away)', currentLocation: { coordinates: [7.4720, 9.0765] } },
    { name: 'Driver C (5.2km away)', currentLocation: { coordinates: [7.4500, 9.0800] } },
    { name: 'Driver D (10.4km away - The bug scenario)', currentLocation: { coordinates: [7.4300, 9.1300] } },
    { name: 'Driver E (Missing location)', currentLocation: { coordinates: [0, 0] } },
    { name: 'Driver F (Corrupted location)', currentLocation: null }
];

const filteredDrivers = mockDrivers.filter(driver => {
    if (!driver.currentLocation || !Array.isArray(driver.currentLocation.coordinates) || driver.currentLocation.coordinates.length < 2) {
        return false;
    }
    const [dLon, dLat] = driver.currentLocation.coordinates;
    if (dLon === 0 && dLat === 0) return false;

    const [pLon, pLat] = mockPickupCoords;
    const distKm = calculateHaversineDistanceKm(pLat, pLon, dLat, dLon);
    return distKm <= 5.0;
});

console.log('Total online drivers in area: ' + mockDrivers.length);
console.log('Drivers dispatched by 5km filter: ' + filteredDrivers.length);
filteredDrivers.forEach(d => console.log('  -> ' + d.name));

assert(filteredDrivers.length === 2, 'Exactly 2 nearby drivers qualified for dispatch');
assert(filteredDrivers.some(d => d.name.includes('Driver A')), 'Driver A (1.2km) received request');
assert(filteredDrivers.some(d => d.name.includes('Driver B')), 'Driver B (3.1km) received request');
assert(!filteredDrivers.some(d => d.name.includes('Driver C')), 'Driver C (5.2km) was BLOCKED');
assert(!filteredDrivers.some(d => d.name.includes('Driver D')), 'Driver D (10.4km) was BLOCKED');
assert(!filteredDrivers.some(d => d.name.includes('Driver E')), 'Driver E ([0,0]) was BLOCKED');

console.log('\n======================================================');
console.log('TEST RESULTS: ' + passed + ' Passed, ' + failed + ' Failed');
console.log('======================================================\n');
