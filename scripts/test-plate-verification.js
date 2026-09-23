const axios = require('axios');
const mongoose = require('mongoose');
const { exec } = require('child_process');
require('dotenv').config();

const BASE_URL = 'http://localhost:5000/api';

// Models
const User = require('../models/user');
const Booking = require('../models/booking');
const Car = require('../models/cars');

async function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function runTests() {
    console.log('🔄 Connecting to MongoDB...');
    const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/airgo-db';
    await mongoose.connect(mongoUri);
    console.log('✅ Connected.');

    console.log('🧹 Preparing database: seeding default state...');
    
    // We can run reset-db.js programmatically to ensure a clean state
    await new Promise((resolve, reject) => {
        exec('node scripts/reset-db.js', (err, stdout, stderr) => {
            if (err) {
                console.error('Failed to reset db:', err, stderr);
                reject(err);
            } else {
                console.log(stdout);
                resolve();
            }
        });
    });

    // Start the backend server on port 5000
    console.log('🚀 Starting backend server on port 5000...');
    const serverProcess = exec('node server.js');
    
    serverProcess.stdout.on('data', (data) => {
        console.log(`[SERVER OUT] ${data.toString().trim()}`);
    });
    serverProcess.stderr.on('data', (data) => {
        console.error(`[SERVER ERR] ${data.toString().trim()}`);
    });
    
    // Give the server 5 seconds to spin up
    await sleep(5000);

    let clientToken = '';
    let partnerToken = '';
    let adminToken = '';
    let bookingId = '';

    try {
        // 1. Authenticate users
        console.log('\n🔑 Logging in users...');
        
        const clientLogin = await axios.post(`${BASE_URL}/auth/login`, {
            email: 'client@airgo.ng',
            password: 'Password123!'
        });
        clientToken = clientLogin.data.token;
        console.log('✅ Client logged in.');

        const partnerLogin = await axios.post(`${BASE_URL}/auth/login`, {
            email: 'carpartner@airgo.ng',
            password: 'Password123!'
        });
        partnerToken = partnerLogin.data.token;
        console.log('✅ Partner logged in.');

        const adminLogin = await axios.post(`${BASE_URL}/auth/login`, {
            email: 'admin@airgo.ng',
            password: 'Password123!'
        });
        adminToken = adminLogin.data.token;
        console.log('✅ Admin logged in.');

        // 2. Find seeded car details
        const seededCar = await Car.findOne({ name: 'Mercedes-Benz G-Wagon G63' });
        if (!seededCar) {
            throw new Error('Seeded car not found!');
        }
        console.log(`✅ Seeded car found: ID = ${seededCar._id}`);

        // 3. Create a booking as client
        console.log('\n📅 Creating car rental booking as client...');
        const bookingRes = await axios.post(`${BASE_URL}/bookings`, {
            itemId: seededCar._id.toString(),
            itemName: seededCar.name,
            itemType: 'car',
            partnerId: seededCar.partnerId,
            checkIn: '2026-06-20T10:00',
            checkOut: '2026-06-25T10:00',
            guests: 1,
            totalPrice: '1,750,000',
            clientName: 'John Doe',
            clientEmail: 'client@airgo.ng',
            clientPhone: '+2348000000004',
            deliveryAddress: '123 Test Street, Lagos'
        }, {
            headers: { Authorization: `Bearer ${clientToken}` }
        });
        
        bookingId = bookingRes.data.bookingId;
        console.log(`✅ Booking created successfully! ID: ${bookingId}`);

        // 4. Update status to 'Paid' (simulating escrow payment)
        console.log('\n💳 Simulating booking escrow payment confirmation...');
        await axios.put(`${BASE_URL}/bookings/${bookingId}/status`, {
            status: 'Paid',
            paymentReference: 'paystack_test_reference_plate_999'
        }, {
            headers: { Authorization: `Bearer ${adminToken}` }
        });
        console.log('✅ Booking status set to Paid.');

        // 5. Test security: Partner attempts to modify non-plate details (e.g. clientName) -> Should be BLOCKED
        console.log('\n🛡️ Testing Security: Partner trying to update clientName on Paid booking...');
        try {
            await axios.put(`${BASE_URL}/bookings/${bookingId}`, {
                clientName: 'Malicious Partner Name Change'
            }, {
                headers: { Authorization: `Bearer ${partnerToken}` }
            });
            console.log('❌ Error: Partner was allowed to modify clientName!');
            process.exit(1);
        } catch (err) {
            console.log('   ✅ Correctly blocked partner update of clientName:', err.response?.data?.message);
        }

        // 6. Test security: Client attempts to modify dates on Paid booking -> Should be BLOCKED
        console.log('\n🛡️ Testing Security: Client trying to change booking dates on Paid booking...');
        try {
            await axios.put(`${BASE_URL}/bookings/${bookingId}`, {
                checkIn: '2026-06-22T10:00'
            }, {
                headers: { Authorization: `Bearer ${clientToken}` }
            });
            console.log('❌ Error: Client was allowed to modify dates on paid booking!');
            process.exit(1);
        } catch (err) {
            console.log('   ✅ Correctly blocked client date modification on paid booking:', err.response?.data?.message);
        }

        // 7. Test feature: Partner uploads/saves plate details on Paid booking -> Should be ALLOWED
        console.log('\n🚗 Testing Feature: Partner uploading plate details on Paid booking...');
        const partnerUpdateRes = await axios.put(`${BASE_URL}/bookings/${bookingId}`, {
            vehicleNumber: 'ABJ-987-XY',
            vehiclePlateUrl: 'https://cloudinary.com/airgo_fleet/plate_image_999.png',
            vehiclePlateStatus: 'Pending'
        }, {
            headers: { Authorization: `Bearer ${partnerToken}` }
        });
        console.log('   ✅ Plate details update request succeeded!');
        console.log('   Returned plate number:', partnerUpdateRes.data.booking?.vehicleNumber || partnerUpdateRes.data.booking?.vehicleNumber);
        
        // Assert field values in Database
        const bookingInDb1 = await Booking.findById(bookingId);
        if (bookingInDb1.vehicleNumber === 'ABJ-987-XY' && 
            bookingInDb1.vehiclePlateUrl === 'https://cloudinary.com/airgo_fleet/plate_image_999.png' &&
            bookingInDb1.vehiclePlateStatus === 'Pending') {
            console.log('   🎉 SUCCESS: Plate details correctly stored in database as Pending verification!');
        } else {
            console.log('   ❌ ERROR: Plate details mismatch in DB:', bookingInDb1);
            process.exit(1);
        }

        // 8. Test feature: Client verifies plate -> Should be ALLOWED
        console.log('\n👤 Testing Feature: Client verifying the plate details...');
        await axios.put(`${BASE_URL}/bookings/${bookingId}`, {
            vehiclePlateStatus: 'Verified'
        }, {
            headers: { Authorization: `Bearer ${clientToken}` }
        });
        
        const bookingInDb2 = await Booking.findById(bookingId);
        if (bookingInDb2.vehiclePlateStatus === 'Verified') {
            console.log('   🎉 SUCCESS: Plate status updated to Verified by client.');
        } else {
            console.log('   ❌ ERROR: Plate status failed to update to Verified.');
            process.exit(1);
        }

        // 9. Test feature: Admin rejects plate -> Should be ALLOWED
        console.log('\n👑 Testing Feature: Superadmin rejecting the plate details...');
        await axios.put(`${BASE_URL}/bookings/${bookingId}`, {
            vehiclePlateStatus: 'Rejected'
        }, {
            headers: { Authorization: `Bearer ${adminToken}` }
        });
        
        const bookingInDb3 = await Booking.findById(bookingId);
        if (bookingInDb3.vehiclePlateStatus === 'Rejected') {
            console.log('   🎉 SUCCESS: Plate status updated to Rejected by Superadmin.');
        } else {
            console.log('   ❌ ERROR: Plate status failed to update to Rejected.');
            process.exit(1);
        }

        console.log('\n🏆 ALL INTEGRATION TESTS COMPLETED SUCCESSFULLY!\n');

    } catch (error) {
        console.error('❌ Test execution encountered an error:', error.message);
        if (error.response) {
            console.error('Response Data:', error.response.data);
            console.error('Response Status:', error.response.status);
        }
        serverProcess.kill();
        process.exit(1);
    } finally {
        console.log('🧹 Cleaning up: shutting down server...');
        serverProcess.kill();
        await mongoose.connection.close();
    }
}

runTests();
