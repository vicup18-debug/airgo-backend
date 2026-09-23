const mongoose = require('mongoose');
const Hotel = require('../models/hotel');
const Room = require('../models/room');

require('dotenv').config();

async function checkData() {
    try {
        await mongoose.connect(process.env.MONGO_URI);
        console.log("Connected to DB");

        const hotels = await Hotel.find({});
        console.log("HOTELS:");
        hotels.forEach(h => {
            console.log(`- ${h.name} (ID: ${h._id}) | Price: ${h.pricePerNight} | Partner: ${h.partnerId}`);
        });

        const rooms = await Room.find({});
        console.log("\nROOMS:");
        rooms.forEach(r => {
            console.log(`- ${r.name} | HotelName: ${r.hotelName} (ID: ${r._id}) | Price: ${r.pricePerNight} | Partner: ${r.partnerId}`);
        });

    } catch (e) {
        console.error(e);
    } finally {
        mongoose.disconnect();
    }
}

checkData();
