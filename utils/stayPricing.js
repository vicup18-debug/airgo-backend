const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function parseStayDates(checkIn, checkOut) {
    if (!DATE_PATTERN.test(checkIn || '') || !DATE_PATTERN.test(checkOut || '')) {
        throw new Error('checkIn and checkOut must be YYYY-MM-DD dates.');
    }
    const start = new Date(`${checkIn}T00:00:00.000Z`);
    const end = new Date(`${checkOut}T00:00:00.000Z`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) ||
        start.toISOString().slice(0, 10) !== checkIn || end.toISOString().slice(0, 10) !== checkOut ||
        start < new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z') || end <= start) {
        throw new Error('Choose valid future dates with checkOut after checkIn.');
    }
    const nights = (end - start) / 86400000;
    if (nights > 30) throw new Error('Stays cannot exceed 30 nights.');
    const dates = [];
    for (let day = new Date(start); day < end; day.setUTCDate(day.getUTCDate() + 1)) {
        dates.push(day.toISOString().slice(0, 10));
    }
    return { nights, dates };
}

function remainingRooms(room, dates) {
    if (room.isApproved !== true || room.isActive === false) return 0;
    const allocated = Number(room.totalAllocated) || 0;
    return Math.max(0, Math.min(...dates.map(date => {
        const booked = (room.bookedDates || []).find(entry => entry.date === date);
        return allocated - (Number(booked?.count) || 0);
    })));
}

function stayPrice(room, nights, roomCount = 1) {
    const rate = Math.round(Number(room.pricePerNight) * (1 - (Number(room.discountPercentage) || 0) / 100));
    const roomCost = rate * nights * roomCount;
    const processingFee = Math.round(rate * (nights > 3 ? 2 : 1) * 0.11) * roomCount;
    return { nightlyRate: rate, roomCost, processingFee, total: roomCost + processingFee };
}

function parseRoomCount(value) {
    const count = value === undefined ? 1 : Number(value);
    if (!Number.isInteger(count) || count < 1 || count > 10) throw new Error('rooms must be an integer from 1 to 10.');
    return count;
}

module.exports = { parseStayDates, remainingRooms, stayPrice, parseRoomCount };
