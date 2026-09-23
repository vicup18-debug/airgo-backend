const mongoose = require('mongoose');

const driverProfileSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'user', required: true, unique: true },
    membershipId: { type: mongoose.Schema.Types.ObjectId, ref: 'AppMembership', required: true, unique: true },
    city: { type: String, default: '' },
    licenseNumber: { type: String, default: '' },
    licenseDocumentUrl: { type: String, default: '' },
    identityDocumentUrl: { type: String, default: '' },
    vehicle: {
        make: { type: String, default: '' },
        colour: { type: String, default: '' },
        plate: { type: String, default: '' }
    }
}, { timestamps: true });

module.exports = mongoose.model('DriverProfile', driverProfileSchema);
