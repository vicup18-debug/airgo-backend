#!/usr/bin/env node

require('dotenv').config();

function parseArgs(values) {
    const args = {};
    for (let index = 0; index < values.length; index += 1) {
        const value = values[index];
        if (!value.startsWith('--')) continue;
        const [rawKey, inlineValue] = value.slice(2).split('=', 2);
        const next = values[index + 1];
        if (inlineValue !== undefined) args[rawKey] = inlineValue;
        else if (next && !next.startsWith('--')) {
            args[rawKey] = next;
            index += 1;
        } else args[rawKey] = true;
    }
    return args;
}

function usage() {
    console.log(`
Create a pending ride request for vehicle-app testing.

Required client authentication (choose one):
  --client-token TOKEN
  --client-email EMAIL --client-password PASSWORD

Optional driver authentication:
  --driver-email EMAIL --driver-password PASSWORD
  When provided, the script puts that driver online at the simulated pickup
  coordinates so the request appears inside the strict 5 km feed.

Options:
  --api-url URL          Default: http://localhost:5000/api
  --lat NUMBER           Default: 9.0765 (simulated Abuja coordinate)
  --lon NUMBER           Default: 7.3986
  --from TEXT            Default: Airgo Test Pickup, Abuja
  --to TEXT              Default: Airgo Test Drop-off, Abuja
  --fare NUMBER          Default: 3500
  --distance NUMBER      Default: 4.2
  --city TEXT            Default: Abuja
  --help

The same values can be supplied through AIRGO_TEST_CLIENT_TOKEN,
AIRGO_TEST_CLIENT_EMAIL, AIRGO_TEST_CLIENT_PASSWORD,
AIRGO_TEST_DRIVER_EMAIL, AIRGO_TEST_DRIVER_PASSWORD, and AIRGO_API_URL.
`);
}

function apiBase(value) {
    const base = String(value || 'http://localhost:5000/api').replace(/\/+$/, '');
    return base.endsWith('/api') ? base : `${base}/api`;
}

async function request(base, path, options = {}) {
    const response = await fetch(`${base}/${path.replace(/^\/+/, '')}`, {
        method: options.method || 'GET',
        headers: {
            Accept: 'application/json',
            ...(options.body ? { 'Content-Type': 'application/json' } : {}),
            ...(options.token ? { Authorization: `Bearer ${options.token}` } : {})
        },
        body: options.body ? JSON.stringify(options.body) : undefined
    });
    const text = await response.text();
    let payload;
    try { payload = text ? JSON.parse(text) : {}; } catch { payload = { message: text }; }
    if (!response.ok) {
        const message = payload?.message || payload?.error || `HTTP ${response.status}`;
        throw new Error(`${message} (${response.status})`);
    }
    return payload;
}

async function login(base, email, password, app) {
    if (!email || !password) throw new Error(`${app} email and password are required.`);
    const session = await request(base, 'auth/login', {
        method: 'POST',
        body: { email, password, app }
    });
    if (!session.token) throw new Error(`The ${app} login did not return a token.`);
    return session;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        usage();
        return;
    }

    const base = apiBase(args['api-url'] || process.env.AIRGO_API_URL);
    const latitude = Number(args.lat ?? 9.0765);
    const longitude = Number(args.lon ?? 7.3986);
    const fare = Number(args.fare ?? 3500);
    const distance = Number(args.distance ?? 4.2);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) throw new Error('--lat must be between -90 and 90.');
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) throw new Error('--lon must be between -180 and 180.');
    if (!Number.isFinite(fare) || fare <= 0) throw new Error('--fare must be greater than zero.');
    if (!Number.isFinite(distance) || distance < 0) throw new Error('--distance cannot be negative.');

    let clientToken = args['client-token'] || process.env.AIRGO_TEST_CLIENT_TOKEN;
    let clientSession = null;
    if (!clientToken) {
        clientSession = await login(
            base,
            args['client-email'] || process.env.AIRGO_TEST_CLIENT_EMAIL,
            args['client-password'] || process.env.AIRGO_TEST_CLIENT_PASSWORD,
            'rides'
        );
        clientToken = clientSession.token;
        console.log(`Authenticated client: ${clientSession.email || clientSession.name || 'test client'}`);
    }

    const driverEmail = args['driver-email'] || process.env.AIRGO_TEST_DRIVER_EMAIL;
    const driverPassword = args['driver-password'] || process.env.AIRGO_TEST_DRIVER_PASSWORD;
    if ((driverEmail && !driverPassword) || (!driverEmail && driverPassword)) {
        throw new Error('Provide both driver email and driver password.');
    }
    if (driverEmail && driverPassword) {
        const driverSession = await login(base, driverEmail, driverPassword, 'vehicle');
        await request(base, 'driver/availability', {
            method: 'PUT',
            token: driverSession.token,
            body: { isOnline: true, latitude, longitude }
        });
        console.log(`Driver online at simulated coordinate: ${latitude}, ${longitude}`);
    }

    const now = new Date();
    const later = new Date(now.getTime() + 60 * 60 * 1000);
    const ride = await request(base, 'ride-requests', {
        method: 'POST',
        token: clientToken,
        body: {
            fromAddress: args.from || 'Airgo Test Pickup, Abuja',
            toAddress: args.to || 'Airgo Test Drop-off, Abuja',
            checkIn: now.toISOString(),
            checkOut: later.toISOString(),
            distance,
            offeredPrice: String(Math.round(fare)),
            travelScope: 'Intra-City',
            city: args.city || 'Abuja',
            pickupCoords: { type: 'Point', coordinates: [longitude, latitude] }
        }
    });

    console.log('\nRide request created successfully.');
    console.log(`ID: ${ride.rideRequestId}`);
    console.log(`Pickup: ${ride.rideRequest.fromAddress}`);
    console.log(`Drop-off: ${ride.rideRequest.toAddress}`);
    console.log(`Offer: NGN ${Number(ride.rideRequest.offeredPrice || fare).toLocaleString()}`);
    console.log('\nOpen or refresh the vehicle app Home screen. The request should appear if the driver is online within 5 km.');
}

main().catch((error) => {
    console.error(`\nRide simulation failed: ${error.message}`);
    process.exitCode = 1;
});
