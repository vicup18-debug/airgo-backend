const mongoose = require('mongoose');
require('dotenv').config();

const Car = require('../models/cars');
const User = require('../models/user');

const cars = [
    {
        vehicleNumber: 'AIRGO-DEMO-001',
        name: 'Toyota Corolla',
        type: 'Economy Sedan',
        retailPrice: 45000,
        image: 'https://images.unsplash.com/photo-1590362891991-f776e747a588?auto=format&fit=crop&w=1200&q=85',
        capacity: '4',
        features: 'Air conditioning, Bluetooth, USB charging',
        location: 'Wuse 2',
        state: 'Abuja',
        totalAllocated: 3
    },
    {
        vehicleNumber: 'AIRGO-DEMO-002',
        name: 'Toyota Camry',
        type: 'Family Sedan',
        retailPrice: 65000,
        image: 'https://images.unsplash.com/photo-1621007947382-bb3c3994e3fb?auto=format&fit=crop&w=1200&q=85',
        capacity: '4',
        features: 'Air conditioning, Bluetooth, Leather seats, USB charging',
        location: 'Maitama',
        state: 'Abuja',
        totalAllocated: 2
    },
    {
        vehicleNumber: 'AIRGO-DEMO-003',
        name: 'Toyota Land Cruiser Prado',
        type: 'Premium SUV',
        retailPrice: 95000,
        image: 'https://images.unsplash.com/photo-1519641471654-76ce0107ad1b?auto=format&fit=crop&w=1200&q=85',
        capacity: '7',
        features: 'Air conditioning, Bluetooth, Leather seats, 4WD',
        location: 'Asokoro',
        state: 'Abuja',
        totalAllocated: 2
    },
    {
        vehicleNumber: 'AIRGO-DEMO-004',
        name: 'Mercedes-Benz E-Class',
        type: 'Luxury Executive',
        retailPrice: 140000,
        image: 'https://images.unsplash.com/photo-1563720223185-11003d516935?auto=format&fit=crop&w=1200&q=85',
        capacity: '4',
        features: 'Climate control, Wi-Fi, Leather seats, Premium audio',
        location: 'Victoria Island',
        state: 'Lagos',
        totalAllocated: 2
    },
    {
        vehicleNumber: 'AIRGO-DEMO-005',
        name: 'Toyota Hiace',
        type: 'Executive Bus Van',
        retailPrice: 120000,
        image: 'https://images.unsplash.com/photo-1549317661-bd32c8ce0db2?auto=format&fit=crop&w=1200&q=85',
        capacity: '14',
        features: 'Air conditioning, Reclining seats, Luggage space, USB charging',
        location: 'Ikeja',
        state: 'Lagos',
        totalAllocated: 3
    },
    {
        vehicleNumber: 'AIRGO-DEMO-006',
        name: 'Range Rover Vogue',
        type: 'Luxury SUV',
        retailPrice: 180000,
        image: 'https://images.unsplash.com/photo-1606664515524-ed2f786a0bd6?auto=format&fit=crop&w=1200&q=85',
        capacity: '5',
        features: 'Climate control, Wi-Fi, Panoramic roof, Premium audio',
        location: 'Lekki Phase 1',
        state: 'Lagos',
        totalAllocated: 1
    }
];

async function seedCars() {
    const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/airgo-db';
    await mongoose.connect(mongoUri);

    try {
        const owner = await User.findOne({
            role: 'partner',
            partnerType: { $in: ['car', 'shuttle', 'airport-shuttle'] },
            isApproved: true,
            isActive: true,
            isDeleted: { $ne: true }
        }).sort({ createdAt: 1 }) || await User.findOne({
            role: 'admin',
            isActive: true,
            isDeleted: { $ne: true }
        });

        if (!owner) {
            throw new Error('No approved car partner or active admin exists. Create one before seeding cars.');
        }

        let created = 0;
        let updated = 0;

        for (const fixture of cars) {
            let car = await Car.findOne({ vehicleNumber: fixture.vehicleNumber });
            if (car) {
                Object.assign(car, fixture);
                updated += 1;
            } else {
                car = new Car({ ...fixture, bookedDates: [] });
                created += 1;
            }

            car.partnerId = owner._id.toString();
            car.price = fixture.retailPrice;
            car.netPrice = Math.round(fixture.retailPrice * 0.89);
            car.vehicleCategory = /bus|van/i.test(fixture.type) ? 'shuttle' : 'car';
            car.available = true;
            car.isApproved = true;
            car.discountPercentage = 0;
            await car.save();
        }

        console.log(`Dummy car seed complete: ${created} created, ${updated} updated.`);
        console.log(`Owner: ${owner.businessName || owner.name} (${owner.email})`);
        for (const fixture of cars) {
            console.log(`- ${fixture.name}: NGN ${fixture.retailPrice.toLocaleString()}/day [${fixture.vehicleNumber}]`);
        }
    } finally {
        await mongoose.connection.close();
    }
}

seedCars().catch((error) => {
    console.error('Could not seed dummy cars:', error.message);
    process.exitCode = 1;
});
