const mongoose = require('mongoose');

// A flight booking. The offer the customer chose is copied in, so the booking still shows correctly
// after the supplier's search results expire. Money is whole naira.
//
// status:
//   awaiting_payment  seats held with the supplier while the customer pays (until holdExpiresAt)
//   ticketing         payment received, tickets being issued
//   ticketed          tickets issued: the customer can fly
//   ticket_failed     the supplier could not issue; the payment is refunded automatically
//   expired           not paid in time; nothing was charged
//   cancelled         cancelled after ticketing; see refund
const passengerSchema = new mongoose.Schema({
    type: { type: String, enum: ['adult', 'child', 'infant'], required: true },
    title: { type: String, default: '' },
    givenName: { type: String, required: true },
    familyName: { type: String, required: true },
    dateOfBirth: { type: String, required: true },          // YYYY-MM-DD
    gender: { type: String, enum: ['m', 'f'], required: true },
    // Domestic: the ID shown at the airport. International: the passport.
    idType: { type: String, default: '' },
    idNumber: { type: String, default: '', select: false },
    nationality: { type: String, default: '' },
    passportNumber: { type: String, default: '', select: false },
    passportCountry: { type: String, default: '' },
    passportExpiry: { type: String, default: '' },
    ticketNumber: { type: String, default: '' }
}, { _id: false });

const flightOrderSchema = new mongoose.Schema({
    ref: { type: String, required: true, unique: true },        // AG-XXXXXX, shown to the customer
    userId: { type: String, required: true, index: true },
    status: {
        type: String,
        enum: ['awaiting_payment', 'ticketing', 'ticketed', 'ticket_failed', 'expired', 'cancelled'],
        default: 'awaiting_payment', index: true
    },
    supplier: {
        name: { type: String, required: true },
        orderId: { type: String, default: '' },
        pnr: { type: String, default: '' },                          // the airline's booking code
        error: { type: String, default: '' }
    },
    offerId: { type: String, required: true },
    offer: { type: mongoose.Schema.Types.Mixed, required: true },  // airline, slices, segments, cabin, domestic
    fare: {
        key: { type: String, required: true },
        name: { type: String, required: true },
        conditions: { type: mongoose.Schema.Types.Mixed, default: {} },
        lines: { type: mongoose.Schema.Types.Mixed, default: [] }
    },
    passengers: [passengerSchema],
    contact: {
        email: { type: String, required: true },
        phone: { type: String, required: true }
    },
    seats: [{ _id: false, sliceIndex: Number, segmentIndex: Number, passengerIndex: Number, seatId: String, price: Number }],
    bags: [{ _id: false, sliceIndex: Number, passengerIndex: Number, optionId: String, kg: Number, price: Number }],
    protection: { type: Boolean, default: false },
    rideReminder: { type: Boolean, default: false },
    price: {
        fare: { type: Number, required: true },
        seats: { type: Number, default: 0 },
        bags: { type: Number, default: 0 },
        protection: { type: Number, default: 0 },
        serviceFee: { type: Number, default: 0 },
        total: { type: Number, required: true },
        currency: { type: String, default: 'NGN' }
    },
    holdExpiresAt: { type: Date },
    firstDepartureAt: { type: Date, index: true },             // UTC, for reminders and check-in windows
    payment: {
        reference: { type: String, default: '', index: true },
        previousReferences: [{ type: String }],
        method: { type: String, default: '' },
        paidAt: { type: Date },
        amount: { type: Number, default: 0 }                    // naira actually received
    },
    ticketedAt: { type: Date },
    checkIns: [{ _id: false, sliceIndex: Number, at: Date, passes: mongoose.Schema.Types.Mixed }],
    // Things the customer asked Airgo to do (change dates, add bags, change seat, help).
    requests: [{
        type: { type: String, enum: ['change_dates', 'add_bags', 'change_seat', 'help', 'name_correction'], required: true },
        note: { type: String, default: '' },
        status: { type: String, enum: ['open', 'done', 'declined'], default: 'open' },
        reply: { type: String, default: '' },
        createdAt: { type: Date, default: Date.now },
        resolvedAt: { type: Date },
        resolvedBy: { type: String, default: '' }
    }],
    cancellation: {
        at: { type: Date },
        by: { type: String, default: '' },
        reason: { type: String, default: '' }
    },
    refund: {
        amount: { type: Number, default: 0 },
        status: { type: String, enum: ['none', 'pending', 'processed', 'failed'], default: 'none' },
        reason: { type: String, default: '' },
        paystackId: { type: String, default: '' },
        error: { type: String, default: '' },
        requestedAt: { type: Date },
        updatedAt: { type: Date }
    },
    reminders: {
        checkIn: { type: Date },
        ride: { type: Date }
    }
}, { timestamps: true });

flightOrderSchema.index({ status: 1, holdExpiresAt: 1 });

module.exports = mongoose.models.FlightOrder || mongoose.model('FlightOrder', flightOrderSchema);
