const mongoose = require('mongoose');

const carSchema = new mongoose.Schema({
    name: { type: String, required: true },
    type: { type: String, required: true },
    netPrice: { type: Number, required: true }, // Net take-home pay for partner (e.g. 304348)
    price: { type: Number, required: true }, // Calculated Retail Price (netPrice * 1.15)
    markupPercentage: { type: Number, default: 15 }, // Standard platform markup percentage
    image: { type: String, required: true },
    images: [{ type: String }],
    previewImage: { type: String },
    capacity: String,
    features: String,
    vehicleNumber: { type: String },
    location: { type: String },
    state: { type: String },
    totalAllocated: { type: Number, default: 1 }, // 🟢 NEW: +/- allocation for cars
    discountPercentage: { type: Number, default: 0 }, // 🟢 NEW: Partner Discount System
    available: { type: Boolean, default: true },
    partnerId: { type: String, default: 'admin' }, // Identifies who owns the car
    bookedDates: [{
        date: { type: String }, // Format: "YYYY-MM-DD"
        count: { type: Number, default: 1 }
    }]
}, { timestamps: true });

module.exports = mongoose.model('car', carSchema);