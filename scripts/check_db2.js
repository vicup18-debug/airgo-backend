const mongoose = require('mongoose');
const Hotel = require('../models/hotel');
const Room = require('../models/room');
const fs = require('fs');

const envFile = fs.readFileSync('.env', 'utf8');
const match = envFile.match(/MONGO_URI="(.*)"/);
const mongoUri = match ? match[1] : null;

async function checkData() {
    try {
        await mongoose.connect(mongoUri);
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
