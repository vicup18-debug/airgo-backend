const express = require('express');
const router = express.Router();
const Car = require('../models/cars');

// GET all available cars
router.get('/', async (req, res) => {
    try {
        const User = require('../models/user');
        const deletedPartners = await User.find({ role: 'partner', isDeleted: true }, '_id');
        const deletedPartnerIds = deletedPartners.map(p => p._id.toString());

        const cars = await Car.find({ 
            available: true,
            partnerId: { $nin: deletedPartnerIds }
        }).sort({ createdAt: -1 });
        res.status(200).json(cars);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST a new car (Superadmin/Partner)
router.post('/', async (req, res) => {
    try {
        const carData = { ...req.body };
        if (carData.netPrice !== undefined) {
            const User = require('../models/user');
            const partner = await User.findById(carData.partnerId);
            const isShuttle = partner && (partner.partnerType === 'shuttle' || partner.partnerType === 'airport-shuttle');
            if (isShuttle) {
                carData.price = Number(carData.netPrice); // stated amount is the retail price
                carData.netPrice = Math.round(carData.price * 0.90); // 10% belongs to airgo
                carData.markupPercentage = 10;
            } else {
                carData.markupPercentage = 10;
                carData.price = Math.round(Number(carData.netPrice) * 1.10);
            }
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
        if (req.body.netPrice !== undefined) {
            const car = await Car.findById(req.params.id);
            const User = require('../models/user');
            const partner = car ? await User.findById(car.partnerId) : null;
            const isShuttle = partner && (partner.partnerType === 'shuttle' || partner.partnerType === 'airport-shuttle');
            if (isShuttle) {
                updates.price = Number(req.body.netPrice);
                updates.netPrice = Math.round(updates.price * 0.90);
                updates.markupPercentage = 10;
            } else {
                updates.netPrice = Number(req.body.netPrice);
                updates.markupPercentage = 10;
                updates.price = Math.round(updates.netPrice * 1.10);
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