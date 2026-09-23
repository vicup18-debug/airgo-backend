const express = require('express');
const router = express.Router();
const { listStays } = require('../../../utils/stayCatalog');
const { parseStayDates, parseRoomCount } = require('../../../utils/stayPricing');

router.get('/search', async (req, res) => {
    try {
        const { destination, checkIn, checkOut, type, sort, refundable } = req.query;
        const { dates, nights } = parseStayDates(checkIn, checkOut);
        const roomCount = parseRoomCount(req.query.rooms);
        const stays = await listStays({
            destination, dates, roomCount, type,
            refundable: refundable === 'true', sort: sort === 'price' ? 'price' : 'recommended'
        });
        res.json({ count: stays.length, nights, stays });
    } catch (error) {
        res.status(400).json({ message: error.message });
    }
});

module.exports = router;
