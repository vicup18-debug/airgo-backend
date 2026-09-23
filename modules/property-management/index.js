function registerPropertyManagementRoutes(app) {
    app.use('/api/hotels', require('./routes/hotels'));
    app.use('/api/rooms', require('./routes/rooms'));
    app.use('/api/partner', require('./routes/partner'));
}

module.exports = { registerPropertyManagementRoutes };
