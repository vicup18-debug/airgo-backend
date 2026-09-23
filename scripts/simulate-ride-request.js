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
  --lat NUMBER           Pickup latitude; pair with --lon
  --lon NUMBER           Pickup longitude; pair with --lat
                         Default: driver's stored GPS, then 9.0765, 7.3986
  --to-lat NUMBER        Drop-off latitude; pair with --to-lon
  --to-lon NUMBER        Drop-off longitude; pair with --to-lat
                         Required for post-pickup navigation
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
    const hasLatitude = args.lat !== undefined;
    const hasLongitude = args.lon !== undefined;
    if (hasLatitude !== hasLongitude) throw new Error('Provide both --lat and --lon, or omit both.');
    const hasDropoffLatitude = args['to-lat'] !== undefined;
    const hasDropoffLongitude = args['to-lon'] !== undefined;
    if (hasDropoffLatitude !== hasDropoffLongitude) throw new Error('Provide both --to-lat and --to-lon, or omit both.');
    const dropoffLatitude = hasDropoffLatitude ? Number(args['to-lat']) : null;
    const dropoffLongitude = hasDropoffLongitude ? Number(args['to-lon']) : null;
    let latitude = hasLatitude ? Number(args.lat) : null;
    let longitude = hasLongitude ? Number(args.lon) : null;
    const fare = Number(args.fare ?? 3500);
    const distance = Number(args.distance ?? 4.2);
    if (latitude !== null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90)) throw new Error('--lat must be between -90 and 90.');
    if (longitude !== null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180)) throw new Error('--lon must be between -180 and 180.');
    if (dropoffLatitude !== null && (!Number.isFinite(dropoffLatitude) || dropoffLatitude < -90 || dropoffLatitude > 90)) throw new Error('--to-lat must be between -90 and 90.');
    if (dropoffLongitude !== null && (!Number.isFinite(dropoffLongitude) || dropoffLongitude < -180 || dropoffLongitude > 180)) throw new Error('--to-lon must be between -180 and 180.');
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
        if (latitude === null || longitude === null) {
            const profile = await request(base, 'driver/me', { token: driverSession.token });
            const stored = profile?.driver?.currentLocation?.coordinates;
            if (Array.isArray(stored) && stored.length === 2 && stored.every(Number.isFinite)) {
                [longitude, latitude] = stored;
                console.log(`Using driver's stored GPS coordinate: ${latitude}, ${longitude}`);
            }
        }
        latitude ??= 9.0765;
        longitude ??= 7.3986;
        await request(base, 'driver/availability', {
            method: 'PUT',
            token: driverSession.token,
            body: { isOnline: true, latitude, longitude }
        });
        console.log(`Driver online at simulated coordinate: ${latitude}, ${longitude}`);
    }

    latitude ??= 9.0765;
    longitude ??= 7.3986;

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
            pickupCoords: { type: 'Point', coordinates: [longitude, latitude] },
            ...(dropoffLatitude !== null ? { dropoffCoords: { type: 'Point', coordinates: [dropoffLongitude, dropoffLatitude] } } : {})
        }
    });

    console.log('\nRide request created successfully.');
    console.log(`ID: ${ride.rideRequestId}`);
    console.log(`Pickup: ${ride.rideRequest.fromAddress}`);
    console.log(`Drop-off: ${ride.rideRequest.toAddress}`);
    if (dropoffLatitude === null) console.warn('No drop-off coordinates supplied. The driver map cannot show directions after trip start. Use --to-lat and --to-lon.');
    console.log(`Offer: NGN ${Number(ride.rideRequest.offeredPrice || fare).toLocaleString()}`);
    console.log('\nOpen or refresh the vehicle app Home screen. The request should appear if the driver is online within 5 km.');
}

main().catch((error) => {
    console.error(`\nRide simulation failed: ${error.message}`);
    process.exitCode = 1;
});
