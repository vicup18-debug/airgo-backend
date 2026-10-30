const express = require('express');
const { walletBlockReason, trackRideLocation, canGoOnline, applyAvailability } = require('../../../utils/driverWallet');
const router = express.Router();
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const User = require('../../../models/user');
const Booking = require('../../../models/booking');
const RideRequest = require('../../../models/rideRequest');
const Car = require('../../../models/cars');
const DriverProfile = require('../../../models/driverProfile');
const VehiclePartnerProfile = require('../../../models/vehiclePartnerProfile');
const { registeredVehicleOf } = require('../../../utils/applicationDocuments');
const AppMembership = require('../../../models/appMembership');
const { messaging, sendPushNotification } = require('../../../utils/firebase');
const { getDriverBidBlockReason, getClientBidBlockReason, NEGOTIATION_STATUSES, NEGOTIATION_TTL_MS, liveNegotiationSince } = require('../../../utils/tripGuards');
const { requestRadiusKm } = require('../../../utils/requestRadius');
const { CUSTOMER_REPLY_WINDOW_MS, expiredCustomerReplyQuery, isCarHireNegotiation } = require('../../../utils/negotiation');
const { attachWelcomeOffer, cleanDeviceId } = require('../../../services/welcomeOffer');

/** The customer's phone id saved with the request (for the welcome offer). */
const promoDeviceOf = async (rideRequestId) =>
    (await RideRequest.findById(rideRequestId).select('+promoDeviceId').lean().catch(() => null))?.promoDeviceId || '';
const { compatibleRole, membershipsForUser, normalizeApp } = require('../../../services/appAccess');
const { getJwtSecret } = require('../../../utils/jwtSecret');
const { ratingSummary } = require('../../../utils/ratings');
const { requestForDrivers } = require('../../../services/socketAccess');

/**
 * "Bajaj Boxer · Red (KDA 123 AB)": the vehicle a driver or rider registered at sign-up, written the way
 * the apps read vehicle details (make and colour, then the plate in brackets). Customers use it to check
 * the vehicle when it arrives. Empty when nothing was registered.
 */
async function registeredVehicleDetails(userId, requestType) {
    const riderFirst = requestType === 'delivery';
    const [driverProfile, riderProfile] = await Promise.all([
        DriverProfile.findOne({ userId }).select('vehicle').lean(),
        VehiclePartnerProfile.findOne({ userId, 'vehicle.plate': { $nin: ['', null] } }).sort({ updatedAt: -1 }).select('vehicle').lean()
    ]);
    const vehicle = (riderFirst ? [riderProfile, driverProfile] : [driverProfile, riderProfile])
        .map(profile => registeredVehicleOf(profile || {}))
        .find(Boolean);
    if (!vehicle) return '';
    const description = [vehicle.make, vehicle.colour].map(value => String(value || '').trim()).filter(Boolean).join(' · ');
    const plate = String(vehicle.plate || '').trim().toUpperCase();
    if (description && plate) return `${description} (${plate})`;
    return description || (plate ? `Vehicle (${plate})` : '');
}

let ioInstance = null;

// Helper to get authenticated user from authorization header
async function getAuthUser(req) {
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return null;
        }
        const token = authHeader.split(' ')[1];
        const JWT_SECRET = getJwtSecret();
        const decoded = jwt.verify(token, JWT_SECRET);
        if (!decoded || !decoded.userId) {
            return null;
        }
        const document = await User.findById(decoded.userId);
        if (!document) return null;
        const user = document.toObject();
        const app = normalizeApp(decoded.app);
        if (!app) return user;
        const memberships = await membershipsForUser(user, app);
        const membership = memberships.find(item => item.status === 'approved');
        return membership ? { ...user, ...compatibleRole(membership, user), membershipRole: membership.role } : user;
    } catch (err) {
        return null;
    }
}

// Drivers see passenger rides; dispatch riders see package deliveries. Never both.
const requestTypeFor = (user) => (user && (user.membershipRole === 'dispatcher' || (!user.membershipRole && user.partnerType === 'shuttle')) ? 'delivery' : 'ride');
const requestTypeMatches = (user, rideRequest) =>
    !user || user.role === 'admin' || requestTypeFor(user) === (rideRequest.requestType === 'delivery' ? 'delivery' : 'ride');

// 🌍 Pure Mathematical Haversine Distance Calculator (km)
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

// Who gets a request: rides go to drivers, deliveries to dispatch riders (never both). Returns `$or` clauses.
async function dispatchAudience(isDelivery) {
    const [membershipDriverIds, dispatcherIds] = await Promise.all([
        AppMembership.distinct('userId', { app: 'vehicle', role: isDelivery ? 'dispatcher' : 'driver', status: 'approved' }),
        isDelivery ? Promise.resolve([]) : AppMembership.distinct('userId', { app: 'vehicle', role: 'dispatcher', status: 'approved' })
    ]);
    return isDelivery
        ? [{ _id: { $in: membershipDriverIds } }]
        : [{ role: 'driver', isApproved: { $ne: false }, _id: { $nin: dispatcherIds } }, { _id: { $in: membershipDriverIds } }];
}

// Live map of nearby drivers. A driver counts only while online, free (no trip in progress) and recently
// located, and only if the customer is inside the distance that driver takes requests from: exactly the
// drivers a new request would reach. Positions are shifted by up to ~60 m and drivers are unnamed, so the
// map never gives away exactly where a driver is or who they are.
const NEARBY_FRESH_MS = 3 * 60 * 1000;
const NEARBY_LIMIT = 15;
const BUSY_TRIP_STATUSES = [
    'Pending Escrow', 'Accepted', 'Paid - Escrow Secured', 'Approved for Disbursement',
    'Paid', 'Confirmed', 'Trip Started', 'Trip Start Pending', 'Trip End Pending'
];

function blurredDriver(driverId, lat, lon) {
    const day = new Date().toISOString().slice(0, 10);
    const digest = crypto.createHash('sha256').update(`${getJwtSecret()}:${driverId}:${day}`).digest();
    const shift = (byte) => ((byte / 255) * 2 - 1) * 0.00055;
    return {
        id: digest.toString('hex').slice(0, 12),
        latitude: Number((lat + shift(digest[0])).toFixed(5)),
        longitude: Number((lon + shift(digest[1])).toFixed(5))
    };
}

router.get('/nearby-drivers', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) return res.status(401).json({ message: 'Sign in to see drivers near you.' });
        const lat = Number(req.query.lat);
        const lon = Number(req.query.lon);
        if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180 || (lat === 0 && lon === 0)) {
            return res.status(400).json({ message: 'Valid lat and lon are required.' });
        }
        const isDelivery = req.query.type === 'delivery';
        const [audience, busyDriverIds] = await Promise.all([
            dispatchAudience(isDelivery),
            Booking.distinct('driverId', { itemType: 'car', status: { $in: BUSY_TRIP_STATUSES }, offerStatus: { $nin: ['Pending Partner', 'Pending Client'] } })
        ]);
        const busy = new Set(busyDriverIds.filter(Boolean).map(String));
        const candidates = await User.find({
            isActive: { $ne: false }, isDeleted: { $ne: true }, isOnline: true,
            locationUpdatedAt: { $gte: new Date(Date.now() - NEARBY_FRESH_MS) },
            $or: audience
        }).select('currentLocation requestRadiusKm').lean();

        const nearby = candidates.flatMap((driver) => {
            const id = String(driver._id);
            if (id === String(authUser._id) || busy.has(id)) return [];
            const [dLon, dLat] = driver.currentLocation?.coordinates || [];
            if (!Number.isFinite(dLat) || !Number.isFinite(dLon) || (dLat === 0 && dLon === 0)) return [];
            const distanceKm = calculateHaversineDistanceKm(lat, lon, dLat, dLon);
            return distanceKm <= requestRadiusKm(driver) ? [{ id, dLat, dLon, distanceKm }] : [];
        }).sort((a, b) => a.distanceKm - b.distanceKm);

        const nearestKm = nearby[0]?.distanceKm;
        res.json({
            type: isDelivery ? 'delivery' : 'ride',
            count: nearby.length,
            nearestKm: nearestKm === undefined ? null : Number(nearestKm.toFixed(1)),
            // Roads are ~30% longer than a straight line; ~25 km/h is typical city traffic.
            etaMinutes: nearestKm === undefined ? null : Math.max(1, Math.round(((nearestKm * 1.3) / 25) * 60)),
            drivers: nearby.slice(0, NEARBY_LIMIT).map(({ id, dLat, dLon }) => blurredDriver(id, dLat, dLon))
        });
    } catch (error) {
        console.error('Nearby drivers error:', error);
        res.status(500).json({ message: 'Could not load drivers near you.' });
    }
});

// 🟢 1. POST: Create a RideRequest (Client initiates "Where to?")
router.post('/', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        const {
            userId, clientName, clientEmail, clientPhone,
            fromAddress, toAddress, checkIn, checkOut,
            distance, offeredPrice = '0', travelScope, city,
            pickupCoords, dropoffCoords, requestType = 'ride', deliveryDetails, paymentMethod
        } = req.body;

        if (!fromAddress || !toAddress || !checkIn) {
            return res.status(400).json({ message: "Missing required fields (fromAddress, toAddress, checkIn)." });
        }

        if (!['ride', 'delivery'].includes(requestType)) {
            return res.status(400).json({ message: "requestType must be either ride or delivery." });
        }

        if (requestType === 'delivery') {
            const validSizes = ['Document', 'Small', 'Medium', 'Large'];
            const validPayers = ['pickup', 'dropoff'];
            if (!deliveryDetails || !validSizes.includes(deliveryDetails.packageSize) ||
                !deliveryDetails.recipientName?.trim() || !deliveryDetails.recipientPhone?.trim() ||
                !validPayers.includes(deliveryDetails.payer)) {
                return res.status(400).json({ message: "Delivery requests require a valid package size, recipient name, recipient phone, and payer." });
            }
        }

        const clientUserId = userId || authUser._id.toString();
        const clientBlockReason = await getClientBidBlockReason(clientUserId);
        if (clientBlockReason) {
            return res.status(409).json({ message: clientBlockReason });
        }

        let parsedPickupCoords = undefined;
        if (pickupCoords && Array.isArray(pickupCoords.coordinates)) {
            const lon = parseFloat(pickupCoords.coordinates[0]);
            const lat = parseFloat(pickupCoords.coordinates[1]);
            if (!isNaN(lon) && !isNaN(lat)) {
                parsedPickupCoords = {
                    type: 'Point',
                    coordinates: [lon, lat]
                };
            }
        }

        let parsedDropoffCoords;
        if (dropoffCoords !== undefined) {
            const lon = Number(dropoffCoords?.coordinates?.[0]);
            const lat = Number(dropoffCoords?.coordinates?.[1]);
            if (!Array.isArray(dropoffCoords?.coordinates) || dropoffCoords.coordinates.length !== 2 ||
                !Number.isFinite(lon) || !Number.isFinite(lat) ||
                lon < -180 || lon > 180 || lat < -90 || lat > 90) {
                return res.status(400).json({ message: 'dropoffCoords must contain [longitude, latitude] within valid ranges.' });
            }
            parsedDropoffCoords = { type: 'Point', coordinates: [lon, lat] };
        }

        const newRideRequest = new RideRequest({
            userId: userId || authUser._id.toString(),
            clientName: clientName || authUser.name,
            clientEmail: clientEmail || authUser.email,
            clientPhone: clientPhone || authUser.phoneNumber || authUser.phone || 'Not Provided',
            fromAddress,
            toAddress,
            checkIn,
            checkOut: checkOut || checkIn,
            distance: Number(distance) || 0,
            offeredPrice,
            travelScope: travelScope || 'Intra-City',
            requestType,
            paymentMethod: paymentMethod === 'Bank transfer' ? 'Bank transfer' : 'Cash',
            promoDeviceId: cleanDeviceId(req.body.deviceId) || undefined,
            deliveryDetails: requestType === 'delivery' ? {
                packageSize: deliveryDetails.packageSize,
                fragile: Boolean(deliveryDetails.fragile),
                description: String(deliveryDetails.description || '').trim(),
                recipientName: deliveryDetails.recipientName.trim(),
                recipientPhone: deliveryDetails.recipientPhone.trim(),
                payer: deliveryDetails.payer
            } : undefined,
            city: city || '',
            status: 'pending',
            pickupCoords: parsedPickupCoords,
            dropoffCoords: parsedDropoffCoords
        });

        const savedRequest = await newRideRequest.save();

        // 🎯 STAGE 1: Pure Mathematical Haversine 5km Proximity Filtering
        let nearbyDrivers = [];
        if (parsedPickupCoords && Array.isArray(parsedPickupCoords.coordinates) && parsedPickupCoords.coordinates.length === 2) {
            const [pickupLon, pickupLat] = parsedPickupCoords.coordinates;
            try {
                // Rides go to drivers, deliveries to dispatch riders.
                const audience = await dispatchAudience(requestType === 'delivery');
                const allDrivers = await User.find({
                    isActive: { $ne: false }, isDeleted: { $ne: true }, $or: audience
                });

                // Only drivers within the distance each one chose in Airgo Drive (5 km unless they changed it)
                nearbyDrivers = allDrivers.filter(driver => {
                    if (!driver.currentLocation || !Array.isArray(driver.currentLocation.coordinates) || driver.currentLocation.coordinates.length < 2) {
                        return false;
                    }
                    const [dLon, dLat] = driver.currentLocation.coordinates;
                    if (dLon === 0 && dLat === 0) return false;

                    const distKm = calculateHaversineDistanceKm(pickupLat, pickupLon, dLat, dLon);
                    console.log(`📏 Proximity check: Driver ${driver.name || 'Driver'} (${driver._id}) is ${distKm.toFixed(2)}km from pickup.`);
                    return distKm <= requestRadiusKm(driver);
                });

                console.log(`🔍 Proximity Matching: Found ${nearbyDrivers.length} drivers within their chosen request radius.`);
            } catch (queryErr) {
                console.error("Proximity query error:", queryErr);
            }
        }

        // Broadcast real-time websocket event ONLY to drivers whose request radius covers the pickup
        const io = req.app.get('io');
        if (io && nearbyDrivers.length > 0) {
            nearbyDrivers.forEach(driver => {
                const driverRoom = driver._id.toString();
                io.to(driverRoom).emit('new_booking_request', requestForDrivers(savedRequest));
                console.log(`📡 WebSocket: Sniper dispatched ride request to nearby driver room: ${driverRoom}`);
            });
        }

        // Push the request to every nearby driver (or dispatch rider) who is online and accepts
        // ride-request alerts. sendPushNotification handles both FCM device tokens and Expo tokens,
        // and the tokens the current apps register (pushTokens), not just the old fcmToken field.
        if (nearbyDrivers.length > 0) {
            const isDeliveryRequest = savedRequest.requestType === 'delivery';
            const from = savedRequest.fromAddress.split(',')[0];
            const to = savedRequest.toAddress.split(',')[0];
            setImmediate(() => {
                Promise.allSettled(nearbyDrivers
                    .filter(driver => driver.isOnline === true)
                    .map(driver => sendPushNotification(
                        driver._id.toString(),
                        isDeliveryRequest ? '📦 New delivery request' : '🚕 New ride request',
                        `${from} ➔ ${to}${savedRequest.offeredPrice ? ` · ${savedRequest.offeredPrice}` : ''}`,
                        {
                            type: 'ride_request', requestType: savedRequest.requestType,
                            bookingId: savedRequest._id.toString(), click_action: '/driver',
                            targetApp: 'vehicle', channelId: isDeliveryRequest ? 'deliveries' : 'rides'
                        }
                    ))).then(results => {
                        console.log(`📡 Push: new ${savedRequest.requestType} request sent to ${results.length} online nearby partner(s).`);
                    });
            });
        }

        res.status(201).json({
            message: "Ride request created successfully!",
            rideRequestId: savedRequest._id.toString(),
            rideRequest: savedRequest
        });
    } catch (error) {
        console.error("Error creating ride request:", error);
        res.status(500).json({ message: "Server error creating ride request" });
    }
});

// 🟢 2. GET: Retrieve Available Ride Requests (Strict Pure Haversine 5.0km Filter)
router.get('/available', async (req, res) => {
    try {
        const user = await getAuthUser(req);
        if (!user) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        if (user.role !== 'driver' && user.role !== 'admin') {
            return res.status(403).json({ message: "Forbidden. Access restricted to drivers." });
        }

        // A driver whose wallet is at or below the minimum is offline and sees no requests until they top up.
        const walletAllowsWork = user.role !== 'driver' || canGoOnline(user);
        if (!walletAllowsWork) {
            const lat = parseFloat(req.query.lat);
            const lon = parseFloat(req.query.lon);
            if (!isNaN(lat) && !isNaN(lon)) {
                // Keep tracking the position (a trip already accepted may be in progress).
                User.updateOne({ _id: user._id }, { $set: { locationUpdatedAt: new Date(), currentLocation: { type: 'Point', coordinates: [lon, lat] } } })
                    .catch(err => console.error('Error updating driver location:', err.message));
                trackRideLocation(user._id, [lon, lat]).catch(err => console.error('Ride location tracking failed:', err.message));
            }
            if (user.isOnline) {
                applyAvailability(user, false);
                await User.updateOne({ _id: user._id }, {
                    $set: { isOnline: false, onlineMinutesToday: user.onlineMinutesToday, onlineMinutesDate: user.onlineMinutesDate },
                    $unset: { onlineSince: 1 }
                }).catch(err => console.error('Could not take low-balance driver offline:', err.message));
            }
            return res.status(200).json([]);
        }

        const query = { status: 'pending' };
        if (user.role !== 'admin') {
            query.requestType = requestTypeFor(user) === 'delivery' ? 'delivery' : { $ne: 'delivery' };
        }
        const requests = await RideRequest.find(query).sort({ createdAt: -1 });

        // Drivers only see requests within the request radius they chose (default 5 km) of their live position
        if (user.role === 'driver') {
            // Determine driver's live coordinates (from query params or database record)
            let driverLat = parseFloat(req.query.lat);
            let driverLon = parseFloat(req.query.lon);

            if (isNaN(driverLat) || isNaN(driverLon)) {
                if (user.currentLocation && Array.isArray(user.currentLocation.coordinates) && user.currentLocation.coordinates.length === 2) {
                    driverLon = parseFloat(user.currentLocation.coordinates[0]);
                    driverLat = parseFloat(user.currentLocation.coordinates[1]);
                }
            } else {
                // If coordinates passed in query, update driver's currentLocation and isOnline in DB asynchronously
                User.findByIdAndUpdate(user._id, {
                    isOnline: true,
                    locationUpdatedAt: new Date(),
                    currentLocation: {
                        type: 'Point',
                        coordinates: [driverLon, driverLat]
                    }
                }).catch(err => console.error("Error updating driver location from available query:", err));
                trackRideLocation(user._id, [driverLon, driverLat]).catch(err => console.error('Ride location tracking failed:', err.message));
            }

            const hasValidDriverCoords = !isNaN(driverLat) && !isNaN(driverLon) && (driverLat !== 0 || driverLon !== 0);

            if (hasValidDriverCoords) {
                const radiusKm = requestRadiusKm(user);
                const filteredRequests = requests.filter(reqDoc => {
                    if (reqDoc.pickupCoords && Array.isArray(reqDoc.pickupCoords.coordinates) && reqDoc.pickupCoords.coordinates.length >= 2) {
                        const [pLon, pLat] = reqDoc.pickupCoords.coordinates;
                        if (pLon !== 0 || pLat !== 0) {
                            const distKm = calculateHaversineDistanceKm(driverLat, driverLon, pLat, pLon);
                            console.log(`📏 Driver Proximity Check (${reqDoc._id}): ${distKm.toFixed(2)}km`);
                            return distKm <= radiusKm;
                        }
                    }
                    return false; // Exclude if pickup coordinates cannot be verified
                });
                return res.status(200).json(filteredRequests.map(requestForDrivers));
            } else {
                // If driver has no verified GPS coordinates, return empty list to protect proximity integrity
                return res.status(200).json([]);
            }
        }

        res.status(200).json(requests.map(requestForDrivers));
    } catch (error) {
        console.error("Error fetching available ride requests:", error);
        res.status(500).json({ message: "Error fetching available ride requests" });
    }
});

// 🟢 3. GET: Retrieve Pending Ride Requests for a specific client
router.get('/user/:userId', async (req, res) => {
    try {
        const user = await getAuthUser(req);
        if (!user) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        const requestedUserId = req.params.userId;
        if (user.role !== 'admin' && user._id.toString() !== requestedUserId) {
            return res.status(403).json({ message: "Forbidden. Access to other users' requests is restricted." });
        }

        const requests = await RideRequest.find({ userId: requestedUserId, status: 'pending' }).sort({ createdAt: -1 });
        res.status(200).json(requests);
    } catch (error) {
        console.error("Error fetching user ride requests:", error);
        res.status(500).json({ message: "Error fetching user ride requests" });
    }
});

// Retrieve one request for client polling while drivers bid.
// The signed-in customer's open ride or delivery: a request still collecting bids, or a booking
// whose price is being negotiated / agreed but not finished. The apps use it to send the customer
// back to it (e.g. "You have an active price negotiation" with nothing on screen to resolve it).
const OPEN_RIDE_BOOKING_STATUSES = ['Accepted', 'Trip Start Pending', 'Trip Started', 'Trip End Pending'];
router.get('/mine/active', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        const userId = authUser._id.toString();
        const noRideRequest = { $or: [{ rideRequestId: { $exists: false } }, { rideRequestId: '' }, { rideRequestId: null }] };
        const [request, booking, carHire] = await Promise.all([
            RideRequest.findOne({ userId, status: { $in: ['pending', 'Pending'] } }).sort({ createdAt: -1 }).lean(),
            Booking.findOne({
                userId, itemType: 'car', rideRequestId: { $exists: true, $ne: '' },
                $or: [
                    { offerStatus: { $in: NEGOTIATION_STATUSES }, status: { $nin: ['Cancelled', 'Archived'] }, updatedAt: { $gte: liveNegotiationSince() } },
                    { status: { $in: OPEN_RIDE_BOOKING_STATUSES } }
                ]
            }).sort({ updatedAt: -1 }).lean(),
            // A car-hire request still being priced, or agreed and waiting for the customer to pay.
            Booking.findOne({
                userId, itemType: 'car', isOffer: true, ...noRideRequest,
                status: { $nin: ['Cancelled', 'Archived'] },
                $and: [{ $or: [
                    { offerStatus: { $in: ['Pending Partner', 'Pending Client'] } },
                    { offerStatus: 'Accepted', status: { $in: ['Accepted', 'Pending Escrow'] } }
                ] }]
            }).sort({ updatedAt: -1 }).lean()
        ]);
        const typeOf = (item) => item && (item.requestType || (item.itemId === 'package_delivery' ? 'delivery' : 'ride'));
        res.json({
            request: request ? { ...request, requestType: typeOf(request) } : null,
            booking: booking ? { ...booking, requestType: typeOf(booking) } : null,
            carHire: carHire || null
        });
    } catch (error) {
        console.error("Error loading active ride:", error);
        res.status(500).json({ message: "Could not load your active request." });
    }
});

router.get('/:id', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        const rideRequest = await RideRequest.findById(req.params.id);
        if (!rideRequest) return res.status(404).json({ message: "Ride request not found." });

        const ownsRequest = authUser._id.toString() === rideRequest.userId;
        const canManageRequests = ['driver', 'admin', 'superadmin'].includes(authUser.role);
        if (!ownsRequest && !canManageRequests) {
            return res.status(403).json({ message: "Forbidden. You cannot view this request." });
        }

        // Drivers see the request without the customer's or recipient's contact details.
        const isAdmin = ['admin', 'superadmin'].includes(authUser.role);
        res.status(200).json(ownsRequest || isAdmin ? rideRequest : requestForDrivers(rideRequest));
    } catch (error) {
        console.error("Error fetching ride request:", error);
        res.status(500).json({ message: "Error fetching ride request" });
    }
});

// 🟢 4. POST: Submit a Driver Bid / Counter-Offer on a RideRequest
router.post('/:id/driver-offers', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        if (authUser.role !== 'driver' && authUser.role !== 'admin') {
            return res.status(403).json({ message: "Forbidden. Only drivers can submit bids." });
        }

        const { fare, vehicleDetails } = req.body;
        if (!fare) {
            return res.status(400).json({ message: "Fare is required." });
        }

        const sanitizedFare = parseInt(String(fare).replace(/[^0-9]/g, ''), 10);
        if (isNaN(sanitizedFare) || sanitizedFare <= 0) {
            return res.status(400).json({ message: "Invalid fare amount." });
        }

        const rideRequest = await RideRequest.findById(req.params.id);
        if (!rideRequest) {
            return res.status(404).json({ message: "Ride request not found" });
        }

        if (rideRequest.status !== 'pending') {
            return res.status(400).json({ message: "Bids can only be submitted for pending ride requests." });
        }

        if (!requestTypeMatches(authUser, rideRequest)) {
            return res.status(403).json({ message: rideRequest.requestType === 'delivery'
                ? 'Package deliveries are handled by dispatch riders.'
                : 'Passenger rides are handled by drivers.' });
        }

        const driverId = authUser._id.toString();
        const driverBlockReason = await getDriverBidBlockReason(driverId, {
            excludeRideRequestId: rideRequest._id.toString()
        });
        if (driverBlockReason) {
            return res.status(409).json({ message: driverBlockReason });
        }
        const walletReason = authUser.role === 'driver' ? walletBlockReason(authUser, sanitizedFare) : null;
        if (walletReason) {
            return res.status(402).json({ code: 'LOW_WALLET_BALANCE', message: walletReason });
        }
        // Look up vehicle assigned to the driver
        const car = await Car.findOne({ driverId });
        // An Airgo-assigned car first, then the vehicle they registered at sign-up.
        const registered = car ? '' : await registeredVehicleDetails(authUser._id, rideRequest.requestType).catch(() => '');
        const resolvedVehicleDetails = car ? `${car.name} (${car.vehicleNumber || ''})` : (registered || vehicleDetails || 'Premium Vehicle');

        // Remove any existing bid by this driver
        rideRequest.driverOffers = rideRequest.driverOffers.filter(o => o.driverId !== driverId);
        const rating = await ratingSummary(authUser._id).catch(() => ({ average: null, count: 0 }));
        
        rideRequest.driverOffers.push({
            driverId,
            driverName: authUser.name,
            driverEmail: authUser.email,
            driverPhone: authUser.phoneNumber || authUser.phone || '',
            driverPhoto: authUser.profileImageUrl || '',
            driverRating: rating.average,
            driverRatingCount: rating.count,
            fare: sanitizedFare,
            vehicleDetails: resolvedVehicleDetails,
            vehicleImage: car ? (car.image || '') : '',
            vehicleType: car ? (car.type || '') : '',
            vehicleCapacity: car ? (car.capacity || '') : '',
            vehicleFeatures: car ? (car.features || '') : ''
        });

        await rideRequest.save();

        // Broadcast real-time websocket event to the client room
        const io = req.app.get('io');
        if (io) {
            io.to(`booking_${rideRequest._id}`).emit('new_driver_bid', {
                bookingId: rideRequest._id.toString(),
                driverOffers: rideRequest.driverOffers
            });
            console.log(`📡 WebSocket: New driver bid broadcast to booking_${rideRequest._id}`);
        }

        // FCM background push — wakes client if phone is asleep
        setImmediate(async () => {
            try {
                const rawPrice = parseInt(String(sanitizedFare).replace(/[^0-9]/g, ''), 10);
                await sendPushNotification(
                    rideRequest.userId,
                    rideRequest.requestType === 'delivery' ? '📦 New Rider Bid Received!' : '🚗 New Driver Bid Received!',
                    `A ${rideRequest.requestType === 'delivery' ? 'rider' : 'driver'} offered ₦${rawPrice.toLocaleString()}. Open the app to review.`,
                    { bookingId: rideRequest._id.toString(), requestType: rideRequest.requestType,
                        type: 'new_driver_bid', channelId: rideRequest.requestType === 'delivery' ? 'deliveries' : 'rides' }
                );
            } catch (e) { console.error('FCM bid push error:', e.message); }
        });

        res.status(200).json({ message: "Fare offer submitted successfully!", rideRequest });
    } catch (error) {
        console.error("Error submitting driver bid:", error);
        res.status(500).json({ message: "Server error submitting driver bid" });
    }
});

// Driver withdraws their own bid while the request is still open.
router.delete('/:id/driver-offers/me', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) return res.status(401).json({ message: 'Unauthorized. Token missing or invalid.' });
        if (authUser.role !== 'driver' && !['admin', 'superadmin'].includes(authUser.role)) {
            return res.status(403).json({ message: 'Only drivers can withdraw bids.' });
        }

        const rideRequest = await RideRequest.findById(req.params.id);
        if (!rideRequest) return res.status(404).json({ message: 'Ride request not found.' });
        if (rideRequest.status !== 'pending') return res.status(409).json({ message: 'This ride request is no longer open.' });

        const driverId = authUser._id.toString();
        const before = rideRequest.driverOffers.length;
        rideRequest.driverOffers = rideRequest.driverOffers.filter(offer => offer.driverId !== driverId);
        if (rideRequest.driverOffers.length === before) return res.status(404).json({ message: 'You do not have an active bid on this request.' });
        await rideRequest.save();

        const io = req.app.get('io');
        if (io) {
            io.to(`booking_${rideRequest._id}`).emit('new_driver_bid', {
                bookingId: rideRequest._id.toString(),
                driverOffers: rideRequest.driverOffers
            });
        }
        res.json({ message: 'Bid withdrawn successfully.', rideRequest });
    } catch (error) {
        res.status(500).json({ message: 'Could not withdraw the bid.', error: error.message });
    }
});

// 🟢 5. POST: Driver Accept Client Bid (Directly converts RideRequest to active Booking)
router.post('/:id/accept', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        if (authUser.role !== 'driver' && authUser.role !== 'admin') {
            return res.status(403).json({ message: "Forbidden. Only drivers can accept requests." });
        }

        const rideRequest = await RideRequest.findById(req.params.id);
        if (!rideRequest) {
            return res.status(404).json({ message: "Ride request not found." });
        }

        if (rideRequest.status !== 'pending') {
            return res.status(400).json({ message: "Ride request has already been claimed or cancelled." });
        }

        if (!requestTypeMatches(authUser, rideRequest)) {
            return res.status(403).json({ message: rideRequest.requestType === 'delivery'
                ? 'Package deliveries are handled by dispatch riders.'
                : 'Passenger rides are handled by drivers.' });
        }

        const driverId = authUser._id.toString();
        const driverBlockReason = await getDriverBidBlockReason(driverId, {
            excludeRideRequestId: rideRequest._id.toString()
        });
        if (driverBlockReason) {
            return res.status(409).json({ message: driverBlockReason });
        }
        const acceptFare = parseInt(String(rideRequest.offeredPrice || '').replace(/[^0-9]/g, ''), 10) || 0;
        const walletReason = authUser.role === 'driver' ? walletBlockReason(authUser, acceptFare) : null;
        if (walletReason) {
            return res.status(402).json({ code: 'LOW_WALLET_BALANCE', message: walletReason });
        }

        // Look up assigned vehicle and owner
        const car = await Car.findOne({ driverId });
        const partnerId = car ? car.partnerId : driverId;
        const vehicleNumber = car ? car.vehicleNumber : (authUser.vehicleNumber || 'ABJ-888-GW');

        const driverName = authUser.name;
        let partnerName = driverName;
        if (partnerId !== driverId) {
            const partnerUser = await User.findById(partnerId);
            if (partnerUser) {
                partnerName = partnerUser.name;
            }
        }

        // 1. Create a Booking document
        const fromShort = rideRequest.fromAddress.split(',')[0];
        const toShort = rideRequest.toAddress.split(',')[0];
        const grossPrice = parseFloat(rideRequest.offeredPrice.replace(/[^0-9.-]+/g,"")) || 0;
        
        const commissionAmount = Math.round(grossPrice * 0.11);
        const netPayout = grossPrice - commissionAmount;

        // A rider taking a delivery at the customer's price must create a delivery, not a taxi ride,
        // or the rider never gets the package and recipient details.
        const isDeliveryRequest = rideRequest.requestType === 'delivery';
        const newBooking = new Booking({
            userId: rideRequest.userId,
            itemId: isDeliveryRequest ? 'package_delivery' : 'taxi_ride',
            rideRequestId: rideRequest._id.toString(),
            ridePaymentMethod: rideRequest.paymentMethod || 'Cash',
            itemName: `${isDeliveryRequest ? 'Package Delivery' : 'Taxi Ride'}: ${fromShort} ➔ ${toShort}`,
            itemType: 'car',
            partnerId: partnerId,
            partnerName: partnerName,
            driverId: driverId,
            driverName: driverName,
            checkIn: rideRequest.checkIn,
            checkOut: rideRequest.checkOut,
            guests: 1,
            totalPrice: grossPrice.toLocaleString(),
            commissionAmount,
            netPayout,
            status: 'Accepted',
            clientName: rideRequest.clientName,
            clientEmail: rideRequest.clientEmail,
            clientPhone: rideRequest.clientPhone,
            deliveryAddress: `From: ${rideRequest.fromAddress} | To: ${rideRequest.toAddress} | Distance: ${rideRequest.distance} km`,
            pickupCoords: rideRequest.pickupCoords,
            dropoffCoords: rideRequest.dropoffCoords,
            vehicleNumber,
            rentalType: 'Chauffeur Driven',
            fuelPlan: 'Self Fueling',
            travelScope: rideRequest.travelScope,
            city: rideRequest.city || '',
            isOffer: false,
            offerStatus: 'None'
        });

        // Airgo welcome offer: the customer's first rides/deliveries cost less; Airgo pays the driver the difference.
        await attachWelcomeOffer(newBooking, { deviceId: await promoDeviceOf(rideRequest._id) });
        const savedBooking = await newBooking.save();

        // 2. Update RideRequest status
        rideRequest.status = 'accepted';
        await rideRequest.save();

        // 3. Broadcast WebSocket events
        const io = req.app.get('io');
        if (io) {
            // Broadcast the accepted ride immediately; payment is collected after completion.
            io.to(`booking_${rideRequest._id}`).emit('booking_updated', {
                _id: rideRequest._id.toString(),
                status: 'Accepted',
                offerStatus: 'Accepted',
                booking: savedBooking
            });
            // Send booking_claimed to remove it from other drivers' screens
            io.to('drivers_room').emit('booking_claimed', { bookingId: rideRequest._id.toString() });
            console.log(`📡 WebSocket: RideRequest accepted and converted. Broadcasted notifications.`);
        }

        // FCM background push to client — phone may be sleeping
        setImmediate(async () => {
            try {
                const rawPrice = parseFloat((rideRequest.offeredPrice || '').replace(/[^0-9.-]+/g, '')) || 0;
                await sendPushNotification(
                    rideRequest.userId,
                    '✅ Driver Accepted Your Ride!',
                    `Your driver is on the way. Your ₦${rawPrice.toLocaleString()} fare is due after the trip.`,
                    { bookingId: savedBooking._id.toString(), type: 'driver_accepted', click_action: '/dashboard' }
                );
            } catch (e) { console.error('FCM accept push error:', e.message); }
        });

        res.status(200).json({
            message: "Ride request accepted and booking created successfully!",
            booking: savedBooking
        });
    } catch (error) {
        console.error("Error accepting ride request:", error);
        res.status(500).json({ message: "Server error accepting ride request" });
    }
});

// 🟢 6. PUT: Client Accept Driver Offer / Submit Counter (Converts RideRequest to Booking)
router.put('/:id/select-driver', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        const rideRequest = await RideRequest.findById(req.params.id);
        if (!rideRequest) {
            return res.status(404).json({ message: "Ride request not found." });
        }

        const isClient = authUser._id.toString() === rideRequest.userId;
        const isAdmin = (['admin', 'superadmin'].includes(authUser.role));
        if (!isClient && !isAdmin) {
            return res.status(403).json({ message: "Forbidden. Only the requesting client can select the driver." });
        }

        const { driverId, counterFare } = req.body;
        if (!driverId) {
            return res.status(400).json({ message: "Driver ID is required." });
        }

        const clientBlockReason = await getClientBidBlockReason(rideRequest.userId, {
            excludeRideRequestId: rideRequest._id.toString()
        });
        if (clientBlockReason) {
            return res.status(409).json({ message: clientBlockReason });
        }

        const selectedOffer = rideRequest.driverOffers.find(o => o.driverId === driverId);
        if (!selectedOffer && !counterFare) {
            return res.status(404).json({ message: "Selected driver offer not found." });
        }

        // Look up driver User record
        const driverUser = await User.findById(driverId);
        const driverName = driverUser ? driverUser.name : (selectedOffer ? selectedOffer.driverName : 'Driver');

        // Look up assigned vehicle and owner
        const car = await Car.findOne({ driverId });
        const partnerId = car ? car.partnerId : driverId;
        let partnerName = driverName;
        if (partnerId !== driverId) {
            const partnerUser = await User.findById(partnerId);
            if (partnerUser) {
                partnerName = partnerUser.name;
            }
        }

        // 1. Create a Booking document
        const fromShort = rideRequest.fromAddress.split(',')[0];
        const toShort = rideRequest.toAddress.split(',')[0];
        
        let grossPrice;
        let isOffer = false;
        let offerStatus = 'None';
        
        if (counterFare) {
            const sanitizedCounterFare = parseInt(String(counterFare).replace(/[^0-9]/g, ''), 10);
            if (isNaN(sanitizedCounterFare) || sanitizedCounterFare <= 0) {
                return res.status(400).json({ message: "Invalid counter fare offer." });
            }
            grossPrice = sanitizedCounterFare;
            isOffer = true;
            offerStatus = 'Pending Partner';
        } else {
            // Direct accept — client accepted the driver's quoted fare.
            // Set offerStatus = 'Accepted' in the DB so the dashboard's
            // fetchMyBookings reads the correct state and shows the Paystack
            // payment button immediately (previously left as 'None', which
            // caused the Paystack button to stay hidden after re-fetch).
            grossPrice = selectedOffer.fare;
            isOffer = true;
            offerStatus = 'Accepted';
        }
        
        const commissionAmount = Math.round(grossPrice * 0.11);
        const netPayout = grossPrice - commissionAmount;

        const isDelivery = rideRequest.requestType === 'delivery';
        const newBooking = new Booking({
            userId: rideRequest.userId,
            itemId: isDelivery ? 'package_delivery' : 'taxi_ride',
            rideRequestId: rideRequest._id.toString(),
            itemName: `${isDelivery ? 'Package Delivery' : 'Taxi Ride'}: ${fromShort} ➔ ${toShort}`,
            itemType: 'car',
            partnerId: partnerId,
            partnerName: partnerName,
            driverId: driverId,
            driverName: driverName,
            checkIn: rideRequest.checkIn,
            checkOut: rideRequest.checkOut,
            guests: 1,
            totalPrice: grossPrice.toLocaleString(),
            commissionAmount,
            netPayout,
            status: counterFare ? 'Pending Escrow' : 'Accepted',
            clientName: rideRequest.clientName,
            clientEmail: rideRequest.clientEmail,
            clientPhone: rideRequest.clientPhone,
            deliveryAddress: `From: ${rideRequest.fromAddress} | To: ${rideRequest.toAddress} | Distance: ${rideRequest.distance} km`,
            pickupCoords: rideRequest.pickupCoords,
            dropoffCoords: rideRequest.dropoffCoords,
            vehicleNumber: selectedOffer ? (selectedOffer.vehicleDetails || 'ABJ-888-GW') : 'ABJ-888-GW',
            rentalType: 'Chauffeur Driven',
            fuelPlan: 'Self Fueling',
            travelScope: rideRequest.travelScope,
            city: rideRequest.city || '',
            isOffer,
            offerStatus,
            // Picking a bid with a different price is the customer's first counter-offer.
            clientCounterCount: counterFare ? 1 : 0,
            negotiationUpdatedAt: new Date()
        });

        // Airgo welcome offer: the customer's first rides/deliveries cost less; Airgo pays the driver the difference.
        await attachWelcomeOffer(newBooking, { deviceId: await promoDeviceOf(rideRequest._id) });
        const savedBooking = await newBooking.save();

        // 2. Update RideRequest status
        rideRequest.status = 'accepted';
        await rideRequest.save();

        // 3. Broadcast WebSocket events
        // ─────────────────────────────────────────────────────────────────────
        // FIX: The emitted status must always reflect the REAL DB state so the
        // UI renders the correct screens.
        //
        // • Direct select (no counter)  → status='Accepted', offerStatus='Accepted'
        //   The driver can proceed immediately; payment is due after completion.
        //
        // • Counter-offer path          → status='Pending Escrow', offerStatus='Pending Partner'
        //   Both parties must agree on the fare before dispatch begins.
        // ─────────────────────────────────────────────────────────────────────
        const io = req.app.get('io');
        const broadcastOfferStatus = counterFare ? 'Pending Partner' : 'Accepted';
        if (io) {
            io.to(`booking_${rideRequest._id}`).emit('booking_updated', {
                _id: rideRequest._id.toString(),
                status: counterFare ? 'Pending Escrow' : 'Accepted',
                offerStatus: broadcastOfferStatus,
                booking: savedBooking
            });
            if (savedBooking.partnerId) {
                io.to(`partner_${savedBooking.partnerId}`).emit('booking_updated', savedBooking);
            }
            if (savedBooking.driverId) {
                io.to(savedBooking.driverId).emit('booking_updated', savedBooking);
            }
            io.to('drivers_room').emit('booking_claimed', { bookingId: rideRequest._id.toString() });
            console.log(`📡 WebSocket: Driver offer selected by client. Status=${broadcastOfferStatus}. Broadcasted notifications.`);
        }

        // FCM background push — wakes driver's sleeping device
        setImmediate(async () => {
            try {
                if (counterFare) {
                    // Client sent a counter-offer; notify driver to review it
                    const rawCounter = parseInt(String(counterFare).replace(/[^0-9]/g, ''), 10);
                    await sendPushNotification(
                        driverId,
                        '💬 Counter-Offer From Passenger!',
                        `The passenger countered at ₦${rawCounter.toLocaleString()}. Open the app to accept, reject, or counter.`,
                        { bookingId: savedBooking._id.toString(), type: 'client_counter', click_action: '/driver' }
                    );
                } else {
                    // Client accepted the driver's price directly
                    const rawPrice = parseFloat((rideRequest.offeredPrice || '').replace(/[^0-9.-]+/g, '')) || 0;
                    await sendPushNotification(
                        driverId,
                        '🎉 Passenger Selected You!',
                        `Your fare of ₦${rawPrice.toLocaleString()} was accepted. Proceed to pickup; payment is due after the trip.`,
                        { bookingId: savedBooking._id.toString(), type: 'driver_selected', click_action: '/driver' }
                    );
                }
            } catch (e) { console.error('FCM select-driver push error:', e.message); }
        });

        res.status(200).json({
            message: "Driver bid accepted and booking created successfully!",
            booking: savedBooking
        });
    } catch (error) {
        console.error("Error accepting driver bid:", error);
        res.status(500).json({ message: "Server error accepting driver bid" });
    }
});

// 🟢 7. PUT: Cancel a RideRequest
router.put('/:id/cancel', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        const rideRequest = await RideRequest.findById(req.params.id);
        if (!rideRequest) {
            return res.status(404).json({ message: "Ride request not found." });
        }

        const isClient = authUser._id.toString() === rideRequest.userId;
        const isAdmin = (['admin', 'superadmin'].includes(authUser.role));
        if (!isClient && !isAdmin) {
            return res.status(403).json({ message: "Forbidden. Only the client can cancel the request." });
        }

        // Once the trip is under way (or done) it can no longer be cancelled from here.
        const underway = await Booking.exists({
            rideRequestId: rideRequest._id.toString(),
            $or: [{ tripStartedAt: { $exists: true, $ne: null } }, { status: { $in: ['Trip Start Pending', 'Trip Started', 'Trip End Pending', 'Trip Ended', 'Completed'] } }]
        });
        if (underway) {
            return res.status(409).json({ code: 'TRIP_UNDERWAY', message: "This trip has already started, so it can't be cancelled." });
        }

        rideRequest.status = 'cancelled';
        await rideRequest.save();

        // Find associated pending bookings. Fallback to userId & checkIn if rideRequestId is missing on older bookings.
        const activeBookings = await Booking.find({
            $or: [
                { rideRequestId: rideRequest._id.toString() },
                { userId: rideRequest.userId, checkIn: rideRequest.checkIn }
            ],
            status: { $in: ['Pending Escrow', 'Accepted'] }
        });

        const io = req.app.get('io');
        
        for (let b of activeBookings) {
            b.status = 'Cancelled';
            b.offerStatus = 'Rejected';
            b.cancelledBy = isClient ? 'client' : 'admin';
            b.cancelledAt = new Date();
            await b.save();
            if (io) {
                io.to('drivers_room').emit('booking_cancelled', { bookingId: b._id.toString() });
                io.to(`booking_${b._id}`).emit('booking_cancelled', { bookingId: b._id.toString() });
            }
        }

        // Notify drivers to clear it from dashboard
        if (io) {
            io.to('drivers_room').emit('booking_claimed', { bookingId: rideRequest._id.toString() });
        }

        res.status(200).json({ message: "Ride request cancelled successfully.", rideRequest });
    } catch (error) {
        console.error("Error cancelling ride request:", error);
        res.status(500).json({ message: "Server error cancelling ride request" });
    }
});

const autoCancelPendingRideRequests = async () => {
    try {
        // A driver's or rider's price the customer has not answered in 10 minutes (a car-hire
        // owner's price: 1 hour) is cancelled.
        const unanswered = await Booking.find(expiredCustomerReplyQuery()).limit(100);
        for (const booking of unanswered) {
            booking.offerStatus = 'Rejected';
            booking.status = 'Cancelled';
            booking.cancelledBy = 'system';
            booking.cancelledAt = new Date();
            const saved = await booking.save().then(() => true).catch(err => {
                console.error(`Could not expire unanswered offer ${booking._id}:`, err.message);
                return false;
            });
            if (!saved) continue;
            if (ioInstance) ioInstance.to(`booking_${booking._id}`).emit('booking_cancelled', { bookingId: booking._id.toString() });
            if (isCarHireNegotiation(booking)) {
                await require('./booking').releaseInventory(booking).catch(() => undefined);
                sendPushNotification(String(booking.partnerId), 'Hire request expired', `The customer did not answer your price for ${booking.itemName || 'your car'} within 1 hour, so the request was closed.`, {
                    bookingId: String(booking._id), type: 'offer_expired', targetApp: 'vehicle', click_action: '/car-hire'
                }).catch(() => undefined);
                sendPushNotification(String(booking.userId), 'Car hire request closed', `You did not answer the owner's price for ${booking.itemName || 'the car'} within 1 hour, so the request was closed. Send a new request to try again.`, {
                    bookingId: String(booking._id), type: 'hire_expired', targetApp: 'client'
                }).catch(() => undefined);
                continue;
            }
            const isDelivery = booking.itemId === 'package_delivery';
            sendPushNotification(String(booking.driverId || booking.partnerId), 'Offer cancelled', `The customer did not answer your ${isDelivery ? 'delivery' : 'ride'} price within 10 minutes, so it was cancelled. You can take new requests.`, {
                bookingId: String(booking._id), type: 'offer_expired', targetApp: 'vehicle', click_action: '/driver'
            }).catch(() => undefined);
            sendPushNotification(String(booking.userId), 'Offer expired', `You did not answer ${booking.driverName ? `${booking.driverName}'s` : 'the'} price within 10 minutes, so it was cancelled. Request again to get new prices.`, {
                bookingId: String(booking._id), type: 'offer_expired', requestType: isDelivery ? 'delivery' : 'ride', targetApp: 'client'
            }).catch(() => undefined);
        }

        // Bids on open requests that the customer has not picked within 10 minutes drop off.
        await RideRequest.updateMany(
            { status: { $in: ['pending', 'Pending'] }, 'driverOffers.createdAt': { $lt: new Date(Date.now() - CUSTOMER_REPLY_WINDOW_MS) } },
            { $pull: { driverOffers: { createdAt: { $lt: new Date(Date.now() - CUSTOMER_REPLY_WINDOW_MS) } } } }
        ).catch(err => console.error('Could not expire old bids:', err.message));

        // Price negotiations nobody answered: cancel them so they stop blocking new requests.
        const staleNegotiations = await Booking.find({
            itemType: 'car', rideRequestId: { $exists: true, $ne: '' },
            offerStatus: { $in: NEGOTIATION_STATUSES }, status: { $nin: ['Cancelled', 'Archived'] },
            updatedAt: { $lt: new Date(Date.now() - NEGOTIATION_TTL_MS) }
        }).limit(100);
        for (const booking of staleNegotiations) {
            booking.offerStatus = 'Rejected';
            booking.status = 'Cancelled';
            booking.cancelledBy = 'system';
            booking.cancelledAt = new Date();
            await booking.save().catch(err => console.error(`Could not expire negotiation ${booking._id}:`, err.message));
            if (ioInstance) ioInstance.to(`booking_${booking._id}`).emit('booking_cancelled', { bookingId: booking._id.toString() });
        }

        const twentyMinutesAgo = new Date(Date.now() - 20 * 60 * 1000);
        const expiredRequests = await RideRequest.find({
            status: { $in: ['pending', 'Pending'] },
            createdAt: { $lt: twentyMinutesAgo }
        });

        if (expiredRequests.length > 0) {
            console.log(`⏰ Found ${expiredRequests.length} expired pending ride requests to auto-cancel.`);
            for (let request of expiredRequests) {
                try {
                    request.status = 'cancelled';
                    await request.save();
                    
                    if (ioInstance) {
                        ioInstance.to('drivers_room').emit('booking_claimed', { bookingId: request._id.toString() });
                    }

                    console.log(`❌ Auto-cancelled expired ride request ${request._id}`);
                } catch (err) {
                    console.error(`Error auto-cancelling expired ride request ${request._id}:`, err);
                }
            }
        }
    } catch (error) {
        console.error("Error running auto-cancellation for ride requests:", error);
    }
};

setInterval(autoCancelPendingRideRequests, 60 * 1000);

router.setIo = (io) => {
    ioInstance = io;
};

module.exports = router;
