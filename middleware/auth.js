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

module.exports = { authMiddleware, superadminMiddleware };
