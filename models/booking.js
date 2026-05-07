const mongoose = require('mongoose');

const bookingSchema = new mongoose.Schema({
    // User & Guest Info
    userId: { type: String, required: false }, // Optional if guest checkout
    guestName: { type: String, required: true },
    guestEmail: { type: String, required: true },

    // Property Details
    hotelId: { type: String, required: true },
    hotelName: { type: String, required: true },
    roomId: { type: String, required: true },
    nights: { type: Number, required: true, default: 1 },

    // 🟢 AIRGO ESCROW & PAYMENT SYSTEM
    totalPaid: { type: Number, required: true },
    refundAmount: { type: Number, required: true }, // Automatically 70% of totalPaid
    paymentReference: { type: String, required: true }, // From Paystack/Flutterwave

    paymentStatus: {
        type: String,
        enum: ['Pending', 'Paid', 'Refunded', 'Disbursed'],
        default: 'Paid'
    },
    escrowHold: {
        type: Boolean,
        default: true // Funds are held by Airgo until Superadmin authorizes payout
    },
    status: {
        type: String,
        enum: ['Confirmed', 'Cancelled', 'Completed'],
        default: 'Confirmed'
    }
}, { timestamps: true });

module.exports = mongoose.model('Booking', bookingSchema);