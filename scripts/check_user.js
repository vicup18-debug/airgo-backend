const mongoose = require('mongoose');
const User = require('../models/user');
const fs = require('fs');

const envFile = fs.readFileSync('.env', 'utf8');
const match = envFile.match(/MONGO_URI="(.*)"/);
const mongoUri = match ? match[1] : null;

async function checkUser() {
    try {
        await mongoose.connect(mongoUri);
        console.log("Connected to DB");

        const user = await User.findById('6a638cba40f60946f3d8e106');
        console.log("User:", user);
        
        const allUsers = await User.find({});
        console.log("Total users:", allUsers.length);
        allUsers.forEach(u => {
            console.log(u._id, u.email, u.role);
        });

    } catch (e) {
        console.error(e);
    } finally {
        mongoose.disconnect();
    }
}

checkUser();
