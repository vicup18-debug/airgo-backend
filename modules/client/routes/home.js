const express = require('express');
const router = express.Router();
const { listStays } = require('../../../utils/stayCatalog');

router.get('/', async (req, res) => {
    try {
        const stays = await listStays();
        const destinations = new Map();
        for (const stay of stays) {
            if (!stay.city) continue;
            const key = stay.city.toLowerCase();
            const item = destinations.get(key) || { name: stay.city, state: stay.state, stayCount: 0, fromPricePerNight: Infinity, image: stay.image };
            item.stayCount++;
            item.fromPricePerNight = Math.min(item.fromPricePerNight, stay.pricePerNight);
            destinations.set(key, item);
        }
        res.json({
            featuredStays: stays.slice(0, 10),
            popularDestinations: [...destinations.values()].sort((a, b) => b.stayCount - a.stayCount).slice(0, 10)
        });
    } catch (error) {
        res.status(500).json({ message: 'Error fetching home feed', error: error.message });
    }
});

module.exports = router;
