const { storeFile, uniqueName } = require('../../../utils/fileStorage');
const { saveProfilePhoto } = require('../../../utils/registrationDocuments');
const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const Hotel = require('../../../models/hotel');
const Room = require('../../../models/room');
const Booking = require('../../../models/booking');
const User = require('../../../models/user');
const PropertyPartnerProfile = require('../../../models/propertyPartnerProfile');
const { bookingReference } = require('../../../utils/bookingRef');
const { authMiddleware, hotelPartnerMiddleware } = require('../../../middleware/auth');

router.use(authMiddleware, hotelPartnerMiddleware);

// Money already sent to the host vs. money Airgo still holds. 'Paid' means the guest paid (held in escrow).
const paidStatuses = ['Paid Out', 'Completed & Disbursed'];
// The stay is over and the payout is waiting for an Airgo admin to send it.
const payoutPendingStatuses = ['Completed & Awaiting Disbursement', 'Approved for Disbursement'];
const escrowStatuses = ['Paid', 'Paid - Escrow Secured', 'Confirmed', 'Completed', ...payoutPendingStatuses];

function money(value) {
    const number = Number(String(value || 0).replace(/[^0-9.-]/g, ''));
    return Number.isFinite(number) ? number : 0;
}

function isOwner(document, user) {
    return document && String(document.partnerId) === String(user._id);
}

function profileJson(user, partnerProfile) {
    const value = user.toObject ? user.toObject() : { ...user };
    ['password', 'verificationToken', 'verificationTokenExpires', 'resetPasswordToken', 'resetPasswordExpires', 'applicationStatusToken', 'loginAttempts', 'lockUntil'].forEach(field => delete value[field]);
    const profile = partnerProfile ? (partnerProfile.toObject ? partnerProfile.toObject() : partnerProfile) : {};
    delete profile._id;
    delete profile.userId;
    delete profile.membershipId;
    return { ...value, ...profile };
}

function roomJson(room) {
    const today = new Date().toISOString().slice(0, 10);
    const occupied = (room.bookedDates || []).find(entry => entry.date === today)?.count || 0;
    return {
        id: String(room._id),
        propertyId: room.propertyId || null,
        name: room.name,
        roomType: room.roomType || '',
        sleeps: room.sleeps || 1,
        size: room.size || '',
        pricePerNight: Number(room.pricePerNight || room.netPrice || 0),
        totalAllocated: Number(room.totalAllocated || 1),
        available: Math.max(Number(room.totalAllocated || 1) - occupied, 0),
        amenities: room.partnerAmenities || (room.amenities ? String(room.amenities).split(',').map(value => value.trim()).filter(Boolean) : []),
        images: room.images || [],
        isActive: room.isActive !== false,
        isApproved: room.isApproved === true
    };
}

function propertyJson(hotel, rooms = []) {
    return {
        id: String(hotel._id),
        type: hotel.propertyType || 'hotel',
        name: hotel.name,
        address: hotel.location,
        city: hotel.city || '',
        pricePerNight: Number(hotel.pricePerNight || 0),
        images: hotel.images?.length ? hotel.images : [hotel.image].filter(Boolean),
        amenities: hotel.partnerAmenities || [],
        checkInTime: hotel.checkInTime || '',
        checkOutTime: hotel.checkOutTime || '',
        bedrooms: hotel.bedrooms || 0,
        bathrooms: hotel.bathrooms || 0,
        maxGuests: hotel.maxGuests || 1,
        identicalUnits: hotel.identicalUnits || 1,
        isActive: hotel.isActive !== false,
        isApproved: hotel.isApproved === true,
        blockedDates: hotel.blockedDates || [],
        rooms: rooms.map(roomJson)
    };
}

async function saveDataUrl(dataUrl, prefix = 'partner') {
    if (typeof dataUrl !== 'string') throw new Error('A file is required.');
    const match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/);
    if (!match) throw new Error('Only JPEG, PNG, WebP, or PDF files are supported.');
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length > 8 * 1024 * 1024) throw new Error('Files must be 8 MB or smaller.');
    return storeFile(buffer, match[1], uniqueName(prefix), 'listings');
}

router.post('/uploads', async (req, res) => {
    try {
        const url = await saveDataUrl(req.body.dataUrl, `partner-${req.user._id}`);
        res.status(201).json({ url });
    } catch (error) {
        res.status(400).json({ message: error.message });
    }
});

router.get('/dashboard', async (req, res) => {
    const partnerId = String(req.user._id);
    // Gather all hotel and room IDs this partner owns
    const [hotelDocs, roomDocs] = await Promise.all([
        Hotel.find({ partnerId }, '_id').lean(),
        Room.find({ partnerId }, '_id').lean()
    ]);
    const propertyIds = hotelDocs.map(h => String(h._id));
    const roomIds = roomDocs.map(r => String(r._id));
    const allPropertyIds = [...new Set([...propertyIds, ...roomIds])];

    // Match bookings either by partnerId OR by itemId (handles legacy/admin-created hotels)
    const bookingQuery = allPropertyIds.length > 0
        ? { $or: [{ partnerId }, { itemId: { $in: allPropertyIds } }], status: { $ne: 'Cancelled' } }
        : { partnerId, status: { $ne: 'Cancelled' } };

    const [properties, rooms, allBookings] = await Promise.all([
        Hotel.countDocuments({ partnerId }),
        Room.countDocuments({ partnerId }),
        Booking.find(bookingQuery).sort({ createdAt: -1 }).lean()
    ]);
    const earningsBookings = allBookings.filter(b => [...paidStatuses, ...escrowStatuses].includes(b.status));
    const recentBookings = allBookings.slice(0, 10).map(b => ({
        id: String(b._id),
        reference: bookingReference(b),
        guest: b.clientName || 'Guest',
        guestEmail: b.clientEmail || '',
        guestPhone: b.clientPhone || '',
        property: b.itemName || 'Property',
        checkIn: b.checkIn,
        checkOut: b.checkOut,
        guests: b.guests || 1,
        amount: money(b.netPayout || b.totalPrice),
        totalPrice: money(b.totalPrice),
        status: b.status,
        createdAt: b.createdAt
    }));
    res.json({
        properties,
        rooms,
        bookings: allBookings.length,
        earnings: earningsBookings.reduce((total, booking) => total + money(booking.netPayout || booking.totalPrice), 0),
        recentBookings
    });
});

router.get('/bookings', async (req, res) => {
    const partnerId = String(req.user._id);
    // Gather all hotel and room IDs this partner owns
    const [hotelDocs, roomDocs] = await Promise.all([
        Hotel.find({ partnerId }, '_id').lean(),
        Room.find({ partnerId }, '_id').lean()
    ]);
    const propertyIds = hotelDocs.map(h => String(h._id));
    const roomIds = roomDocs.map(r => String(r._id));
    const allPropertyIds = [...new Set([...propertyIds, ...roomIds])];

    // Match bookings either by partnerId OR by itemId (handles legacy/admin-created hotels)
    const bookingQuery = allPropertyIds.length > 0
        ? { $or: [{ partnerId }, { itemId: { $in: allPropertyIds } }] }
        : { partnerId };

    const bookings = await Booking.find(bookingQuery).sort({ createdAt: -1 }).lean();
    res.json({
        bookings: bookings.map(b => ({
            id: String(b._id),
            reference: bookingReference(b),
            guest: b.clientName || 'Guest',
            guestEmail: b.clientEmail || '',
            guestPhone: b.clientPhone || '',
            property: b.itemName || 'Property',
            checkIn: b.checkIn,
            checkOut: b.checkOut,
            guests: b.guests || 1,
            amount: money(b.netPayout || b.totalPrice),
            totalPrice: money(b.totalPrice),
            status: b.status,
            createdAt: b.createdAt
        }))
    });
});


router.get('/listings', async (req, res) => {
    const partnerId = String(req.user._id);
    const [hotels, rooms] = await Promise.all([
        Hotel.find({ partnerId }).sort({ createdAt: -1 }).lean(),
        Room.find({ partnerId }).sort({ createdAt: -1 }).lean()
    ]);
    const properties = hotels.map(hotel => propertyJson(hotel, rooms.filter(room =>
        String(room.propertyId || '') === String(hotel._id) || (!room.propertyId && room.hotelName === hotel.name)
    )));
    res.json({ properties });
});

router.post('/properties', async (req, res) => {
    try {
        const type = req.body.type === 'shortlet' ? 'shortlet' : 'hotel';
        if (!req.body.name || !req.body.address) return res.status(400).json({ message: 'Property name and address are required.' });
        const images = Array.isArray(req.body.images) ? req.body.images.filter(Boolean) : [];
        if (type === 'shortlet' && images.length < 5) return res.status(400).json({ message: 'Shortlets require at least 5 photos.' });
        const property = await Hotel.create({
            name: req.body.name.trim(),
            location: req.body.address.trim(),
            city: req.body.city || '',
            country: 'Nigeria',
            pricePerNight: money(req.body.pricePerNight),
            image: images[0] || '/images/hotel1.jpeg',
            images,
            partnerAmenities: req.body.amenities || [],
            availableRooms: Number(req.body.identicalUnits || 1),
            partnerId: String(req.user._id),
            isApproved: false,
            propertyType: type,
            checkInTime: req.body.checkInTime || '',
            checkOutTime: req.body.checkOutTime || '',
            bedrooms: Number(req.body.bedrooms || 0),
            bathrooms: Number(req.body.bathrooms || 0),
            maxGuests: Number(req.body.maxGuests || 1),
            identicalUnits: Number(req.body.identicalUnits || 1),
            isActive: true
        });
        res.status(201).json({ property: propertyJson(property.toObject()) });
    } catch (error) {
        res.status(400).json({ message: error.message });
    }
});

router.get('/properties/:id', async (req, res) => {
    const property = await Hotel.findById(req.params.id).lean();
    if (!isOwner(property, req.user)) return res.status(property ? 403 : 404).json({ message: property ? 'Forbidden.' : 'Property not found.' });
    const rooms = await Room.find({ partnerId: String(req.user._id), $or: [{ propertyId: String(property._id) }, { hotelName: property.name }] }).lean();
    const bookings = await Booking.find({ partnerId: String(req.user._id), $or: [
        { itemId: String(property._id) },
        { itemName: property.name }
    ] }).sort({ createdAt: -1 }).limit(10).lean();
    res.json({ property: propertyJson(property, rooms), bookings: bookings.map(booking => ({
        id: String(booking._id), guest: booking.clientName || 'Guest', checkIn: booking.checkIn,
        checkOut: booking.checkOut, amount: money(booking.netPayout || booking.totalPrice), status: booking.status
    })) });
});

router.put('/properties/:id', async (req, res) => {
    const property = await Hotel.findById(req.params.id);
    if (!isOwner(property, req.user)) return res.status(property ? 403 : 404).json({ message: property ? 'Forbidden.' : 'Property not found.' });
    const fields = ['name', 'city', 'checkInTime', 'checkOutTime', 'bedrooms', 'bathrooms', 'maxGuests', 'identicalUnits', 'isActive'];
    fields.forEach(field => { if (req.body[field] !== undefined) property[field] = req.body[field]; });
    if (req.body.address !== undefined) property.location = req.body.address;
    if (req.body.pricePerNight !== undefined) property.pricePerNight = money(req.body.pricePerNight);
    if (Array.isArray(req.body.amenities)) property.partnerAmenities = req.body.amenities;
    if (Array.isArray(req.body.images)) {
        property.images = req.body.images;
        if (req.body.images[0]) property.image = req.body.images[0];
    }
    await property.save();
    res.json({ property: propertyJson(property.toObject()) });
});

router.delete('/properties/:id', async (req, res) => {
    const property = await Hotel.findById(req.params.id);
    if (!isOwner(property, req.user)) return res.status(property ? 403 : 404).json({ message: property ? 'Forbidden.' : 'Property not found.' });
    await Promise.all([
        Room.deleteMany({ partnerId: String(req.user._id), $or: [{ propertyId: String(property._id) }, { hotelName: property.name }] }),
        property.deleteOne()
    ]);
    res.status(204).end();
});

router.post('/properties/:id/rooms', async (req, res) => {
    const property = await Hotel.findById(req.params.id);
    if (!isOwner(property, req.user)) return res.status(property ? 403 : 404).json({ message: property ? 'Forbidden.' : 'Property not found.' });
    if (property.propertyType === 'shortlet') return res.status(400).json({ message: 'Shortlets do not contain room types.' });
    if (!req.body.name || !req.body.pricePerNight) return res.status(400).json({ message: 'Room name and price are required.' });
    const images = Array.isArray(req.body.images) ? req.body.images.filter(Boolean) : [];
    if (images.length < 1) return res.status(400).json({ message: 'Rooms require at least one photo.' });
    const room = await Room.create({
        propertyId: String(property._id), partnerId: String(req.user._id), hotelName: property.name,
        hotelAddress: property.location, city: property.city, country: 'Nigeria', name: req.body.name,
        roomType: req.body.roomType || '', sleeps: Number(req.body.sleeps || 1), size: req.body.size || '',
        netPrice: money(req.body.pricePerNight), pricePerNight: money(req.body.pricePerNight), markupPercentage: 0,
        totalAllocated: Number(req.body.totalAllocated || 1), partnerAmenities: req.body.amenities || [],
        amenities: (req.body.amenities || []).join(', '), image: images[0] || '/images/hotel1.jpeg', images,
        previewImage: images[0] || '/images/hotel1.jpeg', isApproved: false, isActive: true
    });
    property.availableRooms = Number(property.availableRooms || 0) + Number(room.totalAllocated || 1);
    if (!property.pricePerNight || room.pricePerNight < property.pricePerNight) property.pricePerNight = room.pricePerNight;
    await property.save();
    res.status(201).json({ room: roomJson(room.toObject()) });
});

router.get('/rooms/:id', async (req, res) => {
    const room = await Room.findById(req.params.id).lean();
    if (!isOwner(room, req.user)) return res.status(room ? 403 : 404).json({ message: room ? 'Forbidden.' : 'Room not found.' });
    const bookings = await Booking.find({ partnerId: String(req.user._id), itemId: String(room._id) }).sort({ createdAt: -1 }).limit(10).lean();
    res.json({ room: roomJson(room), bookings: bookings.map(booking => ({
        id: String(booking._id), guest: booking.clientName || 'Guest', checkIn: booking.checkIn,
        checkOut: booking.checkOut, amount: money(booking.netPayout || booking.totalPrice), status: booking.status
    })) });
});

router.put('/rooms/:id', async (req, res) => {
    const room = await Room.findById(req.params.id);
    if (!isOwner(room, req.user)) return res.status(room ? 403 : 404).json({ message: room ? 'Forbidden.' : 'Room not found.' });
    const fields = ['name', 'roomType', 'sleeps', 'size', 'totalAllocated', 'isActive'];
    fields.forEach(field => { if (req.body[field] !== undefined) room[field] = req.body[field]; });
    if (req.body.pricePerNight !== undefined) room.netPrice = room.pricePerNight = money(req.body.pricePerNight);
    if (Array.isArray(req.body.amenities)) {
        room.partnerAmenities = req.body.amenities;
        room.amenities = req.body.amenities.join(', ');
    }
    if (Array.isArray(req.body.images)) {
        room.images = req.body.images;
        if (req.body.images[0]) room.image = room.previewImage = req.body.images[0];
    }
    await room.save();
    res.json({ room: roomJson(room.toObject()) });
});

router.delete('/rooms/:id', async (req, res) => {
    const room = await Room.findById(req.params.id);
    if (!isOwner(room, req.user)) return res.status(room ? 403 : 404).json({ message: room ? 'Forbidden.' : 'Room not found.' });
    await room.deleteOne();
    res.status(204).end();
});

router.put('/properties/:id/calendar', async (req, res) => {
    const property = await Hotel.findById(req.params.id);
    if (!isOwner(property, req.user)) return res.status(property ? 403 : 404).json({ message: property ? 'Forbidden.' : 'Property not found.' });
    if (!Array.isArray(req.body.blockedDates)) return res.status(400).json({ message: 'blockedDates must be an array.' });
    const invalid = req.body.blockedDates.some(period =>
        !/^\d{4}-\d{2}-\d{2}$/.test(period.from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(period.to || '') || period.from > period.to
    );
    if (invalid) return res.status(400).json({ message: 'Blocked dates must use YYYY-MM-DD and the end date cannot be before the start date.' });
    property.blockedDates = req.body.blockedDates;
    await property.save();
    res.json({ blockedDates: property.blockedDates });
});

router.get('/earnings', async (req, res) => {
    const partnerId = String(req.user._id);
    const bookings = await Booking.find({ partnerId, status: { $in: [...paidStatuses, ...escrowStatuses] } }).sort({ createdAt: -1 }).lean();
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const payoutHistory = bookings.map(booking => ({
        id: String(booking._id), guest: booking.clientName || 'Guest', property: booking.itemName,
        checkIn: booking.checkIn, amount: money(booking.netPayout || booking.totalPrice),
        status: paidStatuses.includes(booking.status) ? 'Paid'
            : payoutPendingStatuses.includes(booking.status) ? 'Payout pending' : 'In escrow'
    }));
    res.json({
        heldInEscrow: payoutHistory.filter(item => item.status !== 'Paid').reduce((sum, item) => sum + item.amount, 0),
        paidThisMonth: bookings.filter(booking => paidStatuses.includes(booking.status) && new Date(booking.updatedAt || booking.createdAt) >= monthStart)
            .reduce((sum, booking) => sum + money(booking.netPayout || booking.totalPrice), 0),
        bookingsPaidOut: bookings.filter(booking => paidStatuses.includes(booking.status)).length,
        payouts: payoutHistory
    });
});

router.get('/profile', async (req, res) => {
    const partnerProfile = await PropertyPartnerProfile.findOne({ userId: req.user._id }).lean();
    res.json({ user: profileJson(req.user, partnerProfile) });
});

router.put('/profile', async (req, res) => {
    const user = await User.findById(req.user._id);
    ['name', 'phoneNumber'].forEach(field => { if (req.body[field] !== undefined) user[field] = req.body[field]; });
    // Profile photo (base64 data URL from the Stay app). A bad photo is reported, not silently dropped.
    if (typeof req.body.profileImage === 'string' && req.body.profileImage.startsWith('data:image/')) {
        try {
            user.profileImageUrl = await saveProfilePhoto(req.body.profileImage, `profile-${user._id}`);
        } catch (photoError) {
            return res.status(400).json({ message: photoError.message });
        }
    }
    await user.save();
    const profileUpdates = {};
    ['businessName', 'businessAddress', 'city'].forEach(field => { if (req.body[field] !== undefined) profileUpdates[field] = req.body[field]; });
    let partnerProfile = await PropertyPartnerProfile.findOne({ userId: user._id });
    if (partnerProfile) {
        Object.assign(partnerProfile, profileUpdates);
        await partnerProfile.save();
    } else {
        Object.assign(user, profileUpdates);
        await user.save();
    }
    res.json({ user: profileJson(user, partnerProfile) });
});

router.put('/profile/payout', async (req, res) => {
    try {
        const { bankName, bankCode, accountNumber } = req.body;
        if (!bankName || !bankCode || !/^\d{10}$/.test(accountNumber || '')) {
            return res.status(400).json({ message: 'Bank name, bank code, and a 10-digit account number are required.' });
        }
        const paystackSecret = (process.env.PAYSTACK_SECRET_KEY || '').trim();
        if (!paystackSecret) return res.status(503).json({ message: 'Payout verification is not configured on the server.' });
        const axios = require('axios');
        const response = await axios.get(`https://api.paystack.co/bank/resolve?account_number=${accountNumber}&bank_code=${bankCode}`, {
            headers: { Authorization: `Bearer ${paystackSecret}` }
        });
        if (!response.data?.status) return res.status(400).json({ message: 'This bank account could not be verified.' });
        const user = await User.findById(req.user._id);
        const partnerProfile = await PropertyPartnerProfile.findOne({ userId: user._id });
        const payout = { bankName, bankCode, accountNumber, accountName: response.data.data.account_name };
        if (partnerProfile) {
            Object.assign(partnerProfile, payout);
            await partnerProfile.save();
        } else {
            Object.assign(user, payout);
            await user.save();
        }
        res.json(payout);
    } catch (error) {
        res.status(error.response ? 400 : 500).json({ message: error.response?.data?.message || 'Could not verify this payout account.' });
    }
});

module.exports = router;
