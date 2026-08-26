const mongoose = require('mongoose');
const crypto = require('crypto');

const newsletterSchema = new mongoose.Schema({
    email: { 
        type: String, 
        required: true, 
        unique: true, 
        lowercase: true, 
        trim: true 
    },
    isActive: {
        type: Boolean,
        default: true
    },
    source: {
        type: String,
        default: 'web_footer'
    },
    unsubscribeToken: {
        type: String,
        default: () => crypto.randomBytes(24).toString('hex'),
        index: true
    },
    subscribedAt: { 
        type: Date, 
        default: Date.now 
    },
    lastEmailSentAt: {
        type: Date
    }
});

module.exports = mongoose.models.Newsletter || mongoose.model('Newsletter', newsletterSchema);

