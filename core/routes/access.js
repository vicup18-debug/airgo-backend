const express = require('express');
const AppMembership = require('../../models/appMembership');
const User = require('../../models/user');
const Car = require('../../models/cars');
const VehiclePartnerProfile = require('../../models/vehiclePartnerProfile');
const { authMiddleware, superadminMiddleware } = require('../../middleware/auth');
const {
    compatibleRole,
    createMembership,
    isRoleAllowed,
    membershipSummary,
    membershipsForUser,
    normalizeApp,
    profileForRegistration
} = require('../../services/appAccess');
const { saveRegistrationDocument } = require('../../utils/registrationDocuments');

const router = express.Router();

function publicUser(user, membership) {
    const effective = compatibleRole(membership, user);
    return {
        id: String(user._id),
        _id: String(user._id),
        name: user.name,
        email: user.email,
        phone: user.phoneNumber || '',
        phoneNumber: user.phoneNumber || '',
        businessName: user.businessName || '',
        isActive: user.isActive !== false,
        isDeleted: user.isDeleted === true,
        isEmailVerified: user.isEmailVerified === true,
        isApproved: membership?.status === 'approved',
        membershipRole: membership?.role,
        app: membership?.app,
        ...effective
    };
}

router.get('/', authMiddleware, async (req, res) => {
    const memberships = await membershipsForUser(req.identity || req.user);
    res.json({ memberships: memberships.map(membershipSummary) });
});

router.get('/session/:app', authMiddleware, async (req, res) => {
    const app = normalizeApp(req.params.app);
    if (!app) return res.status(400).json({ code: 'INVALID_APP', message: 'Unknown Airgo application.' });
    const memberships = await membershipsForUser(req.identity || req.user, app);
    const membership = memberships.find(item => item.status === 'approved') || memberships[0];
    if (!membership) {
        return res.status(403).json({
            code: 'APP_ENROLLMENT_REQUIRED',
            message: `This account is not enrolled in the ${app} app.`,
            app
        });
    }
    if (!['approved', 'pending'].includes(membership.status)) {
        return res.status(403).json({
            code: `APP_ACCESS_${membership.status.toUpperCase()}`,
            message: `Your ${app} application is ${membership.status}.`,
            membership: membershipSummary(membership)
        });
    }
    res.json({ user: publicUser(req.identity || req.user, membership), membership: membershipSummary(membership) });
});

router.post('/enroll', authMiddleware, async (req, res) => {
    try {
        const app = normalizeApp(req.body.app);
        const role = String(req.body.role || '').trim().toLowerCase();
        if (!app || app === 'client' || !isRoleAllowed(app, role)) {
            return res.status(400).json({ code: 'INVALID_APP_ROLE', message: 'Invalid app and role combination.' });
        }

        // Taxi drivers and dispatch riders must send a photo of their car or bike (Airgo checks it).
        if (app === 'vehicle' && ['driver', 'dispatcher'].includes(role) && !req.body.vehiclePhotoDataUrl) {
            return res.status(400).json({
                code: 'VEHICLE_PHOTO_REQUIRED',
                message: 'Add a photo of your bike or car with the number plate showing. If you can\'t see where to add it, update Airgo Drive from the Play Store, or sign up at airgo.ng/join.'
            });
        }

        const identity = req.identity || req.user;
        const current = await membershipsForUser(identity, app);
        const existing = current.find(item => item.role === role);
        if (existing) {
            return res.status(409).json({
                code: `APP_ACCESS_${existing.status.toUpperCase()}`,
                message: `This ${role} enrollment is already ${existing.status}.`,
                membership: membershipSummary(existing)
            });
        }

        const enrollmentBody = { ...req.body };
        if (app === 'property') {
            enrollmentBody.idDocumentUrl = await saveRegistrationDocument(req.body.idDocumentDataUrl, 'partner-id');
            enrollmentBody.cacCertificateUrl = await saveRegistrationDocument(req.body.cacCertificateDataUrl, 'partner-cac');
        }
        if (app === 'vehicle') {
            if (req.body.idDocumentDataUrl) {
                enrollmentBody.idDocumentUrl = await saveRegistrationDocument(req.body.idDocumentDataUrl, 'vehicle-id');
            }
            if (req.body.driversLicenseDataUrl) {
                enrollmentBody.driversLicenseUrl = await saveRegistrationDocument(req.body.driversLicenseDataUrl, 'vehicle-license');
            }
            if (req.body.vehicleRegistrationDataUrl) {
                enrollmentBody.vehicleRegistrationDocumentUrl = await saveRegistrationDocument(req.body.vehicleRegistrationDataUrl, 'vehicle-registration');
            }
            if (req.body.roadworthinessDataUrl) {
                enrollmentBody.roadworthinessDocumentUrl = await saveRegistrationDocument(req.body.roadworthinessDataUrl, 'vehicle-roadworthiness');
            }
            if (req.body.insuranceDataUrl) {
                enrollmentBody.insuranceDocumentUrl = await saveRegistrationDocument(req.body.insuranceDataUrl, 'vehicle-insurance');
            }
            // Only a photo uploaded here is kept (never an address sent in the request).
            enrollmentBody.vehiclePhotoUrl = req.body.vehiclePhotoDataUrl
                ? await saveRegistrationDocument(String(req.body.vehiclePhotoDataUrl).replace(/\s+/g, ''), 'vehicle-photo') : '';
        }
        const membership = await createMembership(identity, { app, role }, {
            status: 'pending',
            metadata: {
                submittedFrom: app,
                ...(app === 'property' ? { propertyType: req.body.partnerType === 'apartment' ? 'apartment' : 'hotel' } : {})
            },
            profile: profileForRegistration(identity, { app, role }, enrollmentBody)
        });
        const application = await AppMembership.findById(membership._id).select('+applicationStatusToken');
        res.status(201).json({
            code: 'APP_ENROLLMENT_SUBMITTED',
            message: `Your ${role} application has been submitted for review.`,
            membership: membershipSummary(membership),
            applicationId: String(identity._id),
            applicationStatusToken: application.applicationStatusToken
        });
    } catch (error) {
        console.error('[enroll] failed:', error.code || '', error.message);
        res.status(error.status || 400).json({ code: error.code, message: error.message });
    }
});

router.get('/applications', authMiddleware, superadminMiddleware, async (req, res) => {
    const memberships = await AppMembership.find({ app: { $in: ['vehicle', 'property'] } })
        .populate('userId', '-password')
        .sort({ createdAt: -1 })
        .lean();
    const vehicleMemberships = memberships.filter(item => item.app === 'vehicle');
    const [vehicleProfiles, registeredCars] = await Promise.all([
        VehiclePartnerProfile.find({
            membershipId: { $in: vehicleMemberships.map(item => item._id) }
        }).lean(),
        Car.find({
            partnerId: {
                $in: vehicleMemberships
                    .map(item => item.userId?._id ? String(item.userId._id) : null)
                    .filter(Boolean)
            }
        }).sort({ createdAt: -1 }).lean()
    ]);
    const profileByMembership = new Map(
        vehicleProfiles.map(profile => [String(profile.membershipId), profile])
    );
    const carsByPartner = registeredCars.reduce((groups, car) => {
        const key = String(car.partnerId);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({
            id: String(car._id),
            name: car.name,
            type: car.type,
            vehicleNumber: car.vehicleNumber || '',
            capacity: car.capacity || '',
            features: car.features || '',
            location: car.location || '',
            retailPrice: car.retailPrice ?? car.price ?? 0,
            image: car.image || '',
            images: car.images || [],
            isApproved: car.isApproved === true,
            available: car.available !== false,
            createdAt: car.createdAt
        });
        return groups;
    }, new Map());

    res.json(memberships.map(item => {
        const userId = item.userId?._id ? String(item.userId._id) : null;
        const profile = profileByMembership.get(String(item._id));
        const vehicleApplication = item.app === 'vehicle' ? {
            profile: profile ? {
                businessName: profile.businessName || '',
                businessAddress: profile.businessAddress || '',
                city: profile.city || '',
                vehicle: profile.vehicle || {},
                documents: {
                    identity: profile.identityDocumentUrl || '',
                    driversLicense: profile.licenseDocumentUrl || '',
                    vehicleRegistration: profile.vehicleRegistrationDocumentUrl || '',
                    roadworthiness: profile.roadworthinessDocumentUrl || '',
                    insurance: profile.insuranceDocumentUrl || ''
                }
            } : null,
            cars: userId ? carsByPartner.get(userId) || [] : []
        } : {};
        return {
            ...membershipSummary(item),
            user: item.userId ? {
                id: userId,
                name: item.userId.name,
                email: item.userId.email,
                phoneNumber: item.userId.phoneNumber
            } : null,
            ...vehicleApplication,
            createdAt: item.createdAt,
            updatedAt: item.updatedAt
        };
    }));
});

router.put('/:membershipId/status', authMiddleware, superadminMiddleware, async (req, res) => {
    const status = String(req.body.status || '').toLowerCase();
    if (!['approved', 'rejected', 'suspended'].includes(status)) {
        return res.status(400).json({ message: 'Status must be approved, rejected, or suspended.' });
    }
    const updates = { status, approvedBy: req.user._id };
    if (status === 'approved') updates.approvedAt = new Date();
    if (status === 'rejected') updates.rejectedAt = new Date();
    if (status === 'suspended') updates.suspendedAt = new Date();
    const membership = await AppMembership.findByIdAndUpdate(req.params.membershipId, { $set: updates }, { new: true });
    if (!membership) return res.status(404).json({ message: 'Membership not found.' });
    if (status === 'approved' && membership.app === 'vehicle') {
        await User.findByIdAndUpdate(membership.userId, { $set: { isApproved: true } });
    }
    const user = await User.findById(membership.userId).select('-password').lean();
    res.json({ membership: membershipSummary(membership), user: user ? publicUser(user, membership) : null });
});

module.exports = router;
