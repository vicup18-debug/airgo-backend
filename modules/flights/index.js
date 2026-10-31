// Flight booking (see services/flights). Public search plus customer bookings, and the admin pages.
function registerFlightRoutes(app) {
    app.use('/api/flights', require('./routes/flights'));
    app.use('/api/admin/flights', require('./routes/admin'));
}

module.exports = { registerFlightRoutes };
