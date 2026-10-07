const jwt = require('jsonwebtoken');
const User = require('../models/user');
const { compatibleRole, membershipsForUser, normalizeApp } = require('../services/appAccess');
const { getJwtSecret } = require('../utils/jwtSecret');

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

        const decoded = jwt.verify(token, getJwtSecret());
        if (!decoded || !decoded.userId) {
            return res.status(401).json({ error: 'Unauthorized. Invalid token.' });
        }

        const userDocument = await User.findById(decoded.userId).select('-password');
        if (!userDocument) {
            return res.status(401).json({ error: 'Unauthorized. User not found.' });
        }

        const identity = userDocument.toObject();
        const authApp = normalizeApp(decoded.app);
        // Admin accounts may not use the customer app (this also ends sessions signed in before the rule).
        if (authApp === 'client' && ['admin', 'superadmin'].includes(identity.role)) {
            return res.status(403).json({ code: 'ADMIN_ACCOUNT', error: 'Airgo admin accounts cannot use the customer app.', message: 'Airgo admin accounts cannot use the customer app.' });
        }
        const memberships = await membershipsForUser(identity, authApp || undefined);
        const appMembership = authApp
            ? memberships.find(item => item.app === authApp && item.status === 'approved') ||
                memberships.find(item => item.app === authApp) || null
            : null;
        const effective = appMembership ? compatibleRole(appMembership, identity) : null;

        req.identity = identity;
        req.identityRole = identity.role;
        req.authApp = authApp;
        req.appMemberships = memberships;
        req.appMembership = appMembership;
        req.user = effective ? { ...identity, ...effective } : identity;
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
        if (req.identityRole !== 'admin' && req.identityRole !== 'superadmin' &&
            req.user.role !== 'admin' && req.user.role !== 'superadmin') {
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
        const propertyMemberships = req.appMemberships?.filter(item =>
            item.app === 'property' &&
            ['property-owner', 'property-manager', 'property-staff'].includes(item.role)
        ) || [];
        const membership = propertyMemberships.find(item => item.status === 'approved') || propertyMemberships[0];
        const legacyAccess = user.role === 'partner' && ['hotel', 'apartment'].includes(user.partnerType);
        if (!membership && !legacyAccess) {
            return res.status(403).json({ error: 'This account is not authorized for the hotel partner app.' });
        }
        if (user.isActive === false || user.isDeleted === true) {
            return res.status(403).json({ error: 'This partner account is not active.' });
        }
        if (membership && !['approved', 'pending'].includes(membership.status)) {
            return res.status(403).json({ error: 'This property membership is ' + membership.status + '.' });
        }
        req.appMembership = membership || null;
        if (process.env.BYPASS_EMAIL_VERIFICATION !== 'true' && user.isEmailVerified !== true) {
            return res.status(403).json({ error: 'Verify your email address before using the hotel partner app.' });
        }
        next();
    } catch (error) {
        return res.status(500).json({ error: 'Server error checking hotel partner access.' });
    }
};

const hotelPartnerOrAdminMiddleware = async (req, res, next) => {
    if (req.user && ['admin', 'superadmin'].includes(req.identityRole || req.user.role)) return next();
    return hotelPartnerMiddleware(req, res, next);
};

const accountOwnerOrAdminMiddleware = async (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Unauthorized.' });
    const isAdmin = ['admin', 'superadmin'].includes(req.identityRole || req.user.role);
    if (!isAdmin && String(req.user._id) !== String(req.params.id)) {
        return res.status(403).json({ error: 'You can only access your own account.' });
    }
    next();
};

const requireAppAccess = (app, roles = [], options = {}) => async (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Unauthorized.' });
    if (['admin', 'superadmin'].includes(req.identityRole || req.user.role)) return next();
    if (req.user.isActive === false || req.user.isDeleted === true) {
        return res.status(403).json({ error: 'This Airgo account is not active.' });
    }
    const matchingMemberships = req.appMemberships?.filter(item =>
        item.app === app && (!roles.length || roles.includes(item.role))
    ) || [];
    const membership = matchingMemberships.find(item => item.status === 'approved') || matchingMemberships[0];
    if (!membership) {
        return res.status(403).json({
            code: 'APP_ACCESS_REQUIRED',
            error: `This account is not enrolled in the ${app} app.`
        });
    }
    const allowedStatuses = options.allowPending ? ['approved', 'pending'] : ['approved'];
    if (!allowedStatuses.includes(membership.status)) {
        return res.status(403).json({
            code: `APP_ACCESS_${String(membership.status).toUpperCase()}`,
            error: `Your ${app} app access is ${membership.status}.`
        });
    }
    req.appMembership = membership;
    next();
};

module.exports = {
    authMiddleware,
    superadminMiddleware,
    hotelPartnerMiddleware,
    hotelPartnerOrAdminMiddleware,
    accountOwnerOrAdminMiddleware,
    requireAppAccess
};
