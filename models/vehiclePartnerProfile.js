const mongoose = require('mongoose');

const vehiclePartnerProfileSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'user', required: true, index: true },
    membershipId: { type: mongoose.Schema.Types.ObjectId, ref: 'AppMembership', required: true, unique: true },
    businessName: { type: String, default: '' },
    businessAddress: { type: String, default: '' },
    city: { type: String, default: '' },
    licenseDocumentUrl: { type: String, default: '' },
    bankName: { type: String, default: '' },
    bankCode: { type: String, default: '' },
    accountNumber: { type: String, default: '' },
    accountName: { type: String, default: '' }
}, { timestamps: true });

module.exports = mongoose.model('VehiclePartnerProfile', vehiclePartnerProfileSchema);
