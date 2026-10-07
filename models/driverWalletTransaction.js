const mongoose = require('mongoose');

/** Money a driver adds to (or Airgo takes from) their prepaid driver wallet. Amounts are in naira. */
const driverWalletTransactionSchema = new mongoose.Schema({
    driverId: { type: mongoose.Schema.Types.ObjectId, ref: 'user', required: true, index: true },
    type: { type: String, enum: ['topup', 'debit', 'refund', 'adjustment'], required: true },
    amount: { type: Number, required: true },
    status: { type: String, enum: ['pending', 'success', 'failed'], default: 'pending' },
    reference: { type: String, unique: true, sparse: true },
    channel: { type: String, default: '' },
    description: { type: String, default: '' },
    balanceAfter: { type: Number },
    // Admin who made a manual adjustment or verified a payment by hand.
    createdBy: { type: String, default: '' },
    completedAt: { type: Date }
}, { timestamps: true });

module.exports = mongoose.model('DriverWalletTransaction', driverWalletTransactionSchema);
