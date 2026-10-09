const mongoose = require('mongoose');

// One in-app voice call between a customer and their driver, rider or host.
const callSchema = new mongoose.Schema({
    bookingId: { type: String, required: true, index: true },
    callerId: { type: String, required: true },
    callerName: { type: String, default: '' },
    callerApp: { type: String, enum: ['client', 'vehicle'], required: true },
    calleeId: { type: String, required: true, index: true },
    calleeName: { type: String, default: '' },
    calleeApp: { type: String, enum: ['client', 'vehicle'], required: true },
    channel: { type: String, required: true },
    status: {
        type: String,
        enum: ['ringing', 'active', 'declined', 'missed', 'cancelled', 'ended'],
        default: 'ringing'
    },
    answeredAt: { type: Date },
    endedAt: { type: Date },
    endedBy: { type: String }
}, { timestamps: true });

// Call history is kept for 30 days.
callSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 30 });

module.exports = mongoose.models.Call || mongoose.model('Call', callSchema);
