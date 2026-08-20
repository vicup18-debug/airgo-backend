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
    isRefundable: { type: Boolean, default: true }
}, { timestamps: true });

module.exports = mongoose.model('hotel', hotelSchema);