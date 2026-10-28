function registerCoreRoutes(app) {
    app.use('/api/auth', require('./routes/auth'));
    app.use('/api/access', require('./routes/access'));
    app.use('/api/user', require('./routes/user'));
    app.use('/api/newsletter', require('./routes/newsletter'));
    app.use('/api/affiliates', require('./routes/affiliates'));
    app.use('/api/admin/disbursement-pin', require('./routes/disbursementPin'));
    app.use('/api/app-updates', require('./routes/appUpdates'));
    app.use('/api/promos', require('./routes/promos'));
}

module.exports = { registerCoreRoutes };
