const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { getJwtSecret } = require('../utils/jwtSecret');
const User = require('../models/user');
const Booking = require('../models/booking');
const RideRequest = require('../models/rideRequest');
const AppMembership = require('../models/appMembership');

/**
 * Who may listen to which live-update (Socket.IO) room.
 *
 * Apps identify themselves by sending their login token when connecting:
 *     io(url, { auth: { token } })
 * Identified sockets can only join their own personal room, rooms of bookings/ride requests
 * they take part in, and the drivers channel if they are a driver.
 *
 * Existing apps do not send a token yet, so unidentified sockets keep the old behaviour until
 * SOCKET_AUTH_REQUIRED=true is set. Once every app sends its token, turn that on to close the
 * rooms completely.
 */
const ADMIN_ROLES = ['admin', 'superadmin'];
const DRIVER_ROLES = ['driver', 'dispatcher', 'partner'];
const authRequired = () => process.env.SOCKET_AUTH_REQUIRED === 'true';

function tokenFrom(socket) {
    const handshake = socket.handshake || {};
    const bearer = String(handshake.headers?.authorization || '').replace(/^Bearer\s+/i, '');
    return handshake.auth?.token || handshake.query?.token || bearer || '';
}

/** Socket.IO middleware: identifies the user when the app sends its login token. */
function identifySocket(socket, next) {
    const token = tokenFrom(socket);
    if (token) {
        try {
            const decoded = jwt.verify(token, getJwtSecret());
            if (!decoded?.userId) return next(new Error('Invalid token'));
            socket.data.userId = String(decoded.userId);
        } catch {
            return next(new Error('Invalid token'));
        }
    } else if (authRequired()) {
        return next(new Error('Authentication required'));
    }
    return next();
}

async function socketUser(socket) {
    if (!socket.data.userId) return null;
    if (socket.data.user === undefined) {
        socket.data.user = await User.findById(socket.data.userId).select('role').lean() || null;
    }
    return socket.data.user;
}

const isAdmin = (user) => Boolean(user && ADMIN_ROLES.includes(user.role));
const legacyAllowed = (socket) => !socket.data.userId && !authRequired();

/** Personal rooms (user, driver, partner) are named after the account id. */
async function canJoinPersonalRoom(socket, id) {
    if (!id) return false;
    if (legacyAllowed(socket)) return true;
    if (!socket.data.userId) return false;
    if (String(id) === socket.data.userId) return true;
    return isAdmin(await socketUser(socket));
}

/** Booking, ride-request and chat rooms: the customer, the assigned driver/partner, a bidding driver, or an admin. */
async function canJoinBookingRoom(socket, id) {
    if (!id) return false;
    if (legacyAllowed(socket)) return true;
    if (!socket.data.userId) return false;
    if (isAdmin(await socketUser(socket))) return true;
    if (!mongoose.isValidObjectId(id)) return false;
    const me = socket.data.userId;
    const booking = await Booking.findById(id).select('userId driverId partnerId').lean().catch(() => null);
    if (booking) return [booking.userId, booking.driverId, booking.partnerId].filter(Boolean).map(String).includes(me);
    const request = await RideRequest.findById(id).select('userId driverOffers.driverId').lean().catch(() => null);
    if (request) return String(request.userId) === me || (request.driverOffers || []).some((offer) => String(offer.driverId) === me);
    return false;
}

/** The drivers channel carries new trip requests, so only drivers (or admins) may listen. */
async function canJoinDrivers(socket) {
    if (legacyAllowed(socket)) return true;
    const user = await socketUser(socket);
    if (!user) return false;
    if (isAdmin(user) || DRIVER_ROLES.includes(user.role)) return true;
    return Boolean(await AppMembership.exists({
        userId: socket.data.userId, app: 'vehicle', role: { $in: ['driver', 'dispatcher'] }, status: 'approved',
    }).catch(() => null));
}

/**
 * What drivers see about a trip request they have not been assigned: enough to decide whether to
 * bid, without the customer's email, phone number or full name.
 */
function requestForDrivers(doc) {
    const plain = doc && typeof doc.toObject === 'function' ? doc.toObject() : { ...(doc || {}) };
    delete plain.clientEmail;
    delete plain.clientPhone;
    delete plain.userId;
    // Riders only get the recipient's name and phone once their delivery is confirmed (see driver /trips/active).
    if (plain.deliveryDetails) {
        plain.deliveryDetails = { ...plain.deliveryDetails };
        delete plain.deliveryDetails.recipientName;
        delete plain.deliveryDetails.recipientPhone;
    }
    if (plain.clientName) {
        const [first, last] = String(plain.clientName).trim().split(/\s+/);
        plain.clientName = last ? `${first} ${last.charAt(0)}.` : first;
    }
    return plain;
}

module.exports = { identifySocket, canJoinPersonalRoom, canJoinBookingRoom, canJoinDrivers, requestForDrivers };
