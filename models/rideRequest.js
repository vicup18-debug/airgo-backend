const mongoose = require('mongoose');

const rideRequestSchema = new mongoose.Schema({
    userId: { type: String, required: true },
    clientName: { type: String, required: true },
    clientEmail: { type: String, required: true },
    clientPhone: { type: String, required: true },
    fromAddress: { type: String, required: true },
    toAddress: { type: String, required: true },
    checkIn: { type: String, required: true },
    checkOut: { type: String, required: true },
    distance: { type: Number, default: 0 },
    offeredPrice: { type: String, required: false, default: '0' },
    travelScope: { type: String, default: 'Intra-City' },
    status: { type: String, enum: ['pending', 'accepted', 'cancelled', 'countered', 'negotiating', 'Pending', 'Accepted', 'Cancelled', 'Countered', 'Negotiating'], default: 'pending' },
    driverOffers: [{
        driverId: { type: String, required: true },
        driverName: { type: String, required: true },
        driverEmail: { type: String },
        driverPhone: { type: String },
        fare: { type: Number, required: true },
        vehicleDetails: { type: String },
        vehicleImage: { type: String },
        createdAt: { type: Date, default: Date.now }
    }],
    pickupCoords: {
        type: {
            type: String,
            enum: ['Point'],
            default: 'Point'
        },
        coordinates: {
            type: [Number] // [longitude, latitude]
        }
    },
    dropoffCoords: {
        type: { type: String, enum: ['Point'], default: 'Point' },
        coordinates: { type: [Number] } // [longitude, latitude]
    },
    city: { type: String, default: '' },
    createdAt: { type: Date, default: Date.now }
});

rideRequestSchema.index({ pickupCoords: '2dsphere' });

module.exports = mongoose.models.RideRequest || mongoose.model('RideRequest', rideRequestSchema);
