const mongoose = require('mongoose');

// "Track prices": the customer is told when the cheapest fare for a search drops.
const flightPriceAlertSchema = new mongoose.Schema({
    userId: { type: String, required: true, index: true },
    slices: [{ _id: false, from: String, to: String, date: String }],
    passengers: { adults: { type: Number, default: 1 }, children: { type: Number, default: 0 }, infants: { type: Number, default: 0 } },
    cabin: { type: String, default: 'economy' },
    lastPrice: { type: Number, default: 0 },      // cheapest total when last checked
    lowestSeen: { type: Number, default: 0 },
    active: { type: Boolean, default: true, index: true },
    lastCheckedAt: { type: Date },
    lastNotifiedAt: { type: Date }
}, { timestamps: true });

module.exports = mongoose.models.FlightPriceAlert || mongoose.model('FlightPriceAlert', flightPriceAlertSchema);
