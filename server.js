const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
require('dotenv').config();

// Route Imports
const authRoutes = require('./routes/auth');
const hotelRoutes = require('./routes/hotels');
const roomRoutes = require('./routes/rooms');
// const carRoutes = require('./routes/cars'); // Uncomment this once you create the file
const Booking = require('./models/bookings');

// Initialize App
const app = express();
const server = http.createServer(app);

// ==========================================
// 🛡️ ELITE CORS & SECURITY CONFIGURATION
// ==========================================
const allowedOrigins = [
    'https://airgo.ng',
    'https://www.airgo.ng',
    'http://localhost:3000'
];

const corsOptions = {
    origin: function (origin, callback) {
        // Allow requests with no origin (like mobile apps)
        if (!origin) return callback(null, true);
        if (allowedOrigins.indexOf(origin) === -1) {
            const msg = 'The CORS policy for this site does not allow access from the specified Origin.';
            return callback(new Error(msg), false);
        }
        return callback(null, true);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization']
};

app.use(cors(corsOptions));
app.use(express.json());

// ==========================================
// ⚡ SECURE WEBSOCKETS SETUP
// ==========================================
const io = new Server(server, {
    cors: {
        origin: allowedOrigins,
        methods: ["GET", "POST"]
    }
});

// ==========================================
// 🛣️ ROUTE MOUNTING
// ==========================================
app.use('/api/auth', authRoutes);
app.use('/api/hotels', hotelRoutes);
app.use('/api/rooms', roomRoutes);
// app.use('/api/cars', carRoutes); // Placeholder for the new car rental system

// Static Files
app.use('/images', express.static(path.join(__dirname, 'public/images')));

// Root Health Check
app.get('/', (req, res) => {
    res.send('Airgo Engine is running perfectly on Production!');
});

// ==========================================
// 📦 INLINE BOOKING SYSTEM LOGIC
// ==========================================

// 1. Save a new booking (Hotel or Car)
app.post('/api/bookings', async (req, res) => {
    try {
        const newBooking = new Booking(req.body);
        await newBooking.save();

        // Emit real-time alert for the dashboard
        io.emit('new_booking_alert', {
            message: `New booking received for ${req.body.name}`,
            type: req.body.bookingType // e.g., 'hotel' or 'car'
        });

        res.status(201).json(newBooking);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 2. Get bookings for a specific user
app.get('/api/bookings/user/:userId', async (req, res) => {
    try {
        const bookings = await Booking.find({ userId: req.params.userId }).sort({ createdAt: -1 });
        res.status(200).json(bookings);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// 🛰️ INFRASTRUCTURE CONNECTIONS
// ==========================================

// Database Connection
mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/airgo-db')
    .then(() => console.log("✅ Airgo Database Connected"))
    .catch(err => console.log("❌ DB Connection Error:", err));

// WebSocket Interaction Logic
io.on('connection', (socket) => {
    console.log('⚡ Secure WebSocket Connection:', socket.id);

    socket.on('disconnect', () => {
        console.log('User disconnected from WebSocket');
    });
});

// Start the Engine
const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
    console.log(`
🚀 ==========================================
   AIRGO ENGINE IS LIVE
   Port: ${PORT}
   Env: Production
   Domain: airgo.ng
========================================== 🚀
    `);
});