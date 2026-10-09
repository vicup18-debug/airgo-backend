// How far from a pickup a driver or dispatch rider is willing to travel for a new request.
// Each one picks their own distance in Airgo Drive; requests and alerts outside it are not sent.
const REQUEST_RADIUS_OPTIONS_KM = [2, 5, 10, 15, 20];
const DEFAULT_REQUEST_RADIUS_KM = 5;
const MIN_REQUEST_RADIUS_KM = 1;
const MAX_REQUEST_RADIUS_KM = 20;

function requestRadiusKm(driver) {
    const value = Number(driver?.requestRadiusKm);
    if (!Number.isFinite(value) || value <= 0) return DEFAULT_REQUEST_RADIUS_KM;
    return Math.min(MAX_REQUEST_RADIUS_KM, Math.max(MIN_REQUEST_RADIUS_KM, value));
}

/** The radius to save, or null when the value is not an allowed distance. */
function parseRequestRadius(value) {
    const km = Number(value);
    if (!Number.isFinite(km) || km < MIN_REQUEST_RADIUS_KM || km > MAX_REQUEST_RADIUS_KM) return null;
    return Math.round(km);
}

module.exports = {
    DEFAULT_REQUEST_RADIUS_KM,
    MAX_REQUEST_RADIUS_KM,
    MIN_REQUEST_RADIUS_KM,
    REQUEST_RADIUS_OPTIONS_KM,
    parseRequestRadius,
    requestRadiusKm
};
