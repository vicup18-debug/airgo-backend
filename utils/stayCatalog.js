const Hotel = require('../models/hotel');
const Room = require('../models/room');
const User = require('../models/user');
const { remainingRooms, stayPrice } = require('./stayPricing');

function stayType(hotel, partner) {
    const text = `${hotel.name} ${partner?.partnerType || ''}`.toLowerCase();
    if (text.includes('shortlet')) return 'Shortlet';
    if (text.includes('apartment') || text.includes('homes')) return 'Apartment';
    return 'Hotel';
}

async function listStays({ destination = '', dates, roomCount = 1, type, refundable, sort = 'recommended' } = {}) {
    const [hotels, rooms, partners] = await Promise.all([
        Hotel.find({ isApproved: true, availableRooms: { $gt: 0 } }).lean(),
        Room.find({ isApproved: true, isActive: { $ne: false } }).lean(),
        User.find({ role: 'partner' }, '_id isActive isDeleted partnerType').lean()
    ]);
    const partnerMap = new Map(partners.map(user => [String(user._id), user]));
    const destinationText = String(destination).trim().toLowerCase();
    const wantedType = type ? String(type).toLowerCase().replace(/s$/, '') : '';
    const result = [];
    for (const hotel of hotels) {
        const partner = partnerMap.get(String(hotel.partnerId));
        if (partner && (partner.isActive === false || partner.isDeleted === true)) continue;
        const propertyType = stayType(hotel, partner);
        if (wantedType && propertyType.toLowerCase() !== wantedType) continue;
        if (destinationText && !`${hotel.name} ${hotel.location} ${hotel.city} ${hotel.state}`.toLowerCase().includes(destinationText)) continue;
        const matchingRooms = rooms.filter(room => room.hotelName === hotel.name && String(room.partnerId) === String(hotel.partnerId))
            .filter(room => !refundable || room.isRefundable !== false)
            .map(room => ({ room, roomsLeft: dates ? remainingRooms(room, dates) : Number(room.totalAllocated) || 0 }))
            .filter(item => item.roomsLeft >= roomCount);
        if (!matchingRooms.length) continue;
        matchingRooms.sort((a, b) => Number(a.room.pricePerNight) - Number(b.room.pricePerNight));
        const cheapest = matchingRooms[0];
        const price = dates ? stayPrice(cheapest.room, dates.length, roomCount).total : Number(cheapest.room.pricePerNight);
        result.push({
            id: String(hotel._id), name: hotel.name, type: propertyType, location: hotel.location,
            city: String(hotel.city || '').trim(), state: String(hotel.state || '').trim(),
            image: hotel.image, amenities: hotel.amenities,
            refundable: cheapest.room.isRefundable !== false, price, pricePerNight: Number(cheapest.room.pricePerNight),
            roomsLeft: cheapest.roomsLeft, roomId: String(cheapest.room._id), createdAt: hotel.createdAt
        });
    }
    if (sort === 'price') result.sort((a, b) => a.price - b.price);
    else result.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    return result;
}

module.exports = { listStays };
