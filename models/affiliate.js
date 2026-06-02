const mongoose = require('mongoose');

const affiliateSchema = new mongoose.Schema({
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true, lowercase: true },
    phone: { type: String, required: true },
    websiteOrChannel: { type: String, required: true },
    strategy: { type: String, required: true },
    status: { 
        type: String, 
        enum: ['Pending', 'Approved', 'Rejected'], 
        default: 'Pending' 
    },
    isActive: { type: Boolean, default: true },
    password: { type: String, required: true },
    commissionEarned: { type: Number, default: 0 }
}, { timestamps: true });

module.exports = mongoose.models.Affiliate || mongoose.model('Affiliate', affiliateSchema);
