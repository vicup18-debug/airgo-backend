function registerCarManagementRoutes(app) {
    app.use('/api/cars', require('./routes/cars'));
    app.use('/api/driver', require('./routes/driver'));
}

module.exports = { registerCarManagementRoutes };
