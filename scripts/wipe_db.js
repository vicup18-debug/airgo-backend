const mongoose = require('mongoose');
const dotenv = require('dotenv');

// Load environment variables
dotenv.config();

// Connect to MongoDB
mongoose.connect("mongodb://127.0.0.1:27017/airgo-db", {
    
    
}).then(() => console.log('Connected to MongoDB for DB Wipe'))
  .catch(err => console.error('MongoDB connection error:', err));

// Models
const User = require('../models/user');
const Hotel = require('../models/hotel');
const Room = require('../models/room');
const Car = require('../models/cars');
const Booking = require('../models/booking');
const RideRequest = require('../models/rideRequest');
const Affiliate = require('../models/affiliate');
const Coupon = require('../models/coupon');
const Message = require('../models/message');
const Newsletter = require('../models/newsletter');
const AuditLog = require('../models/auditLog');

async function wipeDatabase() {
    try {
        console.log('Starting database wipe process...');

        // 1. Delete all non-admin users
        const userDeleteResult = await User.deleteMany({ role: { $nin: ['admin', 'superadmin'] } });
        console.log(`Deleted ${userDeleteResult.deletedCount} non-admin users.`);

        // 2. Delete all hotels
        const hotelDeleteResult = await Hotel.deleteMany({});
        console.log(`Deleted ${hotelDeleteResult.deletedCount} hotels.`);

        // 3. Delete all rooms
        const roomDeleteResult = await Room.deleteMany({});
        console.log(`Deleted ${roomDeleteResult.deletedCount} rooms.`);

        // 4. Delete all cars
        const carDeleteResult = await Car.deleteMany({});
        console.log(`Deleted ${carDeleteResult.deletedCount} cars.`);

        // 5. Delete all bookings
        const bookingDeleteResult = await Booking.deleteMany({});
        console.log(`Deleted ${bookingDeleteResult.deletedCount} bookings.`);

        // 6. Delete all ride requests
        const rideDeleteResult = await RideRequest.deleteMany({});
        console.log(`Deleted ${rideDeleteResult.deletedCount} ride requests.`);

        // 7. Delete all affiliates
        const affiliateDeleteResult = await Affiliate.deleteMany({});
        console.log(`Deleted ${affiliateDeleteResult.deletedCount} affiliates.`);

        // 8. Delete all coupons
        const couponDeleteResult = await Coupon.deleteMany({});
        console.log(`Deleted ${couponDeleteResult.deletedCount} coupons.`);

        // 9. Delete all messages
        const messageDeleteResult = await Message.deleteMany({});
        console.log(`Deleted ${messageDeleteResult.deletedCount} messages.`);

        // 10. Delete all newsletters
        const newsletterDeleteResult = await Newsletter.deleteMany({});
        console.log(`Deleted ${newsletterDeleteResult.deletedCount} newsletter subscriptions.`);

        // 11. Delete all audit logs
        const auditLogDeleteResult = await AuditLog.deleteMany({});
        console.log(`Deleted ${auditLogDeleteResult.deletedCount} audit logs.`);

        console.log('Database wipe completed successfully!');
        
    } catch (error) {
        console.error('Error during database wipe:', error);
    } finally {
        // Disconnect from MongoDB
        mongoose.connection.close();
        process.exit(0);
    }
}

// Run the wipe
wipeDatabase();
