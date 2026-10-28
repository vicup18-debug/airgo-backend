const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    password: { type: String, required: true },
    role: {
        type: String,
        enum: ['client', 'partner', 'admin', 'driver'],
        default: 'client'
    },

    phoneNumber: { type: String },
    profileImageUrl: { type: String, default: '' },

    // 🟢 CLIENT VERIFICATION
    idNumber: String,
    idDocumentUrl: String,

    // 🟢 PARTNER VERIFICATION
    businessName: String, 
    businessAddress: String,
    cacNumber: String,
    cacCertificateUrl: String, // For Hotels
    driversLicenseUrl: String, // For Car Rentals
    vehiclePhotoUrl: String,

    // 🟢 DISBURSEMENT BANK DETAILS
    bankName: { type: String },
    accountNumber: { type: String },
    accountName: { type: String },
    bankCode: { type: String },
    paystack_recipient_code: { type: String },

    // 🟢 ADMIN DISBURSEMENT PIN (hashed; never sent to the browser)
    disbursementPinHash: { type: String, select: false },
    disbursementPinSetAt: { type: Date },
    disbursementPinFailures: { type: Number, default: 0, select: false },
    disbursementPinLockedUntil: { type: Date },
    // One-time email code that can stand in for the password when setting the PIN (Google sign-in admins).
    disbursementPinCodeHash: { type: String, select: false },
    disbursementPinCodeExpires: { type: Date, select: false },
    disbursementPinCodeAttempts: { type: Number, default: 0, select: false },
    disbursementPinCodeSentAt: { type: Date, select: false },
    city: { type: String, default: '' },

    partnerType: {
        type: String,
        enum: ['hotel', 'car', 'apartment', 'none', 'shuttle', 'airport-shuttle'],
        default: 'none'
    },

    partnerId: { 
        type: String, 
        default: '' 
    },

    isActive: {
        type: Boolean,
        default: true
    },

    isApproved: {
        type: Boolean,
        default: function () {
            return this.role === 'client' || this.role === 'admin' || this.role === 'driver' ? true : false;
        }
    },

    // 🟢 EMAIL VERIFICATION & SECURITY
    isEmailVerified: { type: Boolean, default: false },
    verificationToken: { type: String },
    verificationTokenExpires: { type: Date },
    applicationStatusToken: { type: String },
    resetPasswordToken: { type: String },
    resetPasswordExpires: { type: Date },
    isDeleted: { type: Boolean, default: false },

    // 🟢 RATE LIMITING / SECURITY
    loginAttempts: { type: Number, default: 0 },
    lockUntil: { type: Date },

    // 🟢 LOCATION & REAL-TIME TELEMETRY
    currentLocation: {
        type: {
            type: String,
            enum: ['Point'],
            default: 'Point'
        },
        coordinates: {
            type: [Number], // [longitude, latitude]
            default: [0, 0]
        }
    },
    // When currentLocation was last reported, so the customer map only shows drivers whose position is fresh.
    locationUpdatedAt: { type: Date },
    // How far (km) from a pickup this driver or rider accepts new requests. Set in Airgo Drive.
    requestRadiusKm: { type: Number, default: 5, min: 1, max: 20 },

    isOnline: {
        type: Boolean,
        default: false
    },
    onlineSince: { type: Date },
    // Prepaid driver wallet (naira). Drivers need at least the minimum to go online.
    driverWalletBalance: { type: Number, default: 0 },
    // Bonus money from Airgo (e.g. welcome-offer shares). Kept apart; the driver moves it to the main wallet.
    driverBonusBalance: { type: Number, default: 0 },
    onlineMinutesToday: { type: Number, default: 0 },
    onlineMinutesDate: { type: String, default: '' },
    fcmToken: {
        type: String
    },
    pushTokens: [{
        token: { type: String, required: true },
        provider: { type: String, enum: ['expo', 'fcm', 'apns'], required: true },
        platform: { type: String, enum: ['android', 'ios'], required: true },
        app: { type: String, enum: ['client', 'vehicle', 'property'], required: true },
        updatedAt: { type: Date, default: Date.now }
    }],
    notificationPreferences: {
        rideRequests: { type: Boolean, default: true },
        tripUpdates: { type: Boolean, default: true },
        chatMessages: { type: Boolean, default: true },
        payouts: { type: Boolean, default: true },
        promotions: { type: Boolean, default: false }
    },

    createdAt: { type: Date, default: Date.now }
});

userSchema.index({ currentLocation: '2dsphere' });

module.exports = mongoose.model('user', userSchema);
