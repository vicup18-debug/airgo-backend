const crypto = require('crypto');
const AppMembership = require('../models/appMembership');
const DriverProfile = require('../models/driverProfile');
const PropertyPartnerProfile = require('../models/propertyPartnerProfile');
const VehiclePartnerProfile = require('../models/vehiclePartnerProfile');

const APP_ALIASES = {
    client: 'client',
    rides: 'client',
    web: 'client',
    vehicle: 'vehicle',
    property: 'property',
    'hotel-partner': 'property'
};

const APP_ROLES = {
    client: ['customer'],
    vehicle: ['driver', 'dispatcher', 'fleet-manager', 'car-hire-partner'],
    property: ['property-owner', 'property-manager', 'property-staff']
};

function normalizeApp(value) {
    return APP_ALIASES[String(value || '').trim().toLowerCase()] || null;
}

function isRoleAllowed(app, role) {
    return Boolean(APP_ROLES[app]?.includes(role));
}

function roleForRegistration({ app, role, partnerType }) {
    const normalizedApp = normalizeApp(app) || (role === 'client' ? 'client' : null);
    if (normalizedApp === 'client') return { app: 'client', role: 'customer' };
    if (normalizedApp === 'property') return { app: 'property', role: 'property-owner' };
    if (normalizedApp !== 'vehicle') return null;
    if (['shuttle', 'airport-shuttle'].includes(partnerType)) return { app: 'vehicle', role: 'dispatcher' };
    if (partnerType === 'car' || role === 'partner') return { app: 'vehicle', role: 'car-hire-partner' };
    return { app: 'vehicle', role: 'driver' };
}

function legacyMemberships(user) {
    if (!user) return [];
    const status = user.isApproved === false ? 'pending' : 'approved';
    if (user.role === 'client' || user.role === 'user') {
        return [{ app: 'client', role: 'customer', status: 'approved', source: 'legacy' }];
    }
    if (user.role === 'driver') {
        const role = ['shuttle', 'airport-shuttle'].includes(user.partnerType) ? 'dispatcher' : 'driver';
        return [{ app: 'vehicle', role, status, source: 'legacy' }];
    }
    if (user.role === 'partner' && ['hotel', 'apartment'].includes(user.partnerType)) {
        return [{ app: 'property', role: 'property-owner', status, source: 'legacy' }];
    }
    if (user.role === 'partner' && ['car', 'shuttle', 'airport-shuttle'].includes(user.partnerType)) {
        const role = user.partnerType === 'car' ? 'car-hire-partner' : 'dispatcher';
        return [{ app: 'vehicle', role, status, source: 'legacy' }];
    }
    return [];
}

function mergeMemberships(stored, legacy) {
    const memberships = stored.map(item => ({ ...item, source: 'membership' }));
    const keys = new Set(memberships.map(item => `${item.app}:${item.role}`));
    for (const item of legacy) {
        if (!keys.has(`${item.app}:${item.role}`)) memberships.push(item);
    }
    return memberships;
}

async function membershipsForUser(user, app) {
    if (!user?._id) return legacyMemberships(user).filter(item => !app || item.app === app);
    const query = { userId: user._id };
    if (app) query.app = app;
    const stored = await AppMembership.find(query).lean();
    const legacy = legacyMemberships(user).filter(item => !app || item.app === app);
    return mergeMemberships(stored, legacy);
}

function compatibleRole(membership, user = {}) {
    if (!membership) return { role: user.role, partnerType: user.partnerType || 'none' };
    if (membership.app === 'client') return { role: 'client', partnerType: 'none' };
    if (membership.app === 'property') {
        return {
            role: 'partner',
            partnerType: membership.metadata?.propertyType ||
                (['hotel', 'apartment'].includes(user.partnerType) ? user.partnerType : 'hotel')
        };
    }
    if (membership.role === 'car-hire-partner' || membership.role === 'fleet-manager') {
        return { role: 'partner', partnerType: 'car' };
    }
    if (membership.role === 'dispatcher') return { role: 'driver', partnerType: 'shuttle' };
    return { role: 'driver', partnerType: 'none' };
}

function membershipSummary(membership) {
    return {
        id: membership._id ? String(membership._id) : null,
        app: membership.app,
        role: membership.role,
        status: membership.status,
        organizationId: membership.organizationId ? String(membership.organizationId) : null
    };
}

async function createMembership(user, access, options = {}) {
    if (!access || !isRoleAllowed(access.app, access.role)) throw new Error('Invalid Airgo app role.');
    const status = options.status || (access.app === 'client' ? 'approved' : 'pending');
    const membership = await AppMembership.findOneAndUpdate(
        { userId: user._id, app: access.app, role: access.role },
        {
            $setOnInsert: {
                status,
                applicationStatusToken: crypto.randomBytes(24).toString('hex'),
            metadata: options.metadata || {}
            }
        },
        { new: true, upsert: true, runValidators: true }
    );
    await upsertRoleProfile(user, membership, options.profile || {});
    return membership;
}

async function upsertRoleProfile(user, membership, profile) {
    const shared = { userId: user._id, membershipId: membership._id };
    if (membership.app === 'property') {
        return PropertyPartnerProfile.findOneAndUpdate(
            { membershipId: membership._id },
            { $set: { ...shared, ...profile } },
            { upsert: true, new: true, runValidators: true }
        );
    }
    if (membership.role === 'driver') {
        return DriverProfile.findOneAndUpdate(
            { membershipId: membership._id },
            { $set: { ...shared, ...profile } },
            { upsert: true, new: true, runValidators: true }
        );
    }
    if (membership.app === 'vehicle') {
        return VehiclePartnerProfile.findOneAndUpdate(
            { membershipId: membership._id },
            { $set: { ...shared, ...profile } },
            { upsert: true, new: true, runValidators: true }
        );
    }
    return null;
}

function profileForRegistration(user, access, body) {
    if (access.app === 'property') {
        return {
            propertyType: body.partnerType === 'apartment' ? 'apartment' : 'hotel',
            businessName: body.businessName || '',
            businessAddress: body.businessAddress || body.city || '',
            city: body.city || '',
            cacNumber: body.cacNumber || '',
            cacCertificateUrl: body.cacCertificateUrl || '',
            identityDocumentUrl: body.idDocumentUrl || '',
            bankName: body.bankName || '',
            bankCode: body.bankCode || '',
            accountNumber: body.accountNumber || '',
            accountName: body.accountName || ''
        };
    }
    if (access.role === 'driver') {
        return {
            city: body.city || '',
            licenseNumber: body.licenseNumber || '',
            licenseDocumentUrl: body.driversLicenseUrl || '',
            identityDocumentUrl: body.idDocumentUrl || '',
            vehiclePhotoUrl: body.vehiclePhotoUrl || '',
            vehicle: body.vehicle || {}
        };
    }
    return {
        businessName: body.businessName || '',
        businessAddress: body.businessAddress || body.city || '',
        city: body.city || '',
        identityDocumentUrl: body.idDocumentUrl || '',
        licenseDocumentUrl: body.driversLicenseUrl || '',
        vehicleRegistrationDocumentUrl: body.vehicleRegistrationDocumentUrl || '',
        roadworthinessDocumentUrl: body.roadworthinessDocumentUrl || '',
        insuranceDocumentUrl: body.insuranceDocumentUrl || '',
        vehiclePhotoUrl: body.vehiclePhotoUrl || '',
        vehicle: body.vehicle || {},
        bankName: body.bankName || '',
        bankCode: body.bankCode || '',
        accountNumber: body.accountNumber || '',
        accountName: body.accountName || ''
    };
}

module.exports = {
    APP_ROLES,
    compatibleRole,
    createMembership,
    isRoleAllowed,
    legacyMemberships,
    membershipSummary,
    membershipsForUser,
    normalizeApp,
    profileForRegistration,
    roleForRegistration,
    upsertRoleProfile
};
