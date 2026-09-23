const mongoose = require('mongoose');
const dotenv = require('dotenv');
dotenv.config({ path: './.env' });

const mongoURI = process.env.MONGO_URI;

mongoose.connect(mongoURI)
    .then(async () => {
        console.log('MongoDB connected');
        const roomSchema = new mongoose.Schema({}, { strict: false });
        const Room = mongoose.model('Room', roomSchema);
        
        const rooms = await Room.find({});
        console.log(`Found ${rooms.length} rooms total.`);
        rooms.forEach(room => {
            console.log(`- ID: ${room._id}, hotelName: "${room.hotelName}", name: "${room.name}", partnerId: ${room.partnerId}`);
        });
        
        console.log('Done');
        process.exit(0);
    })
    .catch(err => {
        console.error(err);
        process.exit(1);
    });
