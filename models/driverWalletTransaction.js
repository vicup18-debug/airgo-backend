const mongoose = require('mongoose');

/** Money a driver adds to (or Airgo takes from) their prepaid driver wallet. Amounts are in naira. */
const driverWalletTransactionSchema = new mongoose.Schema({
    driverId: { type: mongoose.Schema.Types.ObjectId, ref: 'user', required: true, index: true },
    // bonus: Airgo bonus credited to the bonus wallet. transfer: bonus moved to the main wallet (one entry on each side).
    type: { type: String, enum: ['topup', 'debit', 'refund', 'adjustment', 'bonus', 'transfer'], required: true },
    // Which of the driver's two wallets the entry belongs to.
    wallet: { type: String, enum: ['main', 'bonus'], default: 'main' },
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
