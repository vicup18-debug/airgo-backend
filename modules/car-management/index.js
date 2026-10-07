function registerCarManagementRoutes(app) {
    app.use('/api/cars', require('./routes/cars'));
    app.use('/api/driver', require('./routes/driver'));
    app.use('/api/admin/driver-wallets', require('./routes/adminWallets'));
}

module.exports = { registerCarManagementRoutes };
