const jwt = require('jsonwebtoken');
const User = require('../models/user');
const { getJwtSecret } = require('./jwtSecret');

async function bookingAccess(req, booking) {
    const bearer = req.headers.authorization;
    if (!bearer?.startsWith('Bearer ')) return null;
    try {
        const decoded = jwt.verify(bearer.slice(7), getJwtSecret());
        if (decoded.purpose === 'booking-access' && decoded.bookingId === String(booking._id)) {
            return { scope: 'booking' };
        }
        if (decoded.userId) {
            const user = await User.findById(decoded.userId).select('-password');
            if (user && (String(user._id) === booking.userId || ['admin', 'superadmin'].includes(user.role))) {
                return { scope: 'user', user };
            }
        }
    } catch (_error) {
        return null;
    }
    return null;
}

module.exports = { bookingAccess };
