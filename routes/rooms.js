const express = require('express');
const router = express.Router();
const Room = require('../models/room');

// 🟢 1. GET ALL ROOMS (Global Fetch for the Client Search Page)
router.get('/', async (req, res) => {
    try {
        const User = require('../models/user');
        const deletedPartners = await User.find({ role: 'partner', isDeleted: true }, '_id');
        const deletedPartnerIds = deletedPartners.map(p => p._id.toString());

        const rooms = await Room.find({ partnerId: { $nin: deletedPartnerIds } });
        res.status(200).json(rooms);
    } catch (error) {
        res.status(500).json({ message: "Error fetching rooms", error: error.message });
    }
});

// 🟢 2. CREATE A NEW ROOM TIER (Triggered by the Partner Dashboard)
router.post('/', async (req, res) => {
    try {
        // We strictly pull the fields defined in our new schema
        const { partnerId, hotelName, hotelAddress, name, pricePerNight, totalAllocated, amenities, image } = req.body;

        const newRoom = new Room({
            partnerId,
            hotelName,
            hotelAddress,
            name,
            pricePerNight: Number(pricePerNight),
            totalAllocated: Number(totalAllocated),
            amenities,
            image
        });

        const savedRoom = await newRoom.save();
        res.status(201).json({ message: "Room category published!", room: savedRoom });
    } catch (error) {
        res.status(500).json({ message: "Error creating room tier", error: error.message });
    }
});

// 🟢 3. GET ALL ROOMS FOR A SPECIFIC PARTNER (Secures the Partner Dashboard Inventory Tab)
router.get('/partner/:partnerId', async (req, res) => {
    try {
        const rooms = await Room.find({ partnerId: req.params.partnerId });
        res.status(200).json(rooms);
    } catch (error) {
        res.status(500).json({ message: "Error fetching partner inventory", error: error.message });
    }
});

// 🟢 4. GET A SINGLE ROOM BY ID (For the Client Checkout Modal)
router.get('/:id', async (req, res) => {
    try {
        const room = await Room.findById(req.params.id);
        if (!room) return res.status(404).json({ message: "Room tier not found" });
        res.status(200).json(room);
    } catch (error) {
        res.status(500).json({ message: "Error fetching room details", error: error.message });
    }
});

// 🟢 5. UPDATE ROOM ALLOCATION OR DISCOUNT (Partner Dashboard)
router.put('/:id', async (req, res) => {
    try {
        const updates = {};
        if (req.body.totalAllocated !== undefined) updates.totalAllocated = Number(req.body.totalAllocated);
        if (req.body.discountPercentage !== undefined) updates.discountPercentage = Number(req.body.discountPercentage);

        const updatedRoom = await Room.findByIdAndUpdate(req.params.id, updates, { new: true });
        res.status(200).json({ message: "Room updated!", room: updatedRoom });
    } catch (error) {
        res.status(500).json({ message: "Error updating room", error: error.message });
    }
});

module.exports = router;