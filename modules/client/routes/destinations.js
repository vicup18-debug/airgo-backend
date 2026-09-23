const express = require('express');
const router = express.Router();
const { listStays } = require('../../../utils/stayCatalog');

router.get('/suggest', async (req, res) => {
    try {
        const query = String(req.query.q || '').trim().toLowerCase();
        if (query.length < 2) return res.json({ suggestions: [] });
        const stays = await listStays();
        const cities = new Map();
        for (const stay of stays) {
            if (stay.city && !cities.has(stay.city.toLowerCase())) {
                cities.set(stay.city.toLowerCase(), { type: 'city', title: stay.city, subtitle: stay.state || 'Nigeria' });
            }
        }
        const matches = [...cities.values(), ...stays.map(stay => ({
            type: 'stay', id: stay.id, title: stay.name, subtitle: `${stay.location} · ${stay.type}`
        }))].filter(item => `${item.title} ${item.subtitle}`.toLowerCase().includes(query));
        res.json({ suggestions: matches.slice(0, 10) });
    } catch (error) {
        res.status(500).json({ message: 'Error fetching destination suggestions', error: error.message });
    }
});

router.get('/popular', async (req, res) => {
    try {
        const stays = await listStays();
        const cities = new Map();
        for (const stay of stays) {
            if (!stay.city) continue;
            const key = stay.city.toLowerCase();
            const item = cities.get(key) || { city: stay.city, state: stay.state, stayCount: 0, fromPricePerNight: Infinity, image: stay.image };
            item.stayCount++;
            item.fromPricePerNight = Math.min(item.fromPricePerNight, stay.pricePerNight);
            cities.set(key, item);
        }
        res.json([...cities.values()].sort((a, b) => b.stayCount - a.stayCount).slice(0, 10));
    } catch (error) {
        res.status(500).json({ message: 'Error fetching popular destinations', error: error.message });
    }
});

module.exports = router;
