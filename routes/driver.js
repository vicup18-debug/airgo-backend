const express = require('express');
const router = express.Router();
const User = require('../models/user');
const { verifyToken } = require('./authMiddleware');

// 🟢 PUT: Update Driver Current Location coordinates
router.put('/location', verifyToken, async (req, res) => {
    try {
        const { longitude, latitude } = req.body;

        if (longitude === undefined || latitude === undefined) {
            return res.status(400).json({ error: "Missing longitude or latitude coordinates." });
        }

        const lon = parseFloat(longitude);
        const lat = parseFloat(latitude);

        if (isNaN(lon) || isNaN(lat)) {
            return res.status(400).json({ error: "Invalid coordinate values. Must be numbers." });
        }

        const driverId = req.user.userId;
        const driver = await User.findByIdAndUpdate(
            driverId,
            {
                currentLocation: {
                    type: 'Point',
                    coordinates: [lon, lat] // GeoJSON is [longitude, latitude]
                }
            },
            { new: true }
        );

        if (!driver) {
            return res.status(404).json({ error: "Driver not found." });
        }

        res.status(200).json({
            message: "Driver location telemetry updated successfully.",
            currentLocation: driver.currentLocation
        });
    } catch (error) {
        console.error("Telemetry update error:", error);
        res.status(500).json({ error: "Server error updating driver location." });
    }
});

module.exports = router;
