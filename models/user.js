const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    password: { type: String, required: true },
    role: {
        type: String,
        enum: ['client', 'partner', 'admin'],
        default: 'client'
    },

    // 🟢 MADE MANDATORY
    phoneNumber: { type: String, required: true },
    idDocumentUrl: { type: String, required: true },

    // 🟢 PARTNER COMPREHENSIVE DATA
    businessName: String,
    businessAddress: String,
    cacNumber: String,

    // Partner Type (Distinguishes between Hotel and Fleet managers)
    partnerType: {
        type: String,
        enum: ['hotel', 'car', 'none'],
        default: 'none'
    },

    // Superadmin "Kill Switch"
    isActive: {
        type: Boolean,
        default: true // Superadmin can flip this to false to block access
    },

    isApproved: {
        type: Boolean,
        default: function () {
            // Clients and Admins are instantly approved. Partners default to false (Pending).
            return this.role === 'client' || this.role === 'admin' ? true : false;
        }
    },

    createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('user', userSchema);