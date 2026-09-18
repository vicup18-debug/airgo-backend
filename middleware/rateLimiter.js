const rateLimit = require('express-rate-limit');

// Applies to /login — keyed by IP + email so one IP can't lock out other users,
// but also can't hammer a single account from rotating IPs unnoticed.
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 min
    max: 10,
    keyGenerator: (req) => `${req.ip}:${(req.body?.email || '').toLowerCase()}`,
    message: { message: "Too many login attempts. Please try again in 15 minutes." },
    standardHeaders: true,
    legacyHeaders: false,
});

// Applies to /register — prevents mass account creation / email-bombing via signup
const registerLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, // 1 hour
    max: 5,
    keyGenerator: (req) => req.ip,
    message: { message: "Too many accounts created from this location. Try again later." },
    standardHeaders: true,
    legacyHeaders: false,
});

// Applies to /forgot-password and /resend-verification — prevents email-bombing a target inbox
const emailActionLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 min
    max: 3,
    keyGenerator: (req) => `${req.ip}:${(req.body?.email || '').toLowerCase()}`,
    message: { message: "Too many requests. Please try again in 15 minutes." },
    standardHeaders: true,
    legacyHeaders: false,
});

// Applies to /resolve-bank-account — public endpoint, but each call costs a
// Paystack API request, so cap it by IP to prevent abuse.
const bankResolveLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 min
    max: 20,
    keyGenerator: (req) => req.ip,
    message: { message: "Too many requests. Please try again shortly." },
    standardHeaders: true,
    legacyHeaders: false,
});

module.exports = { loginLimiter, registerLimiter, emailActionLimiter, bankResolveLimiter };