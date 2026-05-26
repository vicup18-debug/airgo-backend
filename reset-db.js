const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
require('dotenv').config();

const User = require('./models/user');
const Booking = require('./models/booking');
const Hotel = require('./models/hotel');
const Room = require('./models/room');
const Car = require('./models/cars');

async function resetDatabase() {
    console.log('🔄 Connecting to MongoDB...');
    try {
        const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/airgo-db';
        await mongoose.connect(mongoUri);
        console.log('✅ Connected to Database.');

        // 1. Delete all existing data
        console.log('🗑️ Clearing collections (bookings, users, hotels, rooms, cars)...');
        await Booking.deleteMany({});
        await User.deleteMany({});
        await Hotel.deleteMany({});
        await Room.deleteMany({});
        await Car.deleteMany({});
        console.log('✅ Database cleared successfully.');

        // 2. Generate seeded users
        console.log('🌱 Seeding default users for testing...');
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash('Password123!', salt);

        // Admin User
        const adminUser = new User({
            name: 'Airgo Administrator',
            email: 'admin@airgo.ng',
            password: hashedPassword,
            phoneNumber: '+2348000000001',
            role: 'admin',
            isEmailVerified: true,
            isApproved: true,
            isActive: true
        });

        // Partner User (Hotel Partner)
        const hotelPartner = new User({
            name: 'Elite Hotel Partner',
            email: 'hotelpartner@airgo.ng',
            password: hashedPassword,
            phoneNumber: '+2348000000002',
            role: 'partner',
            partnerType: 'hotel',
            businessName: 'Elite Hotel Group',
            businessAddress: '123 Luxury Way, Lagos',
            cacNumber: 'RC123456',
            cacCertificateUrl: '/uploads/dummy-cac.pdf',
            isEmailVerified: true,
            isApproved: true,
            isActive: true
        });

        // Partner User (Car Rental Partner)
        const carPartner = new User({
            name: 'Apex Car Rental Partner',
            email: 'carpartner@airgo.ng',
            password: hashedPassword,
            phoneNumber: '+2348000000003',
            role: 'partner',
            partnerType: 'car',
            businessName: 'Apex Rentals',
            businessAddress: '456 Drive Avenue, Abuja',
            driversLicenseUrl: '/uploads/dummy-license.pdf',
            isEmailVerified: true,
            isApproved: true,
            isActive: true
        });

        // Client User
        const clientUser = new User({
            name: 'John Doe',
            email: 'client@airgo.ng',
            password: hashedPassword,
            phoneNumber: '+2348000000004',
            role: 'client',
            isEmailVerified: true,
            isApproved: true,
            isActive: true
        });

        await adminUser.save();
        await hotelPartner.save();
        await carPartner.save();
        await clientUser.save();

        console.log('✅ Default users seeded successfully.');
        console.log('\n==================================================');
        console.log('🎉 DATABASE RESET & SEED COMPLETE');
        console.log('==================================================');
        console.log('Use the following credentials to test:');
        console.log('--------------------------------------------------');
        console.log('👤 ADMIN:');
        console.log('   Email:    admin@airgo.ng');
        console.log('   Password: Password123!');
        console.log('--------------------------------------------------');
        console.log('🏨 HOTEL PARTNER:');
        console.log('   Email:    hotelpartner@airgo.ng');
        console.log('   Password: Password123!');
        console.log('--------------------------------------------------');
        console.log('🚗 CAR PARTNER:');
        console.log('   Email:    carpartner@airgo.ng');
        console.log('   Password: Password123!');
        console.log('--------------------------------------------------');
        console.log('👤 CLIENT:');
        console.log('   Email:    client@airgo.ng');
        console.log('   Password: Password123!');
        console.log('==================================================\n');

    } catch (err) {
        console.error('❌ Error during database reset:', err);
    } finally {
        await mongoose.connection.close();
        console.log('🔌 Database connection closed.');
    }
}

resetDatabase();
