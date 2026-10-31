const mongoose = require('mongoose');

// Flight settings the admin controls (one document). Fees are whole naira.
const flightSettingsSchema = new mongoose.Schema({
    key: { type: String, default: 'flights', unique: true },
    enabled: { type: Boolean, default: true },
    // Airgo's fee per ticketed traveller (infants on a lap pay no fee), shown at checkout.
    serviceFeeDomestic: { type: Number, default: 2500, min: 0 },
    serviceFeeInternational: { type: Number, default: 10000, min: 0 },
    // Trip protection needs an insurance partner, so it is off until the admin turns it on.
    protectionEnabled: { type: Boolean, default: false },
    protectionDomestic: { type: Number, default: 4500, min: 0 },
    protectionInternational: { type: Number, default: 42000, min: 0 },
    protectionTermsUrl: { type: String, default: '' },
    // How long the customer has to pay once they start checkout (the supplier's hold may be shorter).
    holdMinutes: { type: Number, default: 20, min: 5, max: 120 },
    maxPassengers: { type: Number, default: 9, min: 1, max: 9 },
    updatedBy: { type: String, default: '' },
    updatedAt: { type: Date }
});

module.exports = mongoose.models.FlightSettings || mongoose.model('FlightSettings', flightSettingsSchema);
