const express = require('express');
const router = express.Router();
const Room = require('../../../models/room');
const { authMiddleware, superadminMiddleware, hotelPartnerOrAdminMiddleware } = require('../../../middleware/auth');

// 🟢 1. GET ALL ROOMS (Global Fetch for the Client Search Page)
router.get('/', async (req, res) => {
    try {
        const User = require('../../../models/user');
        const inactivePartners = await User.find({ role: 'partner', $or: [{ isDeleted: true }, { isActive: false }] }, '_id');
        const inactivePartnerIds = inactivePartners.map(p => p._id.toString());

        const rooms = await Room.find({ partnerId: { $nin: inactivePartnerIds }, isApproved: true, isActive: { $ne: false } }).lean();
        
        // Lookup partner accounts to map partnerType
        const partnerIds = [...new Set(rooms.map(r => r.partnerId))];
        const partners = await User.find({ _id: { $in: partnerIds } }, '_id partnerType');
        
        const partnerTypeMap = {};
        partners.forEach(p => {
            partnerTypeMap[p._id.toString()] = p.partnerType || 'hotel';
        });

        const roomsWithPartnerType = rooms.map(r => {
            const isApt = partnerTypeMap[r.partnerId.toString()] === 'apartment' || 
                          (r.hotelName && (r.hotelName.toLowerCase().includes('apartment') || r.hotelName.toLowerCase().includes('homes') || r.hotelName.toLowerCase().includes('shortlet'))) ||
                          (r.name && (r.name.toLowerCase().includes('apartment') || r.name.toLowerCase().includes('homes') || r.name.toLowerCase().includes('shortlet')));
            
            return {
                ...r,
                partnerType: isApt ? 'apartment' : (partnerTypeMap[r.partnerId.toString()] || 'hotel')
            };
        });

        res.status(200).json(roomsWithPartnerType);
    } catch (error) {
        res.status(500).json({ message: "Error fetching rooms", error: error.message });
    }
});

// 🟢 1.5 GET ALL ROOMS GLOBALLY (Admin Dashboard)
router.get('/all-admin', async (req, res) => {
    try {
        const rooms = await Room.find().lean();
        const User = require('../../../models/user');
        
        // Lookup partner accounts to map partnerType
        const partnerIds = [...new Set(rooms.map(r => r.partnerId))];
        const partners = await User.find({ _id: { $in: partnerIds } }, '_id partnerType');
        
        const partnerTypeMap = {};
        partners.forEach(p => {
            partnerTypeMap[p._id.toString()] = p.partnerType || 'hotel';
        });

        const roomsWithPartnerType = rooms.map(r => {
            const isApt = partnerTypeMap[r.partnerId?.toString()] === 'apartment' || 
                          (r.hotelName && (r.hotelName.toLowerCase().includes('apartment') || r.hotelName.toLowerCase().includes('homes') || r.hotelName.toLowerCase().includes('shortlet'))) ||
                          (r.name && (r.name.toLowerCase().includes('apartment') || r.name.toLowerCase().includes('homes') || r.name.toLowerCase().includes('shortlet')));
            
            return {
                ...r,
                partnerType: isApt ? 'apartment' : (partnerTypeMap[r.partnerId?.toString()] || 'hotel')
            };
        });

        res.status(200).json(roomsWithPartnerType);
    } catch (error) {
        res.status(500).json({ message: "Error fetching all rooms", error: error.message });
    }
});

// 🟢 2. CREATE A NEW ROOM TIER (Triggered by the Partner Dashboard)
router.post('/', authMiddleware, hotelPartnerOrAdminMiddleware, async (req, res) => {
    try {
        const { partnerId, hotelName, hotelAddress, city, state, country, name, netPrice, totalAllocated, amenities, description, image, images, previewImage, isRefundable } = req.body;
        
        if (!partnerId || !netPrice || !totalAllocated) {
            return res.status(400).json({ error: 'Missing required fields: partnerId, netPrice, or totalAllocated.' });
        }

        const isAdmin = ['admin', 'superadmin'].includes(req.user.role);
        if (!isAdmin && String(partnerId) !== String(req.user._id)) {
            return res.status(403).json({ error: 'You can only create rooms for your own partner account.' });
        }
        const ownerPartnerId = isAdmin ? partnerId : String(req.user._id);

        // Commented out standard 10% platform markup/commission: Math.round(Number(netPrice) * 1.10)
        const calculatedPricePerNight = Number(netPrice);
        const finalHotelName = hotelName || 'Premium Hotel';
        const finalIsRefundable = isRefundable !== undefined ? (isRefundable === true || isRefundable === 'true') : true;

        const newRoom = new Room({
            partnerId: ownerPartnerId,
            hotelName: finalHotelName,
            hotelAddress,
            city,
            state,
            country: country || 'Nigeria',
            name: name || 'Premium Room',
            netPrice: Number(netPrice),
            pricePerNight: calculatedPricePerNight,
            markupPercentage: 0,
            totalAllocated: Number(totalAllocated) || 1,
            amenities,
            description,
            image: image || 'https://images.unsplash.com/photo-1566073771259-6a8506099945?auto=format&fit=crop&w=800&q=80',
            images: images && images.length > 0 && images[0] !== '' ? images : ['https://images.unsplash.com/photo-1566073771259-6a8506099945?auto=format&fit=crop&w=800&q=80'],
            previewImage: previewImage || 'https://images.unsplash.com/photo-1566073771259-6a8506099945?auto=format&fit=crop&w=800&q=80',
            isRefundable: finalIsRefundable
        });

        const savedRoom = await newRoom.save();

        // 🟢 AUTO-CREATE HOTEL IF IT DOES NOT EXIST
        const Hotel = require('../../../models/hotel');
        const existingHotel = await Hotel.findOne({ name: finalHotelName, partnerId: ownerPartnerId });
        if (!existingHotel) {
            const newHotel = new Hotel({
                name: finalHotelName,
                location: hotelAddress || 'Nigeria',
                city,
                state,
                country: country || 'Nigeria',
                pricePerNight: calculatedPricePerNight,
                image: image || 'https://images.unsplash.com/photo-1566073771259-6a8506099945?auto=format&fit=crop&w=800&q=80',
                description: description || '',
                amenities: amenities || '',
                availableRooms: Number(totalAllocated) || 1,
                partnerId: ownerPartnerId,
                isApproved: false,
                isRefundable: finalIsRefundable
            });
            await newHotel.save();
        } else {
            // Update hotel's pricePerNight if this new room has a lower price
            if (calculatedPricePerNight < existingHotel.pricePerNight) {
                existingHotel.pricePerNight = calculatedPricePerNight;
            }
            if (isRefundable !== undefined) {
                existingHotel.isRefundable = finalIsRefundable;
            }
            await existingHotel.save();
        }

        const io = req.app.get('io');
        if (io) {
            io.emit('new_room_approval_request', savedRoom);
        }

        res.status(201).json({ message: "Room category published!", room: savedRoom });
    } catch (error) {
        res.status(500).json({ message: "Error creating room tier", error: error.message });
    }
});

// 🟢 3. GET ALL ROOMS FOR A SPECIFIC PARTNER (Secures the Partner Dashboard Inventory Tab)
router.get('/partner/:partnerId', authMiddleware, hotelPartnerOrAdminMiddleware, async (req, res) => {
    try {
        const isAdmin = ['admin', 'superadmin'].includes(req.user.role);
        if (!isAdmin && String(req.params.partnerId) !== String(req.user._id)) {
            return res.status(403).json({ message: 'You can only view your own inventory.' });
        }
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

// 🟢 5. UPDATE ROOM ALLOCATION, DISCOUNT, OR DETAILS (Partner & Admin Dashboard)
router.put('/:id', authMiddleware, hotelPartnerOrAdminMiddleware, async (req, res) => {
    try {
        const existingRoom = await Room.findById(req.params.id);
        if (!existingRoom) return res.status(404).json({ message: 'Room tier not found' });
        const isAdmin = ['admin', 'superadmin'].includes(req.user.role);
        if (!isAdmin && String(existingRoom.partnerId) !== String(req.user._id)) {
            return res.status(403).json({ message: 'You can only update your own room inventory.' });
        }
        const updates = {};
        if (req.body.hotelName !== undefined) updates.hotelName = req.body.hotelName;
        if (req.body.hotelAddress !== undefined) updates.hotelAddress = req.body.hotelAddress;
        if (req.body.name !== undefined) updates.name = req.body.name;
        if (req.body.city !== undefined) updates.city = req.body.city;
        if (req.body.state !== undefined) updates.state = req.body.state;
        if (req.body.netPrice !== undefined) {
            updates.netPrice = Number(req.body.netPrice);
            updates.markupPercentage = 0; // Commented out commission/markup
            updates.pricePerNight = updates.netPrice; // Math.round(updates.netPrice * 1.10);
        }
        if (req.body.totalAllocated !== undefined) updates.totalAllocated = Number(req.body.totalAllocated);
        if (req.body.discountPercentage !== undefined) updates.discountPercentage = Number(req.body.discountPercentage);
        if (req.body.amenities !== undefined) updates.amenities = req.body.amenities;
        if (req.body.description !== undefined) updates.description = req.body.description;
        if (req.body.image !== undefined) updates.image = req.body.image;
        if (req.body.images !== undefined) updates.images = req.body.images;
        if (req.body.previewImage !== undefined) updates.previewImage = req.body.previewImage;
        if (req.body.isActive !== undefined) updates.isActive = req.body.isActive === true || req.body.isActive === 'true';
        if (req.body.isRefundable !== undefined) updates.isRefundable = req.body.isRefundable === true || req.body.isRefundable === 'true';

        const updatedRoom = await Room.findByIdAndUpdate(req.params.id, updates, { new: true });
        
        // Also update matching Hotel details if it exists
        const Hotel = require('../../../models/hotel');
        const hotelNameToCheck = updates.hotelName || (updatedRoom ? updatedRoom.hotelName : null);
        if (hotelNameToCheck) {
            const hotel = await Hotel.findOne({ name: hotelNameToCheck, partnerId: updatedRoom.partnerId });
            if (hotel) {
                if (updates.pricePerNight !== undefined) {
                    const allRooms = await Room.find({ hotelName: hotelNameToCheck, partnerId: updatedRoom.partnerId });
                    let lowest = updates.pricePerNight;
                    allRooms.forEach(r => {
                        if (r._id.toString() !== req.params.id && r.pricePerNight < lowest) {
                            lowest = r.pricePerNight;
                        }
                    });
                    hotel.pricePerNight = lowest;
                }
                if (updates.hotelAddress) hotel.location = updates.hotelAddress;
                if (updates.city) hotel.city = updates.city;
                if (updates.state) hotel.state = updates.state;
                if (updates.image) hotel.image = updates.image;
                if (updates.description) hotel.description = updates.description;
                if (updates.isRefundable !== undefined) hotel.isRefundable = updates.isRefundable;
                await hotel.save();
            }
        }

        res.status(200).json({ message: "Room updated!", room: updatedRoom });
    } catch (error) {
        res.status(500).json({ message: "Error updating room", error: error.message });
    }
});

// 🟢 GET UNAPPROVED ROOMS (Superadmin Dashboard)
router.get('/unapproved/all', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        const rooms = await Room.find({ isApproved: false }).lean();
        
        // Lookup partner accounts to map partnerType
        const User = require('../../../models/user');
        const partnerIds = [...new Set(rooms.map(r => r.partnerId))];
        const partners = await User.find({ _id: { $in: partnerIds } }, '_id partnerType');
        
        const partnerTypeMap = {};
        partners.forEach(p => {
            partnerTypeMap[p._id.toString()] = p.partnerType || 'hotel';
        });

        const roomsWithPartnerType = rooms.map(r => ({
            ...r,
            partnerType: partnerTypeMap[r.partnerId.toString()] || 'hotel'
        }));

        res.status(200).json(roomsWithPartnerType);
    } catch (error) {
        res.status(500).json({ message: "Error fetching unapproved rooms", error: error.message });
    }
});

// 🟢 APPROVE A ROOM CATEGORY (Superadmin Dashboard)
router.put('/:id/approve', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        const updatedRoom = await Room.findByIdAndUpdate(req.params.id, { isApproved: true }, { new: true });
        
        // Approve the parent hotel as well if it's not already
        if (updatedRoom) {
            const Hotel = require('../../../models/hotel');
            await Hotel.findOneAndUpdate(
                { name: updatedRoom.hotelName, partnerId: updatedRoom.partnerId },
                { isApproved: true }
            );
        }
        
        res.status(200).json({ message: "Room category approved!", room: updatedRoom });
    } catch (error) {
        res.status(500).json({ message: "Error approving room", error: error.message });
    }
});

// 🟢 6. DELETE A ROOM CATEGORY (Superadmin cleanup & Rejection)
router.delete('/:id', authMiddleware, hotelPartnerOrAdminMiddleware, async (req, res) => {
    try {
        const room = await Room.findById(req.params.id);
        if (!room) return res.status(404).json({ message: 'Room tier not found' });
        const isAdmin = ['admin', 'superadmin'].includes(req.user.role);
        if (!isAdmin && String(room.partnerId) !== String(req.user._id)) {
            return res.status(403).json({ message: 'You can only delete your own room inventory.' });
        }
        await Room.findByIdAndDelete(req.params.id);
        res.status(200).json({ message: "Room category deleted successfully!" });
    } catch (error) {
        res.status(500).json({ message: "Error deleting room category", error: error.message });
    }
});

module.exports = router;
