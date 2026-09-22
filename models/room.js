const mongoose = require('mongoose');

const roomSchema = new mongoose.Schema({
    // 🟢 Links this specific room category back to the Hotel Partner's account ID
    partnerId: { type: String, required: true },
    propertyId: { type: String, default: '' },
    hotelName: { type: String, required: true },
    hotelAddress: { type: String }, // 🟢 NEW: Hotel brief address
    city: { type: String },
    state: { type: String },
    country: { type: String, default: 'Nigeria' },

    // Room category details
    name: { type: String, required: true }, // e.g., "Presidential Suite", "Executive King"
    netPrice: { type: Number }, // Net take-home pay for partner (e.g. 86956)
    pricePerNight: { type: Number, required: true }, // Calculated Retail Price (netPrice * 1.10)
    markupPercentage: { type: Number, default: 10 }, // Standard platform markup percentage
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
    }],
    isActive: { type: Boolean, default: true }, // 🟢 NEW: Manual availability toggle
    isApproved: { type: Boolean, default: false }, // 🟢 NEW: Superadmin approval status
    isRefundable: { type: Boolean, default: true }, // NEW: Refund policy toggle
    roomType: { type: String, default: '' },
    sleeps: { type: Number, default: 1 },
    size: { type: String, default: '' },
    partnerAmenities: [{ type: String }]
}, { timestamps: true });

roomSchema.pre('save', function() {
    if (this.netPrice === undefined || this.netPrice === null) {
        this.netPrice = this.pricePerNight || 0; // Commented out standard 1.10 markup/commission: Math.round((this.pricePerNight || 0) / 1.10)
    }
});

module.exports = mongoose.models.Room || mongoose.model('Room', roomSchema);
