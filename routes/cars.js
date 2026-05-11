const express = require('express');
const router = express.Router();
const Car = require('../models/cars');

// GET all available cars
router.get('/', async (req, res) => {
    try {
        const cars = await Car.find({ available: true }).sort({ createdAt: -1 });
        res.status(200).json(cars);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST a new car (Superadmin/Partner)
router.post('/', async (req, res) => {
    try {
        const newCar = new Car(req.body);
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

module.exports = router;