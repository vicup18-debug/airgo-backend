const mongoose = require('mongoose');

const APPS = ['client', 'vehicle', 'property'];
const ROLES = [
    'customer',
    'driver',
    'dispatcher',
    'fleet-manager',
    'car-hire-partner',
    'property-owner',
    'property-manager',
    'property-staff'
];
const STATUSES = ['pending', 'approved', 'rejected', 'suspended'];

const appMembershipSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'user', required: true, index: true },
    app: { type: String, enum: APPS, required: true },
    role: { type: String, enum: ROLES, required: true },
    status: { type: String, enum: STATUSES, default: 'pending', required: true },
    organizationId: { type: mongoose.Schema.Types.ObjectId, default: null },
    applicationStatusToken: { type: String, select: false },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
    approvedAt: { type: Date, default: null },
    rejectedAt: { type: Date, default: null },
    suspendedAt: { type: Date, default: null },
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} }
}, { timestamps: true });

appMembershipSchema.index({ userId: 1, app: 1, role: 1 }, { unique: true });
appMembershipSchema.index({ app: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model('AppMembership', appMembershipSchema);
module.exports.APPS = APPS;
module.exports.ROLES = ROLES;
module.exports.STATUSES = STATUSES;
