const mongoose = require('mongoose');

const roomSchema = new mongoose.Schema({
    // 🟢 Links this specific room category back to the Hotel Partner's account ID
    partnerId: { type: String, required: true },
    hotelName: { type: String, required: true },
    hotelAddress: { type: String }, // 🟢 NEW: Hotel brief address

    // Room category details
    name: { type: String, required: true }, // e.g., "Presidential Suite", "Executive King"
    netPrice: { type: Number, required: true }, // Net take-home pay for partner (e.g. 86956)
    pricePerNight: { type: Number, required: true }, // Calculated Retail Price (netPrice * 1.15)
    markupPercentage: { type: Number, default: 15 }, // Standard platform markup percentage
    totalAllocated: { type: Number, required: true }, // Total rooms of this tier dedicated to Airgo
    discountPercentage: { type: Number, default: 0 }, // 🟢 NEW: Partner Discount System
    amenities: { type: String }, // e.g., "High-speed WiFi, Private Pool, Complimentary Champagne"
    description: { type: String }, // 🟢 NEW: Apartment details (rooms, parlour, kitchen)
    image: { type: String, required: true },
    images: [{ type: String }],
    previewImage: { type: String },

    // 🟢 THE LIVE INVENTORY MATRIX
    // Tracks exactly how many rooms of this category are booked on any specific date calendar-wide
    bookedDates: [{
        date: { type: String }, // Format: "YYYY-MM-DD"
        count: { type: Number, default: 1 } // Increments per booking on this day
    }]
}, { timestamps: true });

module.exports = mongoose.models.Room || mongoose.model('Room', roomSchema);