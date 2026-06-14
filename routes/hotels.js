const express = require('express');
const router = express.Router();
const Hotel = require('../models/hotel');

// GET all available hotels
router.get('/', async (req, res) => {
    try {
        const User = require('../models/user');
        const inactivePartners = await User.find({ role: 'partner', $or: [{ isDeleted: true }, { isActive: false }] }, '_id');
        const inactivePartnerIds = inactivePartners.map(p => p._id.toString());

        const hotels = await Hotel.find({ 
            availableRooms: { $gt: 0 },
            partnerId: { $nin: inactivePartnerIds }
        }).sort({ createdAt: -1 });
        res.status(200).json(hotels);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST a new hotel (Superadmin/Partner)
router.post('/', async (req, res) => {
    try {
        const newHotel = new Hotel(req.body);
        const savedHotel = await newHotel.save();
        res.status(201).json(savedHotel);
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

// DELETE a hotel
router.delete('/:id', async (req, res) => {
    try {
        const hotel = await Hotel.findById(req.params.id);
        if (hotel) {
            const Room = require('../models/room');
            await Room.deleteMany({ hotelName: hotel.name, partnerId: hotel.partnerId });
            await Hotel.findByIdAndDelete(req.params.id);
            res.status(200).json({ message: 'Hotel and matching room categories removed successfully' });
        } else {
            res.status(404).json({ message: 'Hotel not found' });
        }
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;