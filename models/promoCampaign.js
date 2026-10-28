const mongoose = require('mongoose');

// Settings for an automatic customer offer (no promo code). Only "welcome" exists today:
// a discount on a new customer's first rides/deliveries, paid by Airgo (credited to the driver's wallet).
const promoCampaignSchema = new mongoose.Schema({
    key: { type: String, required: true, unique: true },
    enabled: { type: Boolean, default: true },
    percent: { type: Number, default: 10, min: 1, max: 50 },
    maxTrips: { type: Number, default: 3, min: 1, max: 20 },
    windowDays: { type: Number, default: 30, min: 1, max: 365 },
    // Most Airgo pays on one trip (naira). Keeps a long, expensive trip from eating the budget.
    maxDiscountPerTrip: { type: Number, default: 1000, min: 0 },
    // How many customers can start the offer (0 = no limit). Customers already in keep their trips.
    maxCustomers: { type: Number, default: 1000, min: 0 },
    // Total naira Airgo will spend (0 = no limit). No new offer trips once reached.
    budget: { type: Number, default: 0, min: 0 },
    // Customers who signed up before this date get their 30 days from this date.
    startsAt: { type: Date, default: Date.now },
    updatedBy: { type: String, default: '' },
    updatedAt: { type: Date }
});

module.exports = mongoose.models.PromoCampaign || mongoose.model('PromoCampaign', promoCampaignSchema);
