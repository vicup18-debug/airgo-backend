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
const carRoutes = require('./routes/cars');
const Booking = require('./models/booking');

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
// Need raw body for Paystack Webhook Signature Verification
app.use(express.json({
    verify: (req, res, buf) => {
        req.rawBody = buf;
    }
}));
app.use('/api/bookings', require('./routes/booking'));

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
app.use('/api/cars', carRoutes);
app.use('/api/newsletter', require('./routes/newsletter'));
app.use('/api/affiliates', require('./routes/affiliates'));

// Static Files
app.use('/images', express.static(path.join(__dirname, 'public/images')));

// Root Health Check
app.get('/', (req, res) => {
    res.send('Airgo Engine is running perfectly on Production!');
});

// ==========================================
// 📦 INLINE BOOKING SYSTEM LOGIC
// ==========================================
// (Bookings are fully managed by routes/booking.js)

// ==========================================
// 💳 PAYSTACK WEBHOOK
// ==========================================
const crypto = require('crypto');
app.post('/api/payments/webhook', async (req, res) => {
    try {
        const secret = process.env.PAYSTACK_SECRET_KEY;
        const hash = crypto.createHmac('sha512', secret).update(req.rawBody).digest('hex');

        if (hash === req.headers['x-paystack-signature']) {
            const event = req.body;
            if (event.event === 'charge.success') {
                const reference = event.data.reference;
                const bookingId = event.data.metadata?.bookingId;
                
                if (bookingId) {
                    const booking = await Booking.findById(bookingId);
                    if (booking) {
                        booking.status = 'Paid';
                        booking.paymentReference = reference;
                        await booking.save();

                        // Credit Affiliate if referred
                        if (booking.referredBy && !booking.affiliateCredited) {
                            try {
                                const Affiliate = require('./models/affiliate');
                                const affiliate = await Affiliate.findOne({ email: booking.referredBy.toLowerCase() });
                                if (affiliate) {
                                    const price = typeof booking.totalPrice === 'string'
                                        ? parseInt(booking.totalPrice.replace(/[^0-9]/g, ''))
                                        : Number(booking.totalPrice) || 0;
                                    const rate = booking.itemType === 'hotel' ? 0.10 : 0.05;
                                    const commission = Math.round(price * rate);
                                    
                                    affiliate.commissionEarned = (affiliate.commissionEarned || 0) + commission;
                                    await affiliate.save();
                                    
                                    booking.affiliateCredited = true;
                                    await booking.save();
                                    console.log(`✅ Webhook: Credited affiliate ${affiliate.email} with ₦${commission.toLocaleString()}`);
                                }
                            } catch (affErr) {
                                console.error("Webhook affiliate credit error:", affErr);
                            }
                        }
                        console.log(`✅ Paystack Webhook Verified & Booking ${bookingId} marked as Paid.`);
                    }
                }
            }
        }
        res.sendStatus(200);
    } catch (error) {
        console.error('Webhook Error:', error);
        res.sendStatus(500);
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