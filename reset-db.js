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

        const adminId = new mongoose.Types.ObjectId();
        const hotelPartnerId = new mongoose.Types.ObjectId();
        const carPartnerId = new mongoose.Types.ObjectId();
        const clientId = new mongoose.Types.ObjectId();

        // Admin User
        const adminUser = new User({
            _id: adminId,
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
            _id: hotelPartnerId,
            name: 'Elite Hotel Partner',
            email: 'hotelpartner@airgo.ng',
            password: hashedPassword,
            phoneNumber: '+2348000000002',
            role: 'partner',
            partnerType: 'hotel',
            businessName: 'Elite Hotel Group',
            businessAddress: '123 Luxury Way, Lagos',
            cacNumber: 'RC1234567',
            cacCertificateUrl: '/uploads/dummy-cac.pdf',
            isEmailVerified: true,
            isApproved: true,
            isActive: true
        });

        // Partner User (Car Rental Partner)
        const carPartner = new User({
            _id: carPartnerId,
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
            _id: clientId,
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

        // 3. Seed default Hotel
        console.log('🏨 Seeding default Hotel...');
        const defaultHotel = new Hotel({
            name: 'Sheraton Lagos Hotel',
            location: '30 Mobolaji Bank Anthony Way, Ikeja, Lagos',
            pricePerNight: 120000,
            image: 'https://images.unsplash.com/photo-1566073771259-6a8506099945?auto=format&fit=crop&w=800&q=80',
            amenities: 'WiFi, Pool, Gym, Free Breakfast',
            availableRooms: 5,
            partnerId: hotelPartnerId.toString()
        });
        await defaultHotel.save();

        // 4. Seed default Room for that Hotel
        console.log('🏨 Seeding default Room category...');
        const defaultRoom = new Room({
            partnerId: hotelPartnerId.toString(),
            hotelName: 'Sheraton Lagos Hotel',
            hotelAddress: '30 Mobolaji Bank Anthony Way, Ikeja, Lagos',
            name: 'Deluxe Suite',
            pricePerNight: 120000,
            totalAllocated: 5,
            amenities: 'King Bed, Ocean View, High-speed WiFi, Minibar',
            image: 'https://images.unsplash.com/photo-1582719478250-c89cae4db85b?auto=format&fit=crop&w=800&q=80',
            bookedDates: []
        });
        await defaultRoom.save();

        // 5. Seed default Car
        console.log('🚘 Seeding default Car...');
        const defaultCar = new Car({
            name: 'Airport Shuttle Chauffeur',
            type: 'Luxury Shuttle',
            price: 350000,
            image: 'https://images.unsplash.com/photo-1544620347-c4fd4a3d5957?auto=format&fit=crop&w=800&q=80',
            images: ['https://images.unsplash.com/photo-1544620347-c4fd4a3d5957?auto=format&fit=crop&w=800&q=80'],
            capacity: '5',
            features: 'Professional Chauffeur, Airport Transfer, Meet & Greet Service',
            totalAllocated: 2,
            available: true,
            vehicleCategory: 'shuttle',
            partnerId: carPartnerId.toString()
        });
        await defaultCar.save();

        console.log('✅ Relational seed data created successfully.');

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
        console.log('   Seeded Hotel: Sheraton Lagos Hotel');
        console.log('--------------------------------------------------');
        console.log('🚐 SHUTTLE PARTNER:');
        console.log('   Email:    carpartner@airgo.ng');
        console.log('   Password: Password123!');
        console.log('   Seeded Shuttle: Airport Shuttle Chauffeur');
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
