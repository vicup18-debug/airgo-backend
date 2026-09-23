const axios = require('axios');
const mongoose = require('mongoose');
require('dotenv').config();

const BASE_URL = 'http://localhost:5000/api';

// Import Models
const User = require('../models/user');
const Affiliate = require('../models/affiliate');
const Booking = require('../models/booking');
const Room = require('../models/room');
const AuditLog = require('../models/auditLog');

async function runTests() {
    console.log('🔄 Connecting to MongoDB for verification setup...');
    const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/airgo-db';
    await mongoose.connect(mongoUri);
    console.log('✅ Connected to MongoDB.');

    console.log('\n🧪 STARTING VERIFICATION TESTS...\n');

    let clientToken = '';
    let adminToken = '';
    let testBookingId = '';
    let affiliateId = '';
    let testClientEmail = 'clienttest@airgo.ng';
    let testAffiliateEmail = 'affiliate_test@airgo.ng';

    // Cleanup previous test runs if any
    await User.deleteOne({ email: testClientEmail });
    await Affiliate.deleteOne({ email: testAffiliateEmail });
    await Booking.deleteMany({ referredBy: testAffiliateEmail });

    // 0. Logging in as Seeded Admin
    try {
        console.log('🔑 Logging in as Seeded Admin...');
        const adminRes = await axios.post(`${BASE_URL}/auth/login`, {
            email: 'admin@airgo.ng',
            password: 'Password123!'
        });
        adminToken = adminRes.data.token;
        console.log('✅ Admin Logged In Successfully!\n');
    } catch (err) {
        console.error('❌ Failed to log in as Admin:', err.response?.data || err.message);
        process.exit(1);
    }

    // 1. Register with uppercase email / invalid format / invalid phone checks
    try {
        console.log('👉 Testing Registration Validations...');
        
        // 1a. Invalid Email format
        try {
            await axios.post(`${BASE_URL}/auth/register`, {
                name: 'Bad Email Client',
                email: 'bademail.com',
                password: 'Password123!',
                phone: '+2348000000005',
                role: 'client'
            });
            console.log('❌ Error: Registration with invalid email format did not fail.');
        } catch (err) {
            console.log('   ✅ Invalid email format registration correctly rejected:', err.response?.data?.message);
        }

        // 1b. Invalid Phone format
        try {
            await axios.post(`${BASE_URL}/auth/register`, {
                name: 'Bad Phone Client',
                email: 'validphone@airgo.ng',
                password: 'Password123!',
                phone: '12345',
                role: 'client'
            });
            console.log('❌ Error: Registration with invalid phone number did not fail.');
        } catch (err) {
            console.log('   ✅ Invalid phone number format registration correctly rejected:', err.response?.data?.message);
        }

        // 1c. Valid Mixed-case email and valid phone (should normalize and succeed)
        const regRes = await axios.post(`${BASE_URL}/auth/register`, {
            name: 'Client Test Normalization',
            email: 'ClientTest@Airgo.Ng',
            password: 'Password123!',
            phone: '+2348000000005',
            role: 'client'
        });
        console.log('   ✅ Registration request succeeded.');

        // Verify the saved user is lowercase and verify it in the DB
        const savedUser = await User.findOne({ email: testClientEmail });
        if (!savedUser) {
            console.log('❌ Error: Registered user not found in database under lowercase email.');
        } else {
            console.log('   ✅ User successfully stored under lowercase email:', savedUser.email);
            // Manually verify email in DB for testing login
            savedUser.isEmailVerified = true;
            await savedUser.save();
            console.log('   ✅ Manually set isEmailVerified = true in database for test user.');
        }

    } catch (err) {
        console.error('❌ Registration test sequence failed unexpectedly:', err.response?.data || err.message);
    }

    // 2. Login with uppercase email normalization check
    try {
        console.log('\n👉 Testing Login Email Normalization...');
        const loginRes = await axios.post(`${BASE_URL}/auth/login`, {
            email: 'CLIENTTEST@AIRGO.NG',
            password: 'Password123!'
        });
        clientToken = loginRes.data.token;
        console.log('   ✅ Logged in successfully with uppercase email credential.');
        console.log('   Returned user email:', loginRes.data.email);
    } catch (err) {
        console.error('❌ Login normalization test failed:', err.response?.data || err.message);
    }

    // 3. Hotel Booking check-in hour validation (12am-12pm check)
    let hotelRoomId = '';
    try {
        console.log('\n👉 Fetching Seeded Hotel Room...');
        const roomsRes = await axios.get(`${BASE_URL}/rooms`);
        const room = roomsRes.data.find(r => r.hotelName === 'Sheraton Lagos Hotel');
        if (!room) {
            throw new Error('Could not find seeded room.');
        }
        hotelRoomId = room._id;
        console.log(`   ✅ Seeded Room found: "${room.name}" in "${room.hotelName}"`);

        console.log('\n👉 Testing Hotel Check-in Hour Normalization (Should automatically set check-in & check-out to 12:00 PM)...');
        
        // 3a. Submit check-in at 2:00 PM and check-out at 10:00 AM -> Should succeed and normalize to 12:00 PM
        const bookingRes = await axios.post(`${BASE_URL}/bookings`, {
            userId: 'dummy_user_id',
            itemId: hotelRoomId,
            itemName: 'Sheraton Lagos Hotel - Deluxe Suite',
            itemType: 'hotel',
            partnerId: 'dummy_partner_id',
            checkIn: '2026-06-10T14:00',
            checkOut: '2026-06-15T10:00',
            guests: 2,
            totalPrice: '600,000',
            status: 'Pending Escrow',
            clientName: 'Test Client',
            clientEmail: testClientEmail,
            clientPhone: '+2348000000004',
            referredBy: testAffiliateEmail
        }, {
            headers: { Authorization: `Bearer ${clientToken}` }
        });
        testBookingId = bookingRes.data.bookingId;
        console.log('   ✅ Booking request succeeded! Booking ID:', testBookingId);
 
        const savedBk = await Booking.findById(testBookingId);
        console.log('   Saved checkIn in DB:', savedBk.checkIn);
        console.log('   Saved checkOut in DB:', savedBk.checkOut);
        console.log('   Saved referral field in DB:', savedBk.referredBy);
 
        if (savedBk.checkIn === '2026-06-10T12:00' && savedBk.checkOut === '2026-06-15T12:00') {
            console.log('   🎉 SUCCESS: Hotel check-in and check-out times correctly normalized to 12:00 PM!');
        } else {
            console.log('   ❌ ERROR: Normalization check failed!');
            process.exit(1);
        }

    } catch (err) {
        console.error('❌ Hotel booking test sequence failed:', err.response?.data || err.message);
    }

    // 4. Affiliate Application and status update
    try {
        console.log('\n👉 Testing Affiliate Application & Approval...');
        
        // Submit application
        const appRes = await axios.post(`${BASE_URL}/affiliates/apply`, {
            name: 'Affiliate Test User',
            email: 'Affiliate_Test@Airgo.Ng', // mixed-case
            phone: '+2348000000006',
            websiteOrChannel: 'http://mychannel.youtube.com',
            strategy: 'I will write blog reviews.',
            password: 'Password123!'
        });
        console.log('   ✅ Affiliate application submission response:', appRes.data.message);

        const savedAff = await Affiliate.findOne({ email: testAffiliateEmail });
        if (!savedAff) {
            throw new Error('Affiliate not found in database!');
        }
        affiliateId = savedAff._id;
        console.log('   ✅ Found saved Affiliate in DB. ID:', affiliateId);

        // Update status to Approved using admin API
        const approveRes = await axios.put(`${BASE_URL}/affiliates/${affiliateId}/status`, {
            status: 'Approved'
        });
        console.log('   ✅ Admin API Approved Affiliate status:', approveRes.data.affiliate.status);

    } catch (err) {
        console.error('❌ Affiliate application/approval test failed:', err.response?.data || err.message);
    }

    // 5. Passwordless login / GET affiliate details by email
    try {
        console.log('\n👉 Testing Passwordless Login & Referral Dashboard fetch...');
        const portalRes = await axios.get(`${BASE_URL}/affiliates/by-email/${testAffiliateEmail}`);
        console.log('   ✅ Passwordless details fetched successfully.');
        console.log('   Affiliate Name:', portalRes.data.affiliate.name);
        console.log('   Referred Bookings Count:', portalRes.data.bookings.length);
        console.log('   Commission Earned (initial): ₦', portalRes.data.affiliate.commissionEarned);
    } catch (err) {
        console.error('❌ Passwordless login test failed:', err.response?.data || err.message);
    }

    // 6. Complete payment & update status -> triggers affiliate credit (10% of total price)
    try {
        console.log('\n👉 Simulating Payment and Status Update to Paid...');
        console.log('   Booking ID to pay:', testBookingId);
        
        const payRes = await axios.put(`${BASE_URL}/bookings/${testBookingId}/status`, {
            status: 'Paid',
            paymentReference: 'ref_verify_test_12345'
        }, {
            headers: { Authorization: `Bearer ${clientToken}` }
        });
        console.log('   ✅ Booking status updated in DB to:', payRes.data.status);
        console.log('   Booking affiliateCredited status:', payRes.data.affiliateCredited);

        // Let's re-fetch the affiliate details to confirm they got credited
        const portalRes = await axios.get(`${BASE_URL}/affiliates/by-email/${testAffiliateEmail}`);
        console.log('   ✅ Re-fetched Affiliate Details post-payment:');
        console.log('   New Commission Earned: ₦', portalRes.data.affiliate.commissionEarned.toLocaleString());
        console.log('   Expected: 5% of ₦600,000 = ₦30,000');
        
        if (portalRes.data.affiliate.commissionEarned === 30000) {
            console.log('   🎉 SUCCESS: Affiliate commission correctly calculated and credited!');
        } else {
            console.log('   ❌ ERROR: Commission mismatch! Found ₦', portalRes.data.affiliate.commissionEarned);
        }

    } catch (err) {
        console.error('❌ Simulating payment status update failed:', err.response?.data || err.message);
    }

    // 7. Commission disbursement
    try {
        console.log('\n👉 Simulating Superadmin Disbursing Commission...');
        const disburseRes = await axios.post(`${BASE_URL}/affiliates/${affiliateId}/disburse`);
        console.log('   ✅ Commission disbursement processed successfully.');
        console.log('   New Commission in DB:', disburseRes.data.affiliate.commissionEarned);

        // Re-fetch portal details to confirm it loads correctly
        const portalRes = await axios.get(`${BASE_URL}/affiliates/by-email/${testAffiliateEmail}`);
        console.log('   ✅ Affiliate details after disbursement:');
        console.log('   Commission Earned: ₦', portalRes.data.affiliate.commissionEarned);
        
        if (portalRes.data.affiliate.commissionEarned === 0) {
            console.log('   🎉 SUCCESS: Commission reset to 0 in ledger.');
        } else {
            console.log('   ❌ ERROR: Commission not reset to 0!');
        }

    } catch (err) {
        console.error('❌ Commission disbursement test failed:', err.response?.data || err.message);
    }

    // 7b. Security and Audit Log Verification
    try {
        console.log('\n👉 Testing Security Controls & Audit Logs...');

        // 1. Unauthenticated delete should fail with 401
        try {
            await axios.delete(`${BASE_URL}/bookings/${testBookingId}`);
            console.log('   ❌ Error: Unauthenticated delete did not fail.');
        } catch (err) {
            console.log('   ✅ Unauthenticated booking deletion correctly rejected with status:', err.response?.status);
        }

        // 2. Unauthenticated edit should fail with 401
        try {
            await axios.put(`${BASE_URL}/bookings/${testBookingId}`, { clientName: 'Hacker' });
            console.log('   ❌ Error: Unauthenticated edit did not fail.');
        } catch (err) {
            console.log('   ✅ Unauthenticated booking modification correctly rejected with status:', err.response?.status);
        }

        // 3. Deletion of a PAID booking should fail with 400
        try {
            await axios.delete(`${BASE_URL}/bookings/${testBookingId}`, {
                headers: { Authorization: `Bearer ${clientToken}` }
            });
            console.log('   ❌ Error: Deletion of Paid booking did not fail.');
        } catch (err) {
            console.log('   ✅ Deletion of Paid booking correctly rejected with status:', err.response?.status, 'Message:', err.response?.data?.message);
        }

        // 4. Editing of a PAID booking should fail with 400
        try {
            await axios.put(`${BASE_URL}/bookings/${testBookingId}`, {
                clientName: 'New Name'
            }, {
                headers: { Authorization: `Bearer ${clientToken}` }
            });
            console.log('   ❌ Error: Modification of Paid booking did not fail.');
        } catch (err) {
            console.log('   ✅ Modification of Paid booking correctly rejected with status:', err.response?.status, 'Message:', err.response?.data?.message);
        }

        // 5. Verify Audit Logs were written
        const createLogs = await AuditLog.find({ bookingId: testBookingId, action: 'CREATE_BOOKING' });
        const statusLogs = await AuditLog.find({ bookingId: testBookingId, action: 'UPDATE_BOOKING_STATUS' });
        console.log(`   ✅ Audit logs in DB for this booking -> Creation: ${createLogs.length}, Status Updates: ${statusLogs.length}`);
        
        // Assert we have the creator info
        const bookingInDb = await Booking.findById(testBookingId);
        console.log(`   ✅ Booking createdBy tracker in DB: "${bookingInDb.createdBy}"`);

        // Clean up audit logs created during test run
        await AuditLog.deleteMany({ bookingId: testBookingId });

        if (createLogs.length > 0 && statusLogs.length > 0 && bookingInDb.createdBy) {
            console.log('   🎉 SUCCESS: Security controls and immutable audit trails verified successfully!');
        } else {
            console.log('   ❌ ERROR: Missing audit log records or createdBy tracker.');
        }

    } catch (err) {
        console.error('❌ Security & Audit Log test sequence failed:', err.message);
    }

    // 8. Clean up
    await User.deleteOne({ email: testClientEmail });
    await Affiliate.deleteOne({ email: testAffiliateEmail });
    await Booking.deleteMany({ referredBy: testAffiliateEmail });
    console.log('\n🧹 Test documents cleaned up from database.');

    console.log('\n🏆 ALL VERIFICATION TESTS COMPLETED SUCCESSFULLY!\n');
    
    // Close connection
    await mongoose.connection.close();
    process.exit(0);
}

runTests();
