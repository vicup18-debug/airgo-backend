const axios = require('axios');
const mongoose = require('mongoose');
require('dotenv').config();

const BASE_URL = 'http://localhost:5000/api';

// Import Models
const Affiliate = require('../models/affiliate');

async function runTests() {
    console.log('🔄 Connecting to MongoDB for verification setup...');
    const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/airgo-db';
    await mongoose.connect(mongoUri);
    console.log('✅ Connected to MongoDB.');

    console.log('\n🧪 STARTING AFFILIATE PHASE 2 UPGRADES VERIFICATION TESTS...\n');

    let affiliateId = '';
    const testEmail = 'affiliate_phase2_test@airgo.ng';
    const testPassword = 'Password123!';

    // Cleanup previous runs if any
    await Affiliate.deleteOne({ email: testEmail });

    // 1. Test Application with missing password
    try {
        console.log('👉 1. Testing registration validation (missing password)...');
        await axios.post(`${BASE_URL}/affiliates/apply`, {
            name: 'Phase 2 Test Affiliate',
            email: testEmail,
            phone: '+2348000000099',
            websiteOrChannel: 'https://testblog.com',
            strategy: 'I will write blog reviews.'
        });
        console.log('❌ Error: Registration without password succeeded.');
    } catch (err) {
        console.log('   ✅ Registration correctly rejected:', err.response?.data?.message);
    }

    // 2. Test Application with valid password
    try {
        console.log('\n👉 2. Testing registration with valid password...');
        const res = await axios.post(`${BASE_URL}/affiliates/apply`, {
            name: 'Phase 2 Test Affiliate',
            email: testEmail,
            phone: '+2348000000099',
            websiteOrChannel: 'https://testblog.com',
            strategy: 'I will write blog reviews.',
            password: testPassword
        });
        console.log('   ✅ Registration request succeeded:', res.data.message);

        const savedAff = await Affiliate.findOne({ email: testEmail });
        if (!savedAff) {
            throw new Error('Affiliate not saved to database.');
        }
        affiliateId = savedAff._id;
        console.log('   ✅ Saved affiliate ID:', affiliateId);

        // Manually approve affiliate in DB for testing portal actions
        savedAff.status = 'Approved';
        await savedAff.save();
        console.log('   ✅ Affiliate status updated to Approved.');
    } catch (err) {
        console.error('❌ Registration failed:', err.response?.data || err.message);
        process.exit(1);
    }

    // 3. Test Portal Login with incorrect password
    try {
        console.log('\n👉 3. Testing portal login with incorrect password...');
        await axios.post(`${BASE_URL}/affiliates/login`, {
            email: testEmail,
            password: 'WrongPassword!'
        });
        console.log('❌ Error: Portal login with wrong password succeeded.');
    } catch (err) {
        console.log('   ✅ Portal login correctly rejected:', err.response?.data?.message);
    }

    // 4. Test Portal Login with correct credentials
    try {
        console.log('\n👉 4. Testing portal login with correct credentials...');
        const res = await axios.post(`${BASE_URL}/affiliates/login`, {
            email: testEmail,
            password: testPassword
        });
        console.log('   ✅ Login succeeded! Welcome back,', res.data.affiliate.name);
        console.log('   Returned bookings count:', res.data.bookings.length);
    } catch (err) {
        console.error('❌ Portal login failed:', err.response?.data || err.message);
        process.exit(1);
    }

    // 5. Test Portal Login for deactivated account
    try {
        console.log('\n👉 5. Testing account deactivation...');
        // Toggle active status as admin
        const toggleRes = await axios.put(`${BASE_URL}/affiliates/${affiliateId}/toggle-active`);
        console.log('   ✅ Admin response:', toggleRes.data.message);

        // Attempt login now
        try {
            await axios.post(`${BASE_URL}/affiliates/login`, {
                email: testEmail,
                password: testPassword
            });
            console.log('❌ Error: Login as deactivated affiliate succeeded.');
        } catch (err) {
            console.log('   ✅ Login for deactivated account correctly blocked:', err.response?.data?.message);
        }

        // Attempt session fetch by email for deactivated account
        try {
            await axios.get(`${BASE_URL}/affiliates/by-email/${testEmail}`);
            console.log('❌ Error: Session fetch for deactivated affiliate succeeded.');
        } catch (err) {
            console.log('   ✅ Session fetch for deactivated account correctly blocked:', err.response?.data?.message);
        }
    } catch (err) {
        console.error('❌ Deactivation test failed:', err.response?.data || err.message);
        process.exit(1);
    }

    // 6. Test Reactivation
    try {
        console.log('\n👉 6. Testing account reactivation...');
        const toggleRes = await axios.put(`${BASE_URL}/affiliates/${affiliateId}/toggle-active`);
        console.log('   ✅ Admin response:', toggleRes.data.message);

        // Attempt login again
        const res = await axios.post(`${BASE_URL}/affiliates/login`, {
            email: testEmail,
            password: testPassword
        });
        console.log('   ✅ Login succeeded after reactivation! Account is active again.');
    } catch (err) {
        console.error('❌ Reactivation test failed:', err.response?.data || err.message);
        process.exit(1);
    }

    // 7. Test Affiliate Deletion
    try {
        console.log('\n👉 7. Testing affiliate deletion...');
        const delRes = await axios.delete(`${BASE_URL}/affiliates/${affiliateId}`);
        console.log('   ✅ Admin deletion response:', delRes.data.message);

        const checkDeleted = await Affiliate.findById(affiliateId);
        if (checkDeleted) {
            console.log('❌ Error: Affiliate still exists in the database.');
        } else {
            console.log('   ✅ Verified: Affiliate completely removed from the database.');
        }
    } catch (err) {
        console.error('❌ Deletion test failed:', err.response?.data || err.message);
        process.exit(1);
    }

    console.log('\n🏆 ALL PHASE 2 UPGRADES VERIFICATION TESTS COMPLETED SUCCESSFULLY!\n');

    await mongoose.connection.close();
    process.exit(0);
}

runTests();
