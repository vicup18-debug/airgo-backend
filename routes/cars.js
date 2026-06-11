const express = require('express');
const router = express.Router();
const Car = require('../models/cars');
const jwt = require('jsonwebtoken');
const User = require('../models/user');

// Helper to get authenticated user from authorization header
async function getAuthUser(req) {
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return null;
        }
        const token = authHeader.split(' ')[1];
        const JWT_SECRET = process.env.JWT_SECRET || 'airgo_secret_key';
        const decoded = jwt.verify(token, JWT_SECRET);
        if (!decoded || !decoded.userId) {
            return null;
        }
        return await User.findById(decoded.userId);
    } catch (err) {
        return null;
    }
}

// GET all available cars (Securely redacts netPrice for non-admin/non-partner users)
router.get('/', async (req, res) => {
    try {
        const deletedPartners = await User.find({ role: 'partner', isDeleted: true }, '_id');
        const deletedPartnerIds = deletedPartners.map(p => p._id.toString());

        const user = await getAuthUser(req);
        const isAdminOrPartner = user && (user.role === 'admin' || user.role === 'partner');

        let query = { 
            available: true,
            partnerId: { $nin: deletedPartnerIds }
        };

        let cars;
        if (isAdminOrPartner) {
            cars = await Car.find(query).sort({ createdAt: -1 });
        } else {
            cars = await Car.find(query).select('-netPrice').sort({ createdAt: -1 });
        }
        res.status(200).json(cars);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST a new car (Superadmin/Partner)
router.post('/', async (req, res) => {
    try {
        const carData = { ...req.body };
        let isShuttle = carData.vehicleCategory === 'shuttle';
        if (!isShuttle && carData.partnerId) {
            const partner = await User.findById(carData.partnerId);
            isShuttle = partner && (partner.partnerType === 'shuttle' || partner.partnerType === 'airport-shuttle');
        }

        if (isShuttle) {
            carData.vehicleCategory = 'shuttle';
            carData.commissionPercentage = 10;
            carData.markupPercentage = undefined;
            const retail = carData.retailPrice !== undefined ? Number(carData.retailPrice) : (carData.netPrice !== undefined ? Number(carData.netPrice) : 0);
            carData.retailPrice = retail;
            carData.price = retail;
            carData.netPrice = Math.round(retail * 0.90);
        } else {
            carData.vehicleCategory = 'car';
            carData.markupPercentage = 15;
            carData.commissionPercentage = undefined;
            const net = carData.netPrice !== undefined ? Number(carData.netPrice) : (carData.retailPrice !== undefined ? Math.round(Number(carData.retailPrice) / 1.15) : 0);
            carData.netPrice = net;
            carData.retailPrice = Math.round(net * 1.15);
            carData.price = carData.retailPrice;
        }

        const newCar = new Car(carData);
        const savedCar = await newCar.save();
        res.status(201).json(savedCar);
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

// DELETE a car
router.delete('/:id', async (req, res) => {
    try {
        await Car.findByIdAndDelete(req.params.id);
        res.status(200).json({ message: 'Car removed successfully' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// UPDATE CAR ALLOCATION, DISCOUNT, OR DETAILS (Partner & Admin Dashboard)
router.put('/:id', async (req, res) => {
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

            if (isShuttle) {
                updates.vehicleCategory = 'shuttle';
                updates.commissionPercentage = 10;
                updates.markupPercentage = undefined;
                const retail = req.body.retailPrice !== undefined ? Number(req.body.retailPrice) : (req.body.netPrice !== undefined ? Number(req.body.netPrice) : 0);
                updates.retailPrice = retail;
                updates.price = retail;
                updates.netPrice = Math.round(retail * 0.90);
            } else {
                updates.vehicleCategory = 'car';
                updates.markupPercentage = 15;
                updates.commissionPercentage = undefined;
                const net = req.body.netPrice !== undefined ? Number(req.body.netPrice) : (req.body.retailPrice !== undefined ? Math.round(Number(req.body.retailPrice) / 1.15) : 0);
                updates.netPrice = net;
                updates.retailPrice = Math.round(net * 1.15);
                updates.price = updates.retailPrice;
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

        const updatedCar = await Car.findByIdAndUpdate(req.params.id, updates, { new: true });
        res.status(200).json({ message: "Car updated!", car: updatedCar });
    } catch (error) {
        res.status(500).json({ message: "Error updating car", error: error.message });
    }
});

module.exports = router;