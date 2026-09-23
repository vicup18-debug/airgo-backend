const mongoose = require('mongoose');
const dotenv = require('dotenv');
const path = require('path');
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const mongoURI = process.env.MONGO_URI;

mongoose.connect(mongoURI)
    .then(async () => {
        console.log('MongoDB connected');
        
        const Room = require('../models/room');
        const User = require('../models/user');
        const Hotel = require('../models/hotel');
        
        const rooms = await Room.find({});
        console.log(`Found ${rooms.length} rooms total.`);
        
        const myPremiumRooms = await Room.find({ $or: [{ hotelName: 'My Premium Hotel' }, { hotelName: 'Premium Hotel' }] });
        console.log(`Found ${myPremiumRooms.length} rooms with default hotel name`);
        
        for (let room of myPremiumRooms) {
            if (room.partnerId) {
                const partner = await User.findById(room.partnerId);
                if (partner) {
                    const actualName = partner.businessName || partner.name;
                    console.log(`Updating room ${room._id} from '${room.hotelName}' to '${actualName}'`);
                    await Room.updateOne({ _id: room._id }, { $set: { hotelName: actualName } });
                    
                    // Update hotel name as well
                    const hotel = await Hotel.findOne({ name: room.hotelName, partnerId: room.partnerId });
                    if (hotel) {
                        console.log(`Updating hotel ${hotel._id} name from '${hotel.name}' to '${actualName}'`);
                        hotel.name = actualName;
                        await hotel.save();
                    }
                }
            }
        }
        
        console.log('Update complete');
        process.exit(0);
    })
    .catch(err => {
        console.error(err);
        process.exit(1);
    });
