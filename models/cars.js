const mongoose = require('mongoose');

const carSchema = new mongoose.Schema({
    name: { type: String, required: true },
    type: { type: String, required: true },
    price: { type: Number, required: true }, // Store as pure number (e.g., 350000)
    image: { type: String, required: true },
    capacity: String,
    features: String,
    available: { type: Boolean, default: true },
    partnerId: { type: String, default: 'admin' } // Identifies who owns the car
}, { timestamps: true });

module.exports = mongoose.model('Car', carSchema);