const { RtcRole, RtcTokenBuilder } = require('agora-token');

// How long a call rings before it counts as missed.
const RING_TIMEOUT_MS = 45 * 1000;
// Agora tokens last long enough for any trip call.
const CALL_TOKEN_SECONDS = 2 * 60 * 60;
// The caller always joins as uid 1 and the person answering as uid 2 (each call has its own channel).
const CALLER_UID = 1;
const CALLEE_UID = 2;
// No calls on bookings that are over.
const CLOSED_BOOKING_STATUSES = ['Cancelled', 'Archived', 'Completed & Disbursed'];
const OPEN_CALL_STATUSES = ['ringing', 'active'];

const agoraConfigured = () => Boolean(process.env.AGORA_APP_ID && process.env.AGORA_APP_CERTIFICATE);

/**
 * Who the user is talking to on this booking. The customer reaches the driver (or the partner when no
 * driver is assigned); the driver or partner reaches the customer. Anyone else gets null.
 */
function callParties(booking, userId) {
    if (!booking || !userId) return null;
    const me = String(userId);
    const customer = booking.userId ? String(booking.userId) : '';
    const provider = String(booking.driverId || booking.partnerId || '');
    if (me === customer) {
        if (!provider || provider === me) return null;
        return { role: 'client', myApp: 'client', otherId: provider, otherApp: 'vehicle' };
    }
    if (me === String(booking.driverId || '') || me === String(booking.partnerId || '')) {
        if (!customer || customer === me) return null;
        return { role: 'provider', myApp: 'vehicle', otherId: customer, otherApp: 'client' };
    }
    return null;
}

function bookingAllowsCalls(booking) {
    if (!booking) return false;
    if (CLOSED_BOOKING_STATUSES.includes(booking.status)) return false;
    if (booking.offerStatus === 'Rejected') return false;
    return true;
}

function ringExpired(call, now = new Date()) {
    if (!call || call.status !== 'ringing') return false;
    return now.getTime() - new Date(call.createdAt).getTime() > RING_TIMEOUT_MS;
}

function rtcToken(channel, uid) {
    if (!agoraConfigured()) return null;
    return RtcTokenBuilder.buildTokenWithUid(
        process.env.AGORA_APP_ID,
        process.env.AGORA_APP_CERTIFICATE,
        channel,
        uid,
        RtcRole.PUBLISHER,
        CALL_TOKEN_SECONDS,
        CALL_TOKEN_SECONDS
    );
}

/** What the apps need to join the voice channel. */
function joinDetails(call, uid) {
    return { appId: process.env.AGORA_APP_ID, channel: call.channel, uid, token: rtcToken(call.channel, uid) };
}

/** The call as one participant sees it. */
function publicCall(call, viewerId) {
    const isCaller = String(call.callerId) === String(viewerId);
    return {
        id: String(call._id),
        bookingId: call.bookingId,
        status: call.status,
        isCaller,
        otherName: (isCaller ? call.calleeName : call.callerName) || (isCaller ? 'Airgo user' : 'Airgo caller'),
        createdAt: call.createdAt,
        answeredAt: call.answeredAt || null,
        endedAt: call.endedAt || null,
        ringTimeoutMs: RING_TIMEOUT_MS
    };
}

module.exports = {
    CALLEE_UID,
    CALLER_UID,
    CALL_TOKEN_SECONDS,
    OPEN_CALL_STATUSES,
    RING_TIMEOUT_MS,
    agoraConfigured,
    bookingAllowsCalls,
    callParties,
    joinDetails,
    publicCall,
    ringExpired,
    rtcToken
};
