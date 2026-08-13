const mongoose = require('mongoose');

const tripPaymentSchema = new mongoose.Schema({
  tripId: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true },
  clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  driverId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  amountCollected: { type: Number, required: true },
  platformCommission: { type: Number, required: true },
  driverPayoutAmount: { type: Number, required: true },
  paymentStatus: { 
    type: String, 
    enum: ['held', 'released', 'disputed', 'refunded'], 
    default: 'held' 
  },
  payoutStatus: { 
    type: String, 
    enum: ['pending', 'processing', 'success', 'failed'], 
    default: 'pending' 
  },
  paystackTransactionReference: { type: String }, // Charge reference from client payment
  paystackTransferReference: { type: String }, // Payout reference
  paystackTransferCode: { type: String }, // Code returned on transfer creation
  tripEndedAt: { type: Date },
  payoutReleasedAt: { type: Date },
  idempotencyKey: { type: String, unique: true, required: true }
}, {
  timestamps: true
});

module.exports = mongoose.model('TripPayment', tripPaymentSchema);
