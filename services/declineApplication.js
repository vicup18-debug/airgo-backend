const mongoose = require('mongoose');
const User = require('../models/user');
const AppMembership = require('../models/appMembership');
const PropertyPartnerProfile = require('../models/propertyPartnerProfile');
const VehiclePartnerProfile = require('../models/vehiclePartnerProfile');
const DriverProfile = require('../models/driverProfile');
const DeclinedApplication = require('../models/declinedApplication');
const Booking = require('../models/booking');
const Hotel = require('../models/hotel');
const Room = require('../models/room');
const Car = require('../models/cars');
const DriverWalletTransaction = require('../models/driverWalletTransaction');
const { compatibleRole, legacyMemberships, normalizeApp } = require('./appAccess');

const APP_NAMES = { vehicle: 'Airgo Drive', property: 'Airgo Stay' };
const SIGNUP_WHERE = {
    vehicle: 'the Airgo Drive app (or airgo.ng/join)',
    property: 'the Airgo Stay app (or airgo.ng/join)'
};

class DeclineError extends Error {
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

/** Anything that means the account is in use beyond this one application (so it must not be deleted). */
async function accountHistory(user, membershipId) {
    const id = String(user._id);
    const [otherMemberships, booking, walletEntry, approvedHotel, approvedRoom, approvedCar] = await Promise.all([
        AppMembership.countDocuments({ userId: user._id, ...(membershipId ? { _id: { $ne: membershipId } } : {}) }),
        Booking.exists({ $or: [{ userId: id }, { partnerId: id }, { driverId: id }] }),
        DriverWalletTransaction.exists({ driverId: user._id }),
        Hotel.exists({ partnerId: id, isApproved: true }),
        Room.exists({ partnerId: id, isApproved: true }),
        Car.exists({ partnerId: id, isApproved: true })
    ]);
    const reasons = [];
    if (otherMemberships) reasons.push('access to another Airgo app');
    if (['client', 'user', 'admin', 'superadmin'].includes(user.role)) reasons.push('a customer account');
    if (booking) reasons.push('bookings');
    if (walletEntry || Number(user.driverWalletBalance || 0) > 0) reasons.push('wallet history');
    if (approvedHotel || approvedRoom || approvedCar) reasons.push('approved listings');
    return reasons;
}

async function deleteRoleProfiles(filter) {
    await Promise.all([
        PropertyPartnerProfile.deleteMany(filter),
        VehiclePartnerProfile.deleteMany(filter),
        DriverProfile.deleteMany(filter)
    ]);
}

/**
 * Declines a pending partner/driver application.
 *  - Fresh applicant (nothing else on Airgo): the account, its documents' records and unapproved
 *    listings are removed, so the same email can sign up again.
 *  - Existing account (customer, other app, bookings, wallet): only this application is removed;
 *    they sign in and apply again from the app.
 * Returns what was done; the caller emails the reason.
 */
async function declineApplication({ userId, membershipId, app, reason, admin }) {
    if (!mongoose.isValidObjectId(userId)) throw new DeclineError(404, 'NOT_FOUND', 'Applicant not found.');
    const user = await User.findById(userId).select('+password');
    if (!user) throw new DeclineError(404, 'NOT_FOUND', 'Applicant not found.');
    if (['admin', 'superadmin'].includes(user.role)) throw new DeclineError(400, 'ADMIN_ACCOUNT', 'Admin accounts cannot be declined.');

    let membership = null;
    if (membershipId) {
        if (!mongoose.isValidObjectId(membershipId)) throw new DeclineError(404, 'NOT_FOUND', 'Application not found.');
        membership = await AppMembership.findOne({ _id: membershipId, userId: user._id }).select('+applicationStatusToken');
        if (!membership) throw new DeclineError(404, 'NOT_FOUND', 'Application not found.');
    } else {
        const appFilter = normalizeApp(app);
        membership = await AppMembership.findOne({ userId: user._id, app: { $in: appFilter ? [appFilter] : ['vehicle', 'property'] } })
            .select('+applicationStatusToken').sort({ createdAt: -1 });
    }
    // Accounts from before app memberships existed: the application is the user's role.
    const legacy = legacyMemberships(user).find(item => item.app !== 'client');
    const declinedApp = membership?.app || legacy?.app;
    if (!declinedApp || declinedApp === 'client') throw new DeclineError(404, 'NOT_FOUND', 'No partner or driver application found for this account.');
    const status = membership ? membership.status : legacy.status;
    if (status === 'approved') {
        throw new DeclineError(409, 'ALREADY_APPROVED', 'This application is already approved. Use Deactivate to stop this account instead.');
    }

    const history = await accountHistory(user, membership?._id);
    const deleteAccount = history.length === 0;
    const role = membership?.role || legacy?.role || '';

    const record = await DeclinedApplication.create({
        email: user.email,
        name: user.name || '',
        phoneNumber: user.phoneNumber || '',
        userId: String(user._id),
        app: declinedApp,
        role,
        businessName: user.businessName || '',
        reason,
        declinedBy: admin?.email || String(admin?._id || ''),
        accountDeleted: deleteAccount,
        passwordHash: deleteAccount ? user.password : undefined,
        applicationStatusTokens: [membership?.applicationStatusToken, user.applicationStatusToken].filter(Boolean)
    });

    const id = String(user._id);
    if (deleteAccount) {
        await Promise.all([
            AppMembership.deleteMany({ userId: user._id }),
            deleteRoleProfiles({ userId: user._id }),
            Hotel.deleteMany({ partnerId: id, isApproved: { $ne: true } }),
            Room.deleteMany({ partnerId: id, isApproved: { $ne: true } }),
            Car.deleteMany({ partnerId: id, isApproved: { $ne: true } })
        ]);
        await User.deleteOne({ _id: user._id });
    } else {
        if (membership) {
            await deleteRoleProfiles({ membershipId: membership._id });
            await AppMembership.deleteOne({ _id: membership._id });
        }
        // If the old single-role field still points at the declined app, the login would recreate the
        // application from it. Point it at what they still have instead.
        if (legacyMemberships(user).some(item => item.app === declinedApp)) {
            const remaining = await AppMembership.find({ userId: user._id, app: { $ne: 'client' } }).sort({ createdAt: -1 }).lean();
            const next = remaining.length ? compatibleRole(remaining[0], user) : { role: 'client', partnerType: 'none' };
            await User.updateOne({ _id: user._id }, { $set: { role: next.role, partnerType: next.partnerType, isApproved: remaining[0]?.status === 'approved' } });
        }
    }

    return {
        record,
        accountDeleted: deleteAccount,
        keptBecause: history,
        email: user.email,
        name: user.name || '',
        app: declinedApp,
        appName: APP_NAMES[declinedApp],
        signupWhere: SIGNUP_WHERE[declinedApp]
    };
}

/** The most recent decline for this email whose password matches (only for accounts that were removed). */
async function declinedForLogin(email, password, bcrypt) {
    const records = await DeclinedApplication.find({ email: String(email).trim().toLowerCase(), accountDeleted: true })
        .select('+passwordHash').sort({ declinedAt: -1 }).limit(3);
    for (const record of records) {
        if (record.passwordHash && await bcrypt.compare(String(password), record.passwordHash)) return record;
    }
    return null;
}

function declinedMessage(record) {
    const appName = APP_NAMES[record.app] || 'Airgo';
    const next = record.accountDeleted
        ? 'You can sign up again with this email after fixing this.'
        : 'Fix this, then submit your application again.';
    return `Your ${appName} application was not approved. Reason: ${record.reason} ${next}`;
}

module.exports = { APP_NAMES, DeclineError, declineApplication, declinedForLogin, declinedMessage };
