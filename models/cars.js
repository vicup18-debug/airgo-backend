const mongoose = require('mongoose');

const carSchema = new mongoose.Schema({
    name: { type: String, required: true },
    type: { type: String, required: true },
    netPrice: { type: Number }, // Net take-home pay for partner
    retailPrice: { type: Number }, // Calculated Public Retail Price
    price: { type: Number, required: true }, // Legacy price field (kept synced with retailPrice)
    markupPercentage: { type: Number, default: 15 }, // Markup percentage for standard executive cars
    commissionPercentage: { type: Number, default: 10 }, // Commission percentage for airport shuttles
    vehicleCategory: { type: String, enum: ['car', 'shuttle'], default: 'car' }, // Distinguishes 'car' from 'shuttle'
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

carSchema.pre('save', async function() {
    let isShuttle = this.vehicleCategory === 'shuttle';
    if (!isShuttle) {
        try {
            const User = mongoose.model('user');
            const partner = await User.findById(this.partnerId);
            if (partner && (partner.partnerType === 'shuttle' || partner.partnerType === 'airport-shuttle')) {
                isShuttle = true;
                this.vehicleCategory = 'shuttle';
            }
        } catch (err) {
            // Ignore error
        }
    }

    if (isShuttle) {
        this.commissionPercentage = 10;
        this.markupPercentage = undefined;
        
        const inputPrice = this.retailPrice !== undefined && this.retailPrice !== null ? this.retailPrice : (this.price !== undefined && this.price !== null ? this.price : 0);
        if (inputPrice > 0) {
            this.retailPrice = inputPrice;
            this.price = inputPrice;
            if (this.netPrice === undefined || this.netPrice === null) {
                this.netPrice = Math.round(inputPrice * 0.90);
            }
        } else if (this.netPrice !== undefined && this.netPrice !== null) {
            this.retailPrice = Math.round(this.netPrice / 0.90);
            this.price = this.retailPrice;
        }
    } else {
        this.markupPercentage = 15;
        this.commissionPercentage = undefined;
        this.vehicleCategory = 'car';

        if (this.netPrice !== undefined && this.netPrice !== null) {
            this.retailPrice = Math.round(this.netPrice * 1.15);
            this.price = this.retailPrice;
        } else {
            const inputPrice = this.retailPrice !== undefined && this.retailPrice !== null ? this.retailPrice : (this.price !== undefined && this.price !== null ? this.price : 0);
            if (inputPrice > 0) {
                this.retailPrice = inputPrice;
                this.price = inputPrice;
                this.netPrice = Math.round(inputPrice / 1.15);
            }
        }
    }
});

module.exports = mongoose.model('car', carSchema);