const bookingRouter = require('./routes/booking');
const rideRequestRouter = require('./routes/rideRequest');

function registerClientRoutes(app) {
    // Keep public URLs stable while grouping routes by consuming application.
    app.use('/api/bookings', require('./routes/mobileBooking'));
    app.use('/api/bookings', bookingRouter);
    app.use('/api/chats', require('./routes/chats'));
    app.use('/api/calls', require('./routes/calls'));
    app.use('/api/coupons', require('./routes/coupons'));
    app.use('/api/ride-requests', rideRequestRouter);
    app.use('/api/shared-trips', require('./routes/sharedTrips'));
    app.use('/api/stays', require('./routes/stays'));
    app.use('/api/destinations', require('./routes/destinations'));
    app.use('/api/locations', require('./routes/locations'));
    app.use('/api/home', require('./routes/home'));
    app.use('/api/phone', require('./routes/phone'));
    app.use('/api/payments', require('./routes/payments'));
}

function connectClientRealtime(io) {
    bookingRouter.setIo(io);
    rideRequestRouter.setIo(io);
}

module.exports = {
    bookingRouter,
    connectClientRealtime,
    registerClientRoutes,
    rideRequestRouter
};
