const mongoose = require('mongoose');
require('dotenv').config();
const Hotel = require('../models/hotel');
const Room = require('../models/room');

mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/airgo-db').then(async () => {
    console.log('Connected to DB');
    const hotels = await Hotel.find();
    let updatedCount = 0;
    for (let hotel of hotels) {
        const approvedRooms = await Room.countDocuments({ hotelName: hotel.name, partnerId: hotel.partnerId, isApproved: true });
        const shouldBeApproved = approvedRooms > 0;
        if (hotel.isApproved !== shouldBeApproved) {
            hotel.isApproved = shouldBeApproved;
            await hotel.save();
            updatedCount++;
        }
    }
    console.log(`Updated ${updatedCount} hotels.`);
    process.exit(0);
}).catch(err => console.error(err));
