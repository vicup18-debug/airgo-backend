const mongoose = require('mongoose');

// A partner or driver application an admin declined, with the reason. When the applicant had
// nothing else on Airgo their account was removed so they can sign up again with the same email;
// this record lets the apps still tell them why (signing in with their old password shows the reason).
const declinedApplicationSchema = new mongoose.Schema({
    email: { type: String, required: true, lowercase: true, trim: true, index: true },
    name: { type: String, default: '' },
    phoneNumber: { type: String, default: '' },
    userId: { type: String, required: true, index: true },
    app: { type: String, enum: ['vehicle', 'property'], required: true },
    role: { type: String, default: '' },
    businessName: { type: String, default: '' },
    reason: { type: String, required: true },
    declinedAt: { type: Date, default: Date.now },
    declinedBy: { type: String, default: '' },
    // true: the account was deleted (fresh applicant). false: kept (they also use Airgo another way).
    accountDeleted: { type: Boolean, default: false },
    passwordHash: { type: String, select: false },
    applicationStatusTokens: { type: [String], select: false, default: [] }
});

// Kept for a year, then removed automatically.
declinedApplicationSchema.index({ declinedAt: 1 }, { expireAfterSeconds: 365 * 24 * 60 * 60 });

module.exports = mongoose.models.DeclinedApplication || mongoose.model('DeclinedApplication', declinedApplicationSchema);
