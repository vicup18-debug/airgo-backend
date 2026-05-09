const mongoose = require('mongoose');

const hotelSchema = new mongoose.Schema({
    name: { type: String, required: true },
    location: { type: String, required: true },
    pricePerNight: { type: Number, required: true },
    image: { type: String, required: true },
    amenities: String,
    availableRooms: { type: Number, default: 1 },
    partnerId: { type: String, default: 'admin' }
}, { timestamps: true });

module.exports = mongoose.model('Hotel', hotelSchema);