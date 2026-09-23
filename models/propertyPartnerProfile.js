const mongoose = require('mongoose');

const propertyPartnerProfileSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'user', required: true, index: true },
    membershipId: { type: mongoose.Schema.Types.ObjectId, ref: 'AppMembership', required: true, unique: true },
    propertyType: { type: String, enum: ['hotel', 'apartment'], default: 'hotel' },
    businessName: { type: String, default: '' },
    businessAddress: { type: String, default: '' },
    city: { type: String, default: '' },
    cacNumber: { type: String, default: '' },
    cacCertificateUrl: { type: String, default: '' },
    identityDocumentUrl: { type: String, default: '' },
    bankName: { type: String, default: '' },
    bankCode: { type: String, default: '' },
    accountNumber: { type: String, default: '' },
    accountName: { type: String, default: '' }
}, { timestamps: true });

module.exports = mongoose.model('PropertyPartnerProfile', propertyPartnerProfileSchema);
