const mongoose = require('mongoose');
const dotenv = require('dotenv');
const path = require('path');
dotenv.config({ path: path.join(__dirname, '../.env') });

const Car = require('../models/cars');
const User = require('../models/user');

async function migrate() {
    try {
        await mongoose.connect(process.env.MONGO_URI);
        console.log("Connected to MongoDB.");

        const cars = await Car.find({ driverId: { $exists: true, $ne: '' } });
        console.log(`Found ${cars.length} cars with assigned drivers.`);

        let count = 0;
        for (let car of cars) {
            const driver = await User.findById(car.driverId);
            if (driver && (!driver.partnerId || driver.partnerId !== car.partnerId)) {
                driver.partnerId = car.partnerId;
                await driver.save();
                count++;
                console.log(`Updated driver ${driver.email} with partnerId ${car.partnerId}`);
            }
        }
        
        console.log(`Migration completed. Updated ${count} drivers.`);
        process.exit(0);
    } catch (err) {
        console.error("Migration failed:", err);
        process.exit(1);
    }
}

migrate();
