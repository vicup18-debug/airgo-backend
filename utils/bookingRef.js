const crypto = require('crypto');

// Short booking reference a guest can read out at a hotel front desk, e.g. "AG-7K3P9Q".
// No 0/O or 1/I, so it can't be misread. 32^6 ≈ 1 billion combinations.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateBookingRef() {
    const bytes = crypto.randomBytes(6);
    let code = '';
    for (const byte of bytes) code += ALPHABET[byte % ALPHABET.length];
    return `AG-${code}`;
}

/** The reference shown for a booking. Bookings made before references existed show the first 12 characters of their id. */
function bookingReference(booking) {
    if (!booking) return '';
    if (booking.bookingRef) return booking.bookingRef;
    return String(booking._id || booking.id || '').slice(0, 12).toUpperCase();
}

/** Upper case, letters and digits only: "ag 7k3p-9q" → "AG7K3P9Q". */
function normalizeReference(value) {
    return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

module.exports = { ALPHABET, generateBookingRef, bookingReference, normalizeReference };
