const mongoose = require('mongoose');

const bookingSchema = new mongoose.Schema({
    // 🟢 UNIVERSAL BOOKING DATA (Matches the Frontend Modal)
    userId: { type: String, required: true },
    itemId: { type: String, required: true }, // Works for both Cars and Hotels
    itemName: { type: String, required: true },
    itemType: { type: String, enum: ['hotel', 'car'], required: true },
    partnerId: { type: String, required: true }, // So the Fleet/Hotel Manager gets credited
    
    // 🟢 DATES & GUESTS
    checkIn: { type: String, required: true },
    checkOut: { type: String, required: true },
    guests: { type: Number, default: 1 },
    
    // 🟢 PRICING (Saved as String to keep the formatting from the frontend)
    totalPrice: { type: String, required: true }, 

    // 🟢 AIRGO ESCROW & PAYMENT SYSTEM (Your logic retained)
    paymentReference: { type: String, required: false }, // Optional for now, required later when Paystack/Flutterwave is added
    escrowHold: {
        type: Boolean,
        default: true // Funds are held by Airgo until Superadmin authorizes payout
    },
    status: {
        type: String,
        enum: ['Pending Escrow', 'Paid', 'Confirmed', 'Completed', 'Cancelled'],
        default: 'Pending Escrow'
    }
}, { timestamps: true });

// Ensure the model name starts with a capital letter (standard convention)
module.exports = mongoose.model('Booking', bookingSchema);s