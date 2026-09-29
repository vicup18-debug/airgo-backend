/**
 * Single source of the JWT signing secret.
 *
 * There is deliberately no built-in default in production: a hard-coded fallback
 * (previously 'airgo_secret_key') would let anyone who reads the code forge logins
 * whenever JWT_SECRET is missing from the environment.
 */
const LOCAL_ONLY_SECRET = 'airgo-local-development-only-secret';

function getJwtSecret() {
    const secret = (process.env.JWT_SECRET || '').trim();
    if (secret) return secret;
    if (['development', 'test'].includes(process.env.NODE_ENV)) return LOCAL_ONLY_SECRET;
    throw new Error('JWT_SECRET is not set. Set it in the environment; the server will not use a default key.');
}

/** Called once at startup so a missing secret stops the deploy instead of failing every login later. */
function assertJwtSecretConfigured() {
    getJwtSecret();
}

module.exports = { getJwtSecret, assertJwtSecretConfigured };
