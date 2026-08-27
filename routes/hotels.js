const express = require('express');
const router = express.Router();
const Hotel = require('../models/hotel');
const { authMiddleware, superadminMiddleware } = require('../middleware/auth');

// GET all available hotels
router.get('/', async (req, res) => {
    try {
        const User = require('../models/user');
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
        const Room = require('../models/room');
        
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
                if (typeof hotel.amenities === 'string') {
                    hotel.amenities = hotel.amenities.split(',').map(a => a.trim()).filter(a => !a.toLowerCase().includes('pool')).join(', ');
                } else if (Array.isArray(hotel.amenities)) {
                    hotel.amenities = hotel.amenities.filter(a => !a.toLowerCase().includes('pool'));
                }
            }
        }

        res.status(200).json(hotels);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST a new hotel (Superadmin/Partner)
router.post('/', authMiddleware, async (req, res) => {
    try {
        const { name, partnerId, pricePerNight } = req.body;
        if (!name || !partnerId || !pricePerNight) {
            return res.status(400).json({ error: 'Missing required fields: name, partnerId, or pricePerNight.' });
        }
        const newHotel = new Hotel(req.body);
        const savedHotel = await newHotel.save();
        res.status(201).json(savedHotel);
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

// GET a single hotel and its approved rooms
router.get('/:id', async (req, res) => {
    try {
        const hotel = await Hotel.findById(req.params.id).lean();
        if (!hotel) {
            return res.status(404).json({ message: 'Hotel not found' });
        }
        
        const User = require('../models/user');
        const partner = await User.findById(hotel.partnerId, 'partnerType').lean();
        if (partner && partner.partnerType) {
            hotel.partnerType = partner.partnerType;
        }

        const isApt = hotel.partnerType === 'apartment' || 
                      (hotel.name && (hotel.name.toLowerCase().includes('apartment') || hotel.name.toLowerCase().includes('homes') || hotel.name.toLowerCase().includes('shortlet')));
        if (isApt) {
            hotel.partnerType = 'apartment';
            if (typeof hotel.amenities === 'string') {
                hotel.amenities = hotel.amenities.split(',').map(a => a.trim()).filter(a => !a.toLowerCase().includes('pool')).join(', ');
            } else if (Array.isArray(hotel.amenities)) {
                hotel.amenities = hotel.amenities.filter(a => !a.toLowerCase().includes('pool'));
            }
        }
        
        const Room = require('../models/room');
        const rooms = await Room.find({ hotelName: hotel.name, partnerId: hotel.partnerId }).lean();
        
        if (isApt) {
            rooms.forEach(r => {
                if (typeof r.amenities === 'string') {
                    r.amenities = r.amenities.split(',').map(a => a.trim()).filter(a => !a.toLowerCase().includes('pool')).join(', ');
                } else if (Array.isArray(r.amenities)) {
                    r.amenities = r.amenities.filter(a => !a.toLowerCase().includes('pool'));
                }
            });
        }
        
        hotel.rooms = rooms;
        res.status(200).json(hotel);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// DELETE a hotel
router.delete('/:id', authMiddleware, async (req, res) => {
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