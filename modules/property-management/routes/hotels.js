const express = require('express');
const router = express.Router();
const Hotel = require('../../../models/hotel');
const { authMiddleware, hotelPartnerOrAdminMiddleware } = require('../../../middleware/auth');
const { parseStayDates, parseRoomCount, remainingRooms, stayPrice } = require('../../../utils/stayPricing');

// GET all available hotels
router.get('/', async (req, res) => {
    try {
        const User = require('../../../models/user');
        const inactivePartners = await User.find({ role: 'partner', $or: [{ isDeleted: true }, { isActive: false }] }, '_id');
        const inactivePartnerIds = inactivePartners.map(p => p._id.toString());

        // One-time migration to ensure existing live hotels are visible
        await Hotel.updateMany({ isApproved: { $exists: false } }, { $set: { isApproved: true } });

        const hotels = await Hotel.find({ 
            availableRooms: { $gt: 0 },
            partnerId: { $nin: inactivePartnerIds },
            isApproved: true
        }).sort({ createdAt: -1 }).lean();

        // 🟢 FIX FOR BUG 1: Map the actual room name instead of generic hotel name
        const Room = require('../../../models/room');
        
        // Fetch partner types
        const partnerIds = [...new Set(hotels.map(h => h.partnerId))];
        const partners = await User.find({ _id: { $in: partnerIds } }, '_id partnerType');
        const partnerTypeMap = {};
        partners.forEach(p => {
            partnerTypeMap[p._id.toString()] = p.partnerType || 'hotel';
        });

        for (let hotel of hotels) {
            hotel.partnerType = partnerTypeMap[hotel.partnerId] || 'hotel';
            const isApt = hotel.partnerType === 'apartment' || 
                          (hotel.name && (hotel.name.toLowerCase().includes('apartment') || hotel.name.toLowerCase().includes('homes') || hotel.name.toLowerCase().includes('shortlet')));
            if (isApt) {
                hotel.partnerType = 'apartment';
            }
        }

        res.status(200).json(hotels);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST a new hotel (Superadmin/Partner)
router.post('/', authMiddleware, hotelPartnerOrAdminMiddleware, async (req, res) => {
    try {
        const { name, partnerId, pricePerNight } = req.body;
        if (!name || !partnerId || !pricePerNight) {
            return res.status(400).json({ error: 'Missing required fields: name, partnerId, or pricePerNight.' });
        }
        const isAdmin = ['admin', 'superadmin'].includes(req.user.role);
        if (!isAdmin && String(partnerId) !== String(req.user._id)) {
            return res.status(403).json({ error: 'You can only create properties for your own partner account.' });
        }
        const newHotel = new Hotel({ ...req.body, partnerId: isAdmin ? partnerId : String(req.user._id) });
        const savedHotel = await newHotel.save();
        res.status(201).json(savedHotel);
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

// GET a single hotel and its approved rooms
router.get('/:id', async (req, res) => {
    try {
        const hotel = await Hotel.findOne({ _id: req.params.id, isApproved: true }).lean();
        if (!hotel) {
            return res.status(404).json({ message: 'Hotel not found' });
        }
        
        const User = require('../../../models/user');
        const partner = await User.findById(hotel.partnerId, 'partnerType').lean();
        if (partner && partner.partnerType) {
            hotel.partnerType = partner.partnerType;
        }

        const isApt = hotel.partnerType === 'apartment' || 
                      (hotel.name && (hotel.name.toLowerCase().includes('apartment') || hotel.name.toLowerCase().includes('homes') || hotel.name.toLowerCase().includes('shortlet')));
        if (isApt) {
            hotel.partnerType = 'apartment';
        }
        
        const Room = require('../../../models/room');
        const rooms = await Room.find({ hotelName: hotel.name, partnerId: hotel.partnerId,
            isApproved: true, isActive: { $ne: false } }).lean();

        let dates = null;
        let nights = null;
        let roomCount = 1;
        if (req.query.checkIn || req.query.checkOut) {
            ({ dates, nights } = parseStayDates(req.query.checkIn, req.query.checkOut));
            roomCount = parseRoomCount(req.query.rooms);
        }
        hotel.rooms = rooms.map(room => ({ ...room,
            roomsLeft: dates ? remainingRooms(room, dates) : Number(room.totalAllocated) || 0,
            stayPrice: dates ? stayPrice(room, nights, roomCount) : null
        }));
        hotel.photos = [...new Set([hotel.image, ...rooms.flatMap(room => [room.image, ...(room.images || [])])].filter(Boolean))];
        res.status(200).json(hotel);
    } catch (err) {
        res.status(err.message.includes('dates') || err.message.includes('rooms must') ? 400 : 500).json({ error: err.message });
    }
});

// DELETE a hotel
router.delete('/:id', authMiddleware, hotelPartnerOrAdminMiddleware, async (req, res) => {
    try {
        const hotel = await Hotel.findById(req.params.id);
        if (hotel) {
            const isAdmin = ['admin', 'superadmin'].includes(req.user.role);
            if (!isAdmin && String(hotel.partnerId) !== String(req.user._id)) {
                return res.status(403).json({ error: 'You can only delete your own property.' });
            }
            const Room = require('../../../models/room');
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
