const jwt = require('jsonwebtoken');
const User = require('../models/user');

const authMiddleware = async (req, res, next) => {
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return res.status(401).json({ error: 'Unauthorized. Token missing or invalid format.' });
        }

        const token = authHeader.split(' ')[1];
        if (!token) {
            return res.status(401).json({ error: 'Unauthorized. Token not found.' });
        }

        const decoded = jwt.verify(token, process.env.JWT_SECRET || 'airgo_secret_key');
        if (!decoded || !decoded.userId) {
            return res.status(401).json({ error: 'Unauthorized. Invalid token.' });
        }

        const user = await User.findById(decoded.userId).select('-password');
        if (!user) {
            return res.status(401).json({ error: 'Unauthorized. User not found.' });
        }

        req.user = user;
        next();
    } catch (error) {
        console.error('Auth middleware error:', error);
        return res.status(401).json({ error: 'Unauthorized. Token verification failed.' });
    }
};

const superadminMiddleware = async (req, res, next) => {
    try {
        if (!req.user) {
            return res.status(401).json({ error: 'Unauthorized.' });
        }
        if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
            return res.status(403).json({ error: 'Forbidden. Superadmin access required.' });
        }
        next();
    } catch (error) {
        return res.status(500).json({ error: 'Server error checking superadmin access.' });
    }
};

const hotelPartnerMiddleware = async (req, res, next) => {
    try {
        const user = req.user;
        if (!user) {
            return res.status(401).json({ error: 'Unauthorized.' });
        }
        if (user.role !== 'partner' || !['hotel', 'apartment'].includes(user.partnerType)) {
            return res.status(403).json({ error: 'This account is not authorized for the hotel partner app.' });
        }
        if (user.isActive === false || user.isDeleted === true) {
            return res.status(403).json({ error: 'This partner account is not active.' });
        }
        if (user.isApproved !== true) {
            return res.status(403).json({ error: 'This partner account is awaiting approval.' });
        }
        if (process.env.BYPASS_EMAIL_VERIFICATION !== 'true' && user.isEmailVerified !== true) {
            return res.status(403).json({ error: 'Verify your email address before using the hotel partner app.' });
        }
        next();
    } catch (error) {
        return res.status(500).json({ error: 'Server error checking hotel partner access.' });
    }
};

const hotelPartnerOrAdminMiddleware = async (req, res, next) => {
    if (req.user && ['admin', 'superadmin'].includes(req.user.role)) return next();
    return hotelPartnerMiddleware(req, res, next);
};

const accountOwnerOrAdminMiddleware = async (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Unauthorized.' });
    const isAdmin = ['admin', 'superadmin'].includes(req.user.role);
    if (!isAdmin && String(req.user._id) !== String(req.params.id)) {
        return res.status(403).json({ error: 'You can only access your own account.' });
    }
    next();
};

module.exports = {
    authMiddleware,
    superadminMiddleware,
    hotelPartnerMiddleware,
    hotelPartnerOrAdminMiddleware,
    accountOwnerOrAdminMiddleware
};
