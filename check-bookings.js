const mongoose = require('mongoose');
const Booking = require('./models/booking');
require('dotenv').config();

async function run() {
    await mongoose.connect(process.env.MONGO_URI || 'mongodb+srv://developer:62lJ18k60nLhKIfp@cluster0.z2g7d.mongodb.net/hotel_booking?retryWrites=true&w=majority');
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
