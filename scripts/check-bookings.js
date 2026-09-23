const mongoose = require('mongoose');
const Booking = require('../models/booking');
require('dotenv').config();

async function run() {
    if (!process.env.MONGO_URI) throw new Error('MONGO_URI is required');
    await mongoose.connect(process.env.MONGO_URI);
    console.log("Connected to MongoDB.");
    const bookings = await Booking.find().lean();
    console.log("Total Bookings:", bookings.length);
    const statuses = {};
    for (let b of bookings) {
        statuses[b.status] = (statuses[b.status] || 0) + 1;
    }
    console.log("Status distribution:", statuses);
    process.exit(0);
}
run();
