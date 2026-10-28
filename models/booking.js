const mongoose = require('mongoose');

const bookingSchema = new mongoose.Schema({
    // 🟢 UNIVERSAL BOOKING DATA
    userId: { type: String, required: true },
    itemId: { type: String, required: true },
    rideRequestId: { type: String },
    // Rides and deliveries: how the customer pays the driver directly ('Cash' or 'Bank transfer').
    ridePaymentMethod: { type: String },
    itemName: { type: String, required: true },
    itemType: { type: String, enum: ['hotel', 'car'], required: true },
    partnerId: { type: String, required: true },
    partnerName: { type: String },
    driverId: { type: String },
    driverName: { type: String },
    driverPhone: { type: String },
    driverArrivedAt: { type: Date },
    tripStartedAt: { type: Date },
    // "Share my live trip": the secret part of the airgo.ng/t/<token> link the customer sends to
    // people they trust. Anyone with it can follow the ride until it ends.
    shareToken: { type: String, index: { unique: true, sparse: true } },
    // Short reference the guest shows at the hotel (and partners search by), e.g. "AG-7K3P9Q".
    bookingRef: { type: String, index: { unique: true, sparse: true } },
    // Airgo welcome offer on a ride or delivery (see services/welcomeOffer.js). The customer pays the driver
    // `customerPays`; Airgo credits the driver's wallet with `discount` once the trip is confirmed.
    welcomeOffer: {
        type: new mongoose.Schema({
            percent: Number,
            maxDiscount: Number,
            tripNumber: Number,
            // reserved → credited | held (admin checks) → credited | withheld; released if the trip is cancelled
            status: { type: String, enum: ['reserved', 'held', 'credited', 'withheld', 'released'] },
            discount: Number,
            customerPays: Number,
            note: String,
            decidedBy: String,
            decidedAt: Date,
            creditedAt: Date,
            // Hashed device and phone so one person can't collect the offer again with new accounts.
            deviceHash: { type: String, select: false },
            phoneHash: { type: String, select: false }
        }, { _id: false }),
        default: undefined
    },
    shareCreatedAt: { type: Date },

    // 🟢 DATES & GUESTS
    checkIn: { type: String, required: true },
    checkOut: { type: String, required: true },
    guests: { type: Number, default: 1 },
    rooms: { type: Number, default: 1 },
    adults: { type: Number, default: 1 },
    children: { type: Number, default: 0 },

    // 🟢 PRICING & COMMISSION
    totalPrice: { type: String, required: true }, // Gross Amount paid by client
    commissionAmount: { type: Number, default: 0 }, // 10% cut
    netPayout: { type: Number, default: 0 }, // 90% payout to partner

    // 🟢 NEW: CLIENT CONTACT & DELIVERY INFO (So partners know where to go!)
    clientName: { type: String },
    clientEmail: { type: String },
    clientPhone: { type: String },
    deliveryAddress: { type: String },
    pickupAddress: { type: String },
    destinationAddress: { type: String },
    stops: [{ type: String }],
    durationUnit: { type: String, enum: ['hour', 'day'], default: 'day' },
    durationValue: { type: Number, min: 1, default: 1 },
    pickupCoords: {
        type: { type: String, enum: ['Point'], default: 'Point' },
        coordinates: { type: [Number] }
    },

    dropoffCoords: {
        type: { type: String, enum: ['Point'], default: 'Point' },
        coordinates: { type: [Number] } // [longitude, latitude]
    },

    // 🟢 AIRGO ESCROW & PAYMENT SYSTEM
    paymentReference: { type: String, required: false },
    // Earlier Paystack attempts that failed or were abandoned. A late success on one of them
    // must still confirm this booking (see the webhook and payment status lookups).
    previousPaymentReferences: { type: [String], default: undefined, index: true },
    // The Paystack reference that actually paid for this booking.
    paidReference: { type: String },
    // Extra successful charges for a booking that was already paid (or cancelled before the
    // payment landed). Each one is refunded in full automatically; failed refunds need review.
    duplicatePayments: {
        type: [{
            reference: String,
            detectedAt: Date,
            refundId: String,
            refundStatus: String,
            error: String
        }],
        default: undefined
    },
    refundId: { type: String },
    refundStatus: { type: String },
    refundAmount: { type: Number },
    cancelledAt: { type: Date },
    // Who cancelled: 'client' (customer), 'partner' (driver, rider or owner), 'system' (expiry) or 'admin'.
    cancelledBy: { type: String },
    // From Drive's location updates on a ride: when the driver first got to the pickup, and the closest (m)
    // they came to the drop-off after that. Used to tell whether a cancelled ride actually took place.
    reachedPickupAt: { type: Date },
    closestToDropoffMeters: { type: Number },
    // Why Airgo kept the driver's commission on this cancelled ride, when it did.
    commissionRefundWithheld: { type: String },
    escrowHold: {
        type: Boolean,
        default: true
    },
    status: {
        type: String,
        enum: ['Pending Escrow', 'Accepted', 'Paid - Escrow Secured', 'Approved for Disbursement', 'Paid', 'Paid Out', 'Confirmed', 'Completed', 'Trip Ended', 'Completed & Awaiting Disbursement', 'Completed & Disbursed', 'Cancelled', 'Archived', 'Trip Started', 'Trip Start Pending', 'Trip End Pending'],
        default: 'Pending Escrow'
    },
    vehicleNumber: { type: String },
    vehiclePlateUrl: { type: String },
    vehiclePlateStatus: {
        type: String,
        enum: ['Pending', 'Verified', 'Rejected'],
        default: 'Pending'
    },
    rentalType: { type: String, enum: ['Chauffeur Driven', 'Self Drive'], default: 'Chauffeur Driven' },
    fuelPlan: { type: String, enum: ['Self Fueling', 'Fuel Inclusive'], default: 'Self Fueling' },
    travelScope: { type: String, enum: ['Intra-City', 'Inter-State'], default: 'Intra-City' },
    referredBy: { type: String },
    affiliateCredited: { type: Boolean, default: false },
    createdBy: { type: String, default: 'client' },
    isOffer: { type: Boolean, default: false },
    offerStatus: {
        type: String,
        enum: ['Pending Partner', 'Pending Client', 'Accepted', 'Rejected', 'None'],
        default: 'None'
    },
    offeredPrice: { type: String },
    counterPrice: { type: String },
    // Rides and deliveries: counters each side has used (max 2) and when the price last changed.
    clientCounterCount: { type: Number, default: 0 },
    driverCounterCount: { type: Number, default: 0 },
    negotiationUpdatedAt: { type: Date },
    // When a car-hire owner sent their opening price (it does not count as one of their counters).
    ownerPricedAt: { type: Date },

    // 🟢 COUPON & BIDDING SYSTEM
    couponCode: { type: String },
    discountApplied: { type: Number, default: 0 },
    originalPrice: { type: String },
    driverOffers: [{
        driverId: { type: String, required: true },
        driverName: { type: String, required: true },
        driverEmail: { type: String },
        driverPhone: { type: String },
        fare: { type: Number, required: true },
        vehicleDetails: { type: String },
        createdAt: { type: Date, default: Date.now }
    }],
    city: { type: String, default: '' },

    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now }
});

bookingSchema.pre('save', function() {
    this.updatedAt = new Date();
    // Keep the welcome-offer amounts in step with the agreed fare (it can change while negotiating).
    const offer = this.welcomeOffer;
    if (offer && ['reserved', 'held'].includes(offer.status)) {
        const { splitFare } = require('../utils/welcomeOfferMath');
        const split = splitFare(this.totalPrice, offer.percent, offer.maxDiscount);
        offer.discount = split.discount;
        offer.customerPays = split.customerPays;
    }
});

// Every new booking gets its reference before it is first saved.
bookingSchema.pre('validate', async function() {
    if (!this.isNew || this.bookingRef) return;
    const { generateBookingRef } = require('../utils/bookingRef');
    for (let attempt = 0; attempt < 5; attempt += 1) {
        const candidate = generateBookingRef();
        if (!await this.constructor.exists({ bookingRef: candidate })) {
            this.bookingRef = candidate;
            return;
        }
    }
});

// Prevent overwrite errors if the server restarts
// Drivers pay Airgo's commission from their prepaid wallet when a ride is accepted,
// and get it back if the ride is cancelled. Never let wallet bookkeeping break a booking save.
bookingSchema.post('save', async function (doc) {
    try {
        await require('../utils/driverWallet').syncRideCommission(doc);
    } catch (error) {
        console.error(`Driver wallet commission failed for booking ${doc._id}:`, error.message);
    }
    try {
        if (doc.welcomeOffer?.status === 'reserved') await require('../services/welcomeOffer').syncWelcomeOffer(doc);
    } catch (error) {
        console.error(`Welcome offer update failed for booking ${doc._id}:`, error.message);
    }
});

bookingSchema.index({ 'welcomeOffer.status': 1, userId: 1 }, { sparse: true });
bookingSchema.index({ 'welcomeOffer.deviceHash': 1 }, { sparse: true });
bookingSchema.index({ 'welcomeOffer.phoneHash': 1 }, { sparse: true });

module.exports = mongoose.models.Booking || mongoose.model('Booking', bookingSchema);
