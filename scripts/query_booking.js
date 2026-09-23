const mongoose = require('mongoose');
const Booking = require('../models/booking');
require('dotenv').config();

async function run() {
    const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/airgo-db';
    console.log("Connecting to:", mongoUri);
    await mongoose.connect(mongoUri);
    console.log("Connected to database.");
    const bookings = await Booking.find({ totalPrice: /55/ }).sort({ createdAt: -1 }).limit(5);
    console.log("Recent 55k Bookings:", JSON.stringify(bookings, null, 2));
    const allRecent = await Booking.find().sort({ createdAt: -1 }).limit(5);
    console.log("All Recent Bookings:", JSON.stringify(allRecent, null, 2));
    await mongoose.disconnect();
}
run().catch(console.error);
