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
    requestType: { type: String, enum: ['ride', 'delivery'], default: 'ride' },
    // How the customer will pay the driver when the trip ends (rides are paid to the driver directly).
    paymentMethod: { type: String, enum: ['Cash', 'Bank transfer'], default: 'Cash' },
    // The customer's phone (app install) id, for the welcome offer's one-per-phone rule. Never sent out.
    promoDeviceId: { type: String, select: false },
    deliveryDetails: {
        packageSize: { type: String, enum: ['Document', 'Small', 'Medium', 'Large'] },
        fragile: { type: Boolean, default: false },
        description: { type: String, trim: true, maxlength: 500 },
        recipientName: { type: String, trim: true, maxlength: 120 },
        recipientPhone: { type: String, trim: true, maxlength: 40 },
        payer: { type: String, enum: ['pickup', 'dropoff'] }
    },
    status: { type: String, enum: ['pending', 'accepted', 'cancelled', 'countered', 'negotiating', 'Pending', 'Accepted', 'Cancelled', 'Countered', 'Negotiating'], default: 'pending' },
    driverOffers: [{
        driverId: { type: String, required: true },
        driverName: { type: String, required: true },
        driverEmail: { type: String },
        driverPhone: { type: String },
        // The driver's face photo and star rating when they bid, so the customer knows who is coming.
        driverPhoto: { type: String, default: '' },
        driverRating: { type: Number, default: null },
        driverRatingCount: { type: Number, default: 0 },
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
