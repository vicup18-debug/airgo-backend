const express = require('express');
const router = express.Router();
const Booking = require('../models/booking');
const Room = require('../models/room'); // We need this to check inventory

// 🟢 1. GET ALL BOOKINGS (For Superadmin & Partner Dashboards)
router.get('/', async (req, res) => {
    try {
        const bookings = await Booking.find().sort({ createdAt: -1 });
        res.status(200).json(bookings);
    } catch (error) {
        res.status(500).json({ message: "Error fetching bookings", error: error.message });
    }
});

// 🟢 2. CREATE A NEW BOOKING (With Overbooking Protection!)
router.post('/', async (req, res) => {
    try {
        const {
            userId, itemId, itemName, itemType, partnerId,
            checkIn, checkOut, guests, totalPrice, status,
            clientName, clientEmail, clientPhone, deliveryAddress
        } = req.body;

        // 🛡️ DYNAMIC INVENTORY ENGINE: Only run this check if it's a hotel room
        if (itemType === 'hotel') {
            const selectedTier = await Room.findById(itemId);
            if (!selectedTier) return res.status(404).json({ message: "Room type invalid." });

            // Generate an array of all dates within the requested duration range
            let d = new Date(checkIn);
            const endD = new Date(checkOut);
            let requestedDates = [];

            while (d < endD) {
                requestedDates.push(d.toISOString().split('T')[0]);
                d.setDate(d.getDate() + 1);
            }

            // 🟢 ATOMIC CHECK: Verify room allocation state day-by-day
            for (let day of requestedDates) {
                const dayMatch = selectedTier.bookedDates.find(b => b.date === day);
                const currentBookedCount = dayMatch ? dayMatch.count : 0;

                // If the amount of active bookings equals or exceeds the total allowed rooms for Airgo, block it!
                if (currentBookedCount >= selectedTier.totalAllocated) {
                    return res.status(400).json({
                        message: `Overbooking alert: The ${selectedTier.name} is completely occupied on ${day}.`
                    });
                }
            }

            // 🟢 UPDATE MATRIX: Since the room is available, increment the daily tracking!
            for (let day of requestedDates) {
                const dayIndex = selectedTier.bookedDates.findIndex(b => b.date === day);
                if (dayIndex > -1) {
                    selectedTier.bookedDates[dayIndex].count += 1;
                } else {
                    selectedTier.bookedDates.push({ date: day, count: 1 });
                }
            }
            // Save the updated room inventory so nobody else can steal these dates
            await selectedTier.save();
        }

        // 🟢 SAVE THE ACTUAL BOOKING WITH CLIENT CONTACT INFO
        const newBooking = new Booking({
            userId, itemId, itemName, itemType, partnerId,
            checkIn, checkOut, guests, totalPrice, status,
            clientName, clientEmail, clientPhone, deliveryAddress
        });

        const savedBooking = await newBooking.save();
        res.status(201).json({ message: "Booking confirmed!", booking: savedBooking });

    } catch (error) {
        res.status(500).json({ message: "Error processing booking", error: error.message });
    }
});

module.exports = router;