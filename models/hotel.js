const mongoose = require('mongoose');

const hotelSchema = new mongoose.Schema({
    name: { type: String, required: true },
    location: { type: String, required: true },
    city: { type: String },
    state: { type: String },
    country: { type: String, default: 'Nigeria' },
    pricePerNight: { type: Number, required: true },
    image: { type: String, required: true },
    description: String,
    amenities: String,
    availableRooms: { type: Number, default: 1 },
    partnerId: { type: String, default: 'Admin' },
    isApproved: { type: Boolean, default: false },
    isRefundable: { type: Boolean, default: true },
    propertyType: { type: String, enum: ['hotel', 'shortlet'], default: 'hotel' },
    images: [{ type: String }],
    partnerAmenities: [{ type: String }],
    checkInTime: { type: String, default: '' },
    checkOutTime: { type: String, default: '' },
    bedrooms: { type: Number, default: 0 },
    bathrooms: { type: Number, default: 0 },
    maxGuests: { type: Number, default: 1 },
    identicalUnits: { type: Number, default: 1 },
    isActive: { type: Boolean, default: true },
    blockedDates: [{
        from: { type: String, required: true },
        to: { type: String, required: true },
        reason: { type: String, default: 'Unavailable' }
    }]
}, { timestamps: true });

module.exports = mongoose.model('hotel', hotelSchema);
