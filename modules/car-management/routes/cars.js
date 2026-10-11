const express = require('express');
const router = express.Router();
const Car = require('../../../models/cars');
const jwt = require('jsonwebtoken');
const User = require('../../../models/user');
const { authMiddleware, requireAppAccess, superadminMiddleware } = require('../../../middleware/auth');
const { compatibleRole, createMembership, membershipsForUser, profileForRegistration } = require('../../../services/appAccess');
const { getJwtSecret } = require('../../../utils/jwtSecret');
const { saveRegistrationDocument } = require('../../../utils/registrationDocuments');

const vehicleManagerAccess = requireAppAccess(
    'vehicle',
    ['dispatcher', 'fleet-manager', 'car-hire-partner'],
    { allowPending: true }
);

async function carOwnerOrAdmin(req, res, next) {
    if (['admin', 'superadmin'].includes(req.identityRole || req.user.role)) return next();
    const car = await Car.findById(req.params.id).select('partnerId');
    if (!car) return res.status(404).json({ message: 'Car not found.' });
    if (String(car.partnerId) !== String(req.user._id)) return res.status(403).json({ message: 'You cannot manage this vehicle.' });
    next();
}

// Helper to get authenticated user from authorization header
async function getAuthUser(req) {
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return null;
        }
        const token = authHeader.split(' ')[1];
        const JWT_SECRET = getJwtSecret();
        const decoded = jwt.verify(token, JWT_SECRET);
        if (!decoded || !decoded.userId) {
            return null;
        }
        const document = await User.findById(decoded.userId);
        if (!document) return null;
        const user = document.toObject();
        if (['admin', 'superadmin'].includes(user.role)) return user;
        const memberships = await membershipsForUser(user, 'vehicle');
        const membership = memberships.find(item => item.status === 'approved');
        return membership ? { ...user, ...compatibleRole(membership, user), membershipRole: membership.role } : user;
    } catch (err) {
        return null;
    }
}

// GET all available cars (Securely redacts netPrice for non-admin/non-partner users)
router.get('/', async (req, res) => {
    try {
        const inactivePartners = await User.find({ role: 'partner', $or: [{ isDeleted: true }, { isActive: false }] }, '_id');
        const inactivePartnerIds = inactivePartners.map(p => p._id.toString());

        const user = await getAuthUser(req);
        const isAdminOrPartner = user && ((['admin', 'superadmin'].includes(user.role)) || user.role === 'partner');

        let query = { 
            available: true,
            partnerId: { $nin: inactivePartnerIds }
        };

        let cars;
        if (isAdminOrPartner) {
            cars = await Car.find(query).sort({ createdAt: -1 });
        } else {
            query.isApproved = true;
            cars = await Car.find(query).select('-netPrice -driverEmail -driverPhone').sort({ createdAt: -1 });
        }
        res.status(200).json(cars);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Partner-facing inventory. Unlike the public catalogue, this includes unavailable and pending-approval cars.
router.get('/mine', authMiddleware, vehicleManagerAccess, async (req, res) => {
    try {
        const partnerId = String(req.user._id);
        const cars = await Car.find({ partnerId }).sort({ createdAt: -1 });
        res.status(200).json(cars);
    } catch (error) {
        res.status(500).json({ message: 'Error fetching your vehicles.', error: error.message });
    }
});

router.post('/uploads', authMiddleware, vehicleManagerAccess, async (req, res) => {
    try {
        const url = await saveRegistrationDocument(req.body.dataUrl, `vehicle-${req.user._id}`);
        res.status(201).json({ url });
    } catch (error) {
        res.status(400).json({ message: error.message });
    }
});

// GET one approved, available car for client booking screens.
router.get('/:id', async (req, res, next) => {
    // Named routes below (for example /unapproved/all) must keep handling their own requests.
    if (!/^[a-f\d]{24}$/i.test(req.params.id)) return next();
    try {
        const car = await Car.findOne({ _id: req.params.id, available: true, isApproved: true })
            .select('-netPrice -driverEmail -driverPhone');
        if (!car) return res.status(404).json({ message: 'Car not found or unavailable.' });
        res.status(200).json(car);
    } catch (err) {
        res.status(500).json({ message: 'Error fetching car.', error: err.message });
    }
});

// Helper to handle driver creation/update
async function handleDriverAssignment(body, carData, partnerId = '') {
    if (body.driverEmail === '') {
        carData.driverId = '';
        carData.driverName = '';
        carData.driverEmail = '';
        carData.driverPhone = '';
        return;
    }
    if (body.driverEmail) {
        const email = body.driverEmail.trim().toLowerCase();
        let driverUser = await User.findOne({ email });
        const bcrypt = require('bcryptjs');
        if (!driverUser) {
            // New driver accounts need a real password from the partner; never fall back to a shared default.
            const password = typeof body.driverPassword === 'string' ? body.driverPassword : '';
            if (password.length < 8) {
                const error = new Error('Set a password of at least 8 characters for the new driver.');
                error.status = 400;
                throw error;
            }
            const salt = await bcrypt.genSalt(10);
            const hashedPassword = await bcrypt.hash(password, salt);
            driverUser = new User({
                name: body.driverName || 'Driver',
                email: email,
                password: hashedPassword,
                phoneNumber: body.driverPhone || '',
                role: 'driver',
                isEmailVerified: true,
                isActive: true,
                isApproved: false,
                partnerId: partnerId || ''
            });
            await driverUser.save();
        } else {
            // Never replace an existing customer's role or password when a fleet assigns them.
            // Vehicle access is an independent membership that still requires approval.
            if (!driverUser.phoneNumber && body.driverPhone) driverUser.phoneNumber = body.driverPhone;
            if (partnerId && !driverUser.partnerId) driverUser.partnerId = partnerId;
            await driverUser.save();
        }
        const access = { app: 'vehicle', role: 'driver' };
        await createMembership(driverUser, access, {
            status: driverUser.isApproved === true && driverUser.role === 'driver' ? 'approved' : 'pending',
            metadata: { assignedByPartnerId: partnerId || null },
            profile: profileForRegistration(driverUser, access, {
                city: body.city || driverUser.city,
                driversLicenseUrl: body.driversLicenseUrl || ''
            })
        });
        carData.driverId = driverUser._id.toString();
        carData.driverName = driverUser.name;
        carData.driverEmail = driverUser.email;
        carData.driverPhone = driverUser.phoneNumber;
    }
}

// POST a new car (Superadmin/Partner)
router.post('/', authMiddleware, vehicleManagerAccess, async (req, res) => {
    try {
        const carData = { ...req.body };
        if (!['admin', 'superadmin'].includes(req.identityRole || req.user.role)) carData.partnerId = String(req.user._id);
        let isShuttle = carData.vehicleCategory === 'shuttle';
        if (!isShuttle && carData.partnerId) {
            const partner = await User.findById(carData.partnerId);
            isShuttle = partner && (partner.partnerType === 'shuttle' || partner.partnerType === 'airport-shuttle');
        }

        carData.commissionPercentage = 11;
        carData.markupPercentage = undefined;
        if (isShuttle) {
            carData.vehicleCategory = 'shuttle';
        } else {
            carData.vehicleCategory = 'car';
        }
        const retail = carData.retailPrice !== undefined ? Number(carData.retailPrice) : 0;
        const net = carData.netPrice !== undefined ? Number(carData.netPrice) : 0;
        if (carData.netPrice !== undefined && (carData.retailPrice === undefined || carData.retailPrice === 0)) {
            carData.netPrice = net;
            carData.retailPrice = Math.round(net / 0.89);
            carData.price = carData.retailPrice;
        } else {
            carData.retailPrice = retail;
            carData.price = retail;
            carData.netPrice = Math.round(retail * 0.89);
        }

        // Intercept driver details and create/update User profile
        await handleDriverAssignment(req.body, carData, carData.partnerId);
        delete carData.driverPassword;

        const newCar = new Car(carData);
        const savedCar = await newCar.save();
        res.status(201).json(savedCar);
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

// 🟢 GET UNAPPROVED CARS (Superadmin Dashboard)
// Each car comes with its owner, so the admin can check who listed it before approving.
async function unapprovedCars(req, res) {
    try {
        const cars = await Car.find({ isApproved: false }).sort({ createdAt: -1 }).lean();
        const ownerIds = [...new Set(cars.map(car => car.partnerId).filter(id => /^[a-f\d]{24}$/i.test(String(id))))];
        const owners = await User.find({ _id: { $in: ownerIds } }).select('name email phoneNumber businessName').lean();
        const ownerById = new Map(owners.map(owner => [String(owner._id), owner]));
        res.status(200).json(cars.map(car => {
            const owner = ownerById.get(String(car.partnerId));
            return {
                ...car,
                owner: owner ? {
                    id: String(owner._id), name: owner.name, email: owner.email,
                    phone: owner.phoneNumber || '', businessName: owner.businessName || ''
                } : null
            };
        }));
    } catch (error) {
        res.status(500).json({ message: "Error fetching unapproved cars", error: error.message });
    }
}
router.get('/unapproved', authMiddleware, superadminMiddleware, unapprovedCars);
router.get('/unapproved/all', authMiddleware, superadminMiddleware, unapprovedCars);

// 🟢 APPROVE A CAR (Superadmin Dashboard)
router.put('/:id/approve', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        const updatedCar = await Car.findByIdAndUpdate(req.params.id, { isApproved: true }, { new: true });
        res.status(200).json({ message: "Car approved!", car: updatedCar });
    } catch (error) {
        res.status(500).json({ message: "Error approving car", error: error.message });
    }
});

// DELETE a car
router.delete('/:id', authMiddleware, vehicleManagerAccess, carOwnerOrAdmin, async (req, res) => {
    try {
        await Car.findByIdAndDelete(req.params.id);
        res.status(200).json({ message: 'Car removed successfully' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// UPDATE CAR ALLOCATION, DISCOUNT, OR DETAILS (Partner & Admin Dashboard)
router.put('/:id', authMiddleware, vehicleManagerAccess, carOwnerOrAdmin, async (req, res) => {
    try {
        const updates = {};
        if (req.body.name !== undefined) updates.name = req.body.name;
        if (req.body.type !== undefined) updates.type = req.body.type;
        if (req.body.vehicleCategory !== undefined) updates.vehicleCategory = req.body.vehicleCategory;

        if (req.body.netPrice !== undefined || req.body.retailPrice !== undefined) {
            const car = await Car.findById(req.params.id);
            let isShuttle = (req.body.vehicleCategory || (car && car.vehicleCategory)) === 'shuttle';
            if (!isShuttle && car && car.partnerId) {
                const partner = await User.findById(car.partnerId);
                isShuttle = partner && (partner.partnerType === 'shuttle' || partner.partnerType === 'airport-shuttle');
            }

            updates.commissionPercentage = 11;
            updates.markupPercentage = undefined;
            if (isShuttle) {
                updates.vehicleCategory = 'shuttle';
            } else {
                updates.vehicleCategory = 'car';
            }
            const retail = req.body.retailPrice !== undefined ? Number(req.body.retailPrice) : 0;
            const net = req.body.netPrice !== undefined ? Number(req.body.netPrice) : 0;
            if (req.body.netPrice !== undefined && (req.body.retailPrice === undefined || req.body.retailPrice === 0)) {
                updates.netPrice = net;
                updates.retailPrice = Math.round(net / 0.89);
                updates.price = updates.retailPrice;
            } else {
                updates.retailPrice = retail;
                updates.price = retail;
                updates.netPrice = Math.round(retail * 0.89);
            }
        }

        if (req.body.capacity !== undefined) updates.capacity = req.body.capacity;
        if (req.body.features !== undefined) updates.features = req.body.features;
        if (req.body.image !== undefined) updates.image = req.body.image;
        if (req.body.images !== undefined) updates.images = req.body.images;
        if (req.body.previewImage !== undefined) updates.previewImage = req.body.previewImage;
        if (req.body.totalAllocated !== undefined) updates.totalAllocated = Number(req.body.totalAllocated);
        if (req.body.discountPercentage !== undefined) updates.discountPercentage = Number(req.body.discountPercentage);
        if (req.body.vehicleNumber !== undefined) updates.vehicleNumber = req.body.vehicleNumber;
        if (req.body.location !== undefined) updates.location = req.body.location;
        if (req.body.state !== undefined) updates.state = req.body.state;

        // Intercept driver details update
        if (req.body.driverEmail !== undefined) {
            const currentCar = await Car.findById(req.params.id);
            const partnerId = currentCar ? currentCar.partnerId : '';
            await handleDriverAssignment(req.body, updates, partnerId);
        } else {
            if (req.body.driverName !== undefined) updates.driverName = req.body.driverName;
            if (req.body.driverPhone !== undefined) updates.driverPhone = req.body.driverPhone;
        }

        const updatedCar = await Car.findByIdAndUpdate(req.params.id, updates, { new: true });
        res.status(200).json({ message: "Car updated!", car: updatedCar });
    } catch (error) {
        if (error.status === 400) return res.status(400).json({ message: error.message });
        res.status(500).json({ message: "Error updating car", error: error.message });
    }
});

// GET the car assigned to a specific driver
router.get('/driver/:driverId', async (req, res) => {
    try {
        const car = await Car.findOne({ driverId: req.params.driverId });
        if (!car) {
            return res.status(404).json({ message: "No vehicle assigned to this driver." });
        }
        res.status(200).json(car);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
