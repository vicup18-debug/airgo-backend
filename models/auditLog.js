const mongoose = require('mongoose');

const auditLogSchema = new mongoose.Schema({
    actorId: { type: String },
    actorEmail: { type: String },
    actorName: { type: String },
    actorRole: { type: String },
    action: { 
        type: String, 
        required: true,
        enum: ['CREATE_BOOKING', 'UPDATE_BOOKING_STATUS', 'EDIT_BOOKING_DETAILS', 'ARCHIVE_BOOKING', 'DISPATCH_DRIVERS_NOTIFIED', 'START_TRIP', 'CONFIRM_START_TRIP', 'END_TRIP', 'CONFIRM_END_TRIP', 'CLIENT_RELEASE_FUNDS',
            'DISBURSEMENT_PIN_SET', 'DISBURSEMENT_PIN_FAILED', 'DISBURSEMENT_PIN_LOCKED', 'AFFILIATE_DISBURSED', 'DRIVER_WALLET_ADJUSTED']
    },
    // Empty for actions that are not about one booking (PIN changes, affiliate and wallet payouts).
    bookingId: { type: String },
    details: { type: mongoose.Schema.Types.Mixed },
    createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.models.AuditLog || mongoose.model('AuditLog', auditLogSchema);
