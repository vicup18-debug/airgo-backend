const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const swaggerUi = require('swagger-ui-express');
const swaggerDocument = require('./docs/swagger');
require('dotenv').config({ path: path.join(__dirname, '.env') });

// Refuse to start without a real JWT secret (there is no built-in default any more).
require('./utils/jwtSecret').assertJwtSecretConfigured();

// Modular route registrars
const { registerCoreRoutes } = require('./core');
const clientModule = require('./modules/client');
const { registerPropertyManagementRoutes } = require('./modules/property-management');
const { registerCarManagementRoutes } = require('./modules/car-management');
const { registerFlightRoutes } = require('./modules/flights');
const Booking = require('./models/booking');

// Initialize App
const app = express();

// Log every API request the moment it arrives (before body parsing), then again with its outcome.
// An upload that never reaches the server shows no "incoming" line; a dropped one shows "closed early".
app.use((req, res, next) => {
    if (!req.originalUrl.startsWith('/api/') || req.originalUrl.startsWith('/api/version')) return next();
    const started = Date.now();
    const sizeMb = (Number(req.headers['content-length'] || 0) / 1048576).toFixed(1);
    const tag = `${req.method} ${req.originalUrl.split('?')[0]}`;
    if (req.method !== 'GET') console.log(`[req] incoming ${tag} (${sizeMb} MB declared)`);
    res.on('finish', () => { if (req.method !== 'GET' || res.statusCode >= 400) console.log(`[req] ${tag} -> ${res.statusCode} (${Date.now() - started} ms)`); });
    res.on('close', () => { if (!res.writableFinished) console.warn(`[req] ${tag} CLOSED EARLY by the client/network after ${Date.now() - started} ms (${sizeMb} MB declared)`); });
    next();
});
const server = http.createServer(app);

// ==========================================
// 🛡️ ELITE CORS & SECURITY CONFIGURATION
// ==========================================
const allowedOrigins = [
    'https://airgo.ng',
    'https://www.airgo.ng',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:3001',
    'http://127.0.0.1:3001',
    'http://localhost:3002',
    'http://127.0.0.1:3002',
    'http://localhost:5000',
    'http://127.0.0.1:5000',
    'http://localhost:8081',
    'http://127.0.0.1:8081',
    'http://localhost:19006',
    'http://127.0.0.1:19006'
];
const localExpoOrigin = /^http:\/\/(?:10\.(?:\d{1,3}\.){2}\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}):(?:8081|19006)$/;

const corsOptions = {
    origin: function (origin, callback) {
        // Allow requests with no origin (like mobile apps)
        if (!origin) return callback(null, true);
        if (allowedOrigins.indexOf(origin) === -1 &&
            !(process.env.NODE_ENV !== 'production' && localExpoOrigin.test(origin))) {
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
    limit: '64mb',
    // Only the Paystack webhook needs the raw bytes (to check its signature). Keeping a second copy of
    // every request held big sign-up uploads (several photos) in memory twice on a 512 MB server.
    verify: (req, res, buf) => {
        if (req.originalUrl && req.originalUrl.startsWith('/api/payments/webhook')) req.rawBody = buf;
    }
}));

// Interactive Swagger documentation and the machine-readable OpenAPI document.
app.get('/api-docs.json', (req, res) => res.json(swaggerDocument));
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument, {
    customSiteTitle: 'Airgo API Documentation',
    customCss: '.swagger-ui .topbar { display: none } .swagger-ui .info { margin: 32px 0 }',
    swaggerOptions: {
        persistAuthorization: true,
        displayRequestDuration: true,
        filter: true,
        tagsSorter: 'alpha',
        operationsSorter: 'alpha'
    }
}));

// ==========================================
// ⚡ SECURE WEBSOCKETS SETUP
// ==========================================
const io = new Server(server, {
    cors: {
        origin: allowedOrigins,
        methods: ["GET", "POST"]
    }
});
app.set('io', io);
clientModule.connectClientRealtime(io);

// ==========================================
// 🛣️ ROUTE MOUNTING
// ==========================================
registerCoreRoutes(app);
clientModule.registerClientRoutes(app);
registerPropertyManagementRoutes(app);
registerCarManagementRoutes(app);
registerFlightRoutes(app);

// Static Files
app.use('/images', express.static(path.join(__dirname, 'public/images')));
app.use('/uploads', express.static(path.join(__dirname, 'public/uploads')));

// Root Health Check
// Which code is live: Render sets RENDER_GIT_COMMIT on every deploy. Open /api/version in a browser to check.
app.get('/api/version', (req, res) => {
    res.json({
        commit: (process.env.RENDER_GIT_COMMIT || 'unknown').slice(0, 7),
        branch: process.env.RENDER_GIT_BRANCH || 'unknown',
        features: ['negotiation-limits', 'delivery-recipient-details', 'pin-email-code', 'flights']
    });
});

app.get('/', (req, res) => {
    res.send('Airgo Engine is running perfectly on Production!');
});

// ==========================================
// 📦 INLINE BOOKING SYSTEM LOGIC
// ==========================================
// (Bookings are managed by modules/client/routes/booking.js)

// ==========================================
// 💳 PAYSTACK RETURN PAGE (driver wallet top-ups)
// ==========================================
// Paystack sends the driver here after paying. We confirm the payment with Paystack straight away
// (so the wallet is credited even if the app was closed) and then hand the driver back to Airgo Drive.
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
app.get('/api/payments/driver-return', async (req, res) => {
    const reference = String(req.query.reference || req.query.trxref || '');
    const valid = /^AGD-[A-Za-z0-9-]{1,80}$/.test(reference);
    let status = 'pending';
    if (valid) {
        try {
            status = (await require('./utils/driverWallet').verifyTopUp(reference)).status;
        } catch (error) {
            console.warn(`Could not confirm top up ${reference} on return:`, error.message);
        }
    }
    const query = valid ? `?reference=${encodeURIComponent(reference)}` : '';
    const appUrl = `airgo-driver://wallet-top-up${query}`;
    const intentUrl = `intent://wallet-top-up${query}#Intent;scheme=airgo-driver;package=ng.airgo.drive;end`;
    const title = status === 'success' ? 'Payment received' : status === 'failed' ? 'Payment not completed' : 'Confirming your payment';
    const copy = status === 'success'
        ? 'Your Airgo Drive wallet has been topped up. Taking you back to the app…'
        : status === 'failed'
            ? 'Paystack did not complete this payment. Go back to the app to try again.'
            : 'We are confirming your payment with Paystack. Your wallet updates automatically in the app.';
    res.set('Cache-Control', 'no-store').type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} · Airgo Drive</title>
<style>body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f5f7fb;color:#0f172a;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px;box-sizing:border-box}
main{max-width:420px;text-align:center}h1{font-size:22px;margin:0 0 8px}p{color:#475569;line-height:1.5;margin:0 0 24px}
a{display:block;background:#020181;color:#fff;text-decoration:none;padding:14px 18px;border-radius:12px;font-weight:600}</style></head>
<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(copy)}</p>
<a id="back" href="${escapeHtml(appUrl)}">Return to Airgo Drive</a></main>
<script>(function(){var android=/android/i.test(navigator.userAgent);var url=android?${JSON.stringify(intentUrl)}:${JSON.stringify(appUrl)};
document.getElementById('back').href=url;setTimeout(function(){window.location.replace(url);},${status === 'success' ? 600 : 1200});})();</script>
</body></html>`);
});

// ==========================================
// 💳 PAYSTACK RETURN PAGE (customer app: hotel and car-hire payments)
// ==========================================
// Paystack sends the customer here when they finish paying in the browser. This page opens the Airgo
// app on the screen they paid from, which confirms the payment and shows the booking.
const CUSTOMER_RETURN_SCREENS = { payment: 'Hotel booking', 'car-hire-payment': 'Car hire', 'flight-payment': 'Flight booking' };
app.get('/api/payments/return/:screen', (req, res) => {
    const screen = Object.prototype.hasOwnProperty.call(CUSTOMER_RETURN_SCREENS, req.params.screen) ? req.params.screen : 'payment';
    const reference = String(req.query.reference || req.query.trxref || '');
    const query = /^[A-Za-z0-9_.=-]{1,120}$/.test(reference) ? `?reference=${encodeURIComponent(reference)}` : '';
    const appUrl = `airgo://${screen}${query}`;
    const intentUrl = `intent://${screen}${query}#Intent;scheme=airgo;package=ng.airgo.app;end`;
    res.set('Cache-Control', 'no-store').type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Returning to Airgo</title>
<style>body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f5f7fb;color:#0f172a;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px;box-sizing:border-box}
main{max-width:420px;text-align:center}h1{font-size:22px;margin:0 0 8px}p{color:#475569;line-height:1.5;margin:0 0 24px}
a{display:block;background:#020181;color:#fff;text-decoration:none;padding:14px 18px;border-radius:12px;font-weight:600}</style></head>
<body><main><h1>Taking you back to Airgo</h1><p>We are confirming your payment. Your ${escapeHtml(CUSTOMER_RETURN_SCREENS[screen].toLowerCase())} updates in the app as soon as Paystack confirms it.</p>
<a id="back" href="${escapeHtml(appUrl)}">Return to the Airgo app</a></main>
<script>(function(){var android=/android/i.test(navigator.userAgent);var url=android?${JSON.stringify(intentUrl)}:${JSON.stringify(appUrl)};
document.getElementById('back').href=url;setTimeout(function(){window.location.replace(url);},500);})();</script>
</body></html>`);
});

// ==========================================
// 💳 PAYSTACK WEBHOOK
// ==========================================
const crypto = require('crypto');
app.post('/api/payments/webhook', async (req, res) => {
    try {
        const secret = (process.env.PAYSTACK_SECRET_KEY || '').trim();
        const hash = crypto.createHmac('sha512', secret).update(req.rawBody).digest('hex');

        if (hash === req.headers['x-paystack-signature']) {
            const event = req.body;
            if (event.event === 'charge.success') {
                const reference = event.data.reference;
                const metadata = typeof event.data.metadata === 'string' ? JSON.parse(event.data.metadata) : event.data.metadata;
                const bookingId = metadata?.bookingId;

                if (metadata?.purpose === 'flight-order') {
                    const order = await require('./services/flights').fulfilPayment(reference, event.data.amount, event.data.paid_at ? new Date(event.data.paid_at) : new Date());
                    console.log(`✈️ Flight payment ${reference}: ${order ? order.status : 'no matching booking'}.`);
                } else if (metadata?.purpose === 'driver-wallet-topup') {
                    const { creditTopUp } = require('./utils/driverWallet');
                    const credited = await creditTopUp(reference, event.data.requested_amount || event.data.amount);
                    console.log(`Driver wallet top up ${reference}: ${credited.credited ? 'credited' : credited.reason}.`);
                } else if (bookingId) {
                    const target = await Booking.findById(bookingId);
                    const expected = target && Math.round(Number(String(target.totalPrice).replace(/[^0-9.-]/g, '')) * 100);
                    if (target && expected === event.data.amount &&
                        (!target.paymentReference || target.paymentReference === reference ||
                            (target.previousPaymentReferences || []).includes(reference))) {
                        const booking = await clientModule.bookingRouter.confirmBookingPayment(bookingId, reference);
                        if (booking) console.log(`✅ Paystack Webhook Verified & Booking ${bookingId} marked as Paid.`);
                    } else {
                        console.error(`Paystack payment did not match booking ${bookingId}.`);
                    }
                }
            } else if (event.event.startsWith('refund.')) {
                const reference = event.data?.transaction_reference;
                const status = event.data?.status;
                if (reference && status) {
                    await Booking.updateOne({ paymentReference: reference, status: 'Cancelled' },
                        { $set: { refundStatus: status } });
                    const flightRefund = status === 'processed' ? 'processed' : status === 'failed' ? 'failed' : null;
                    if (flightRefund) {
                        await require('./models/flightOrder').updateOne({ 'payment.reference': reference, 'refund.status': { $in: ['pending', 'failed'] } },
                            { $set: { 'refund.status': flightRefund, 'refund.updatedAt': new Date() } });
                    }
                }
            } else if (event.event === 'transfer.success') {
                const TripPayment = require('./models/tripPayment');
                const transferCode = event.data.transfer_code;
                const payment = await TripPayment.findOne({ paystackTransferCode: transferCode });
                if (payment) {
                    payment.payoutStatus = 'success';
                    payment.paymentStatus = 'released';
                    payment.payoutReleasedAt = new Date();
                    await payment.save();
                    
                    const Booking = require('./models/booking');
                    const booking = await Booking.findById(payment.tripId);
                    if (booking) {
                        booking.status = 'Completed & Disbursed';
                        await booking.save();
                    }
                    console.log(`✅ Paystack Webhook Verified & Payout ${payment._id} marked as Success.`);
                }
            } else if (event.event === 'transfer.failed' || event.event === 'transfer.reversed') {
                const TripPayment = require('./models/tripPayment');
                const transferCode = event.data.transfer_code;
                const payment = await TripPayment.findOne({ paystackTransferCode: transferCode });
                if (payment) {
                    payment.payoutStatus = 'failed';
                    // We intentionally leave paymentStatus as 'held' so it can be retried by admin
                    await payment.save();
                    console.log(`❌ Paystack Webhook Verified & Payout ${payment._id} failed.`);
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
    .then(() => {
        console.log("✅ Airgo Database Connected");
        // Start Escrow Payout Cron Job
        const startPayoutCron = require('./cron/payoutCron');
        startPayoutCron();
        require('./cron/flightCron').startFlightCron();
    })
    .catch(err => console.log("❌ DB Connection Error:", err));

// WebSocket Interaction Logic
const { identifySocket, canJoinPersonalRoom, canJoinBookingRoom, canJoinDrivers } = require('./services/socketAccess');
io.use(identifySocket);

io.on('connection', (socket) => {
    // Every room join is checked; a refused join is logged and ignored.
    const refuse = (event, id) => console.warn(`🚫 Socket ${socket.id} (user ${socket.data.userId || 'anonymous'}) refused ${event} ${id || ''}`);
    console.log('⚡ Secure WebSocket Connection:', socket.id);

    // Join a specific booking room for real-time matching updates
    socket.on('join_booking', async ({ bookingId } = {}) => {
        if (!(await canJoinBookingRoom(socket, bookingId))) return refuse('join_booking', bookingId);
        socket.join(`booking_${bookingId}`);
        console.log(`👤 Socket ${socket.id} joined matching room: booking_${bookingId}`);
    });

    socket.on('leave_booking', ({ bookingId } = {}) => {
        socket.leave(`booking_${bookingId}`);
        console.log(`👤 Socket ${socket.id} left matching room: booking_${bookingId}`);
    });

    // Join drivers general channel for real-time alerts
    socket.on('join_drivers', async (data) => {
        if (!(await canJoinDrivers(socket))) return refuse('join_drivers');
        socket.join('drivers_room');
        console.log(`👤 Socket ${socket.id} joined drivers general alert channel`);
        
        const city = data && data.city ? data.city.toLowerCase().trim() : '';
        if (city) {
            socket.join(`drivers_${city}`);
            console.log(`👤 Socket ${socket.id} joined drivers alert channel for city: ${city}`);
        }
    });

    // Join partner room for private booking payment alerts
    socket.on('join_partner', async ({ partnerId } = {}) => {
        if (!(await canJoinPersonalRoom(socket, partnerId))) return refuse('join_partner', partnerId);
        if (partnerId) {
            socket.join(`partner_${partnerId}`);
            console.log(`👤 Socket ${socket.id} joined partner room: partner_${partnerId}`);
        }
    });

    // Join private driver room for targeted dispatches
    socket.on('join_driver', async ({ driverId } = {}) => {
        if (!(await canJoinPersonalRoom(socket, driverId))) return refuse('join_driver', driverId);
        if (driverId) {
            socket.join(driverId);
            socket.driverId = driverId;
            console.log(`👤 Socket ${socket.id} joined driver room: ${driverId}`);
            try {
                const User = require('./models/user');
                const { MIN_ONLINE_BALANCE } = require('./utils/driverWallet');
                // Only drivers whose wallet is above the minimum can be online.
                const marked = await User.updateOne(
                    { _id: driverId, driverWalletBalance: { $gt: MIN_ONLINE_BALANCE } },
                    { $set: { isOnline: true } });
                console.log(marked.modifiedCount || marked.matchedCount ? `🟢 Driver ${driverId} marked online` : `🔸 Driver ${driverId} stays offline (wallet too low)`);
            } catch (err) {
                console.error(`Error marking driver ${driverId} online:`, err);
            }
        }
    });

    // Join a specific booking room
    socket.on('join_booking_chat', async ({ bookingId } = {}) => {
        if (!(await canJoinBookingRoom(socket, bookingId))) return refuse('join_booking_chat', bookingId);
        socket.join(bookingId);
        console.log(`👤 Socket ${socket.id} joined booking chat room: ${bookingId}`);
    });

    // Leave a specific booking room
    socket.on('leave_booking_chat', ({ bookingId } = {}) => {
        socket.leave(bookingId);
        console.log(`👤 Socket ${socket.id} left booking chat room: ${bookingId}`);
    });

    // Join private user room for targeted notifications
    socket.on('join_user', async ({ userId } = {}) => {
        if (!(await canJoinPersonalRoom(socket, userId))) return refuse('join_user', userId);
        if (userId) {
            socket.join(userId);
            console.log(`👤 Socket ${socket.id} joined user room: ${userId}`);
        }
    });

    // Real-time message broadcast & notification router
    socket.on('new_chat_message', async (message) => {
        if (!message || !message.bookingId) return;
        // Only people in the booking may post into its chat.
        if (!(await canJoinBookingRoom(socket, message.bookingId))) return refuse('new_chat_message', message.bookingId);
        // Broadcast the message to all participants actively in the chatroom
        io.to(message.bookingId).emit('receive_chat_message', message);
        console.log(`✉️ Chat message broadcast in room ${message.bookingId}`);

        try {
            const Booking = require('./models/booking');
            const { sendPushNotification } = require('./utils/firebase');
            const booking = await Booking.findById(message.bookingId);
            if (!booking) return;

            const isClient = String(message.senderId) === String(booking.userId) || message.senderRole === 'client';
            const chatAlert = {
                bookingId: booking._id.toString(),
                bookingName: booking.itemName || 'Ride Chat',
                senderId: message.senderId,
                senderName: message.senderName || (isClient ? 'Passenger' : 'Driver'),
                senderRole: message.senderRole || (isClient ? 'client' : 'partner'),
                text: message.text,
                createdAt: message.createdAt || new Date().toISOString()
            };

            if (isClient) {
                // Sent by Passenger -> Notify Driver & Partner
                if (booking.driverId) {
                    io.to(booking.driverId).emit('incoming_chat_notification', chatAlert);
                    sendPushNotification(
                        booking.driverId,
                        `💬 New Message from ${chatAlert.senderName}`,
                        message.text,
                        {
                            bookingId: booking._id.toString(),
                            type: 'chat_message',
                            click_action: '/driver'
                        }
                    );
                }
                if (booking.partnerId) {
                    io.to(`partner_${booking.partnerId}`).emit('incoming_chat_notification', chatAlert);
                }
                io.to(`booking_${booking._id}`).emit('incoming_chat_notification', chatAlert);
            } else {
                // Sent by Driver / Partner -> Notify Passenger (Client)
                io.to(`booking_${booking._id}`).emit('incoming_chat_notification', chatAlert);
                if (booking.userId) {
                    io.to(booking.userId).emit('incoming_chat_notification', chatAlert);
                    sendPushNotification(
                        booking.userId,
                        `💬 New Message from Driver (${chatAlert.senderName})`,
                        message.text,
                        {
                            bookingId: booking._id.toString(),
                            type: 'chat_message',
                            click_action: '/dashboard'
                        }
                    );
                }
            }
        } catch (err) {
            console.error("Error in new_chat_message notification router:", err);
        }
    });

    // VoIP signaling forwarder
    socket.on('voip_signal', async (data) => {
        if (data && data.bookingId) {
            socket.to(data.bookingId).emit('voip_signal', data);

            // If it's a new call offer, notify the recipient globally so their chatroom auto-opens!
            if (data.type === 'offer') {
                try {
                    const Booking = require('./models/booking');
                    const User = require('./models/user');
                    const { messaging } = require('./utils/firebase');
                    const booking = await Booking.findById(data.bookingId);
                    
                    if (booking) {
                        // If client is calling -> notify driver room
                        if (data.senderId === booking.userId) {
                            if (booking.driverId) {
                                io.to(booking.driverId).emit('incoming_call_alert', {
                                    bookingId: booking._id.toString(),
                                    bookingName: booking.partnerName || 'Client Call',
                                    callerName: data.senderName || 'Client',
                                    offer: data.offer
                                });
                                console.log(`📡 WebSocket: Routed incoming_call_alert to driver ${booking.driverId}`);
                                
                                // Send background FCM push alert to the driver
                                const driverUser = await User.findById(booking.driverId);
                                if (driverUser && driverUser.fcmToken && messaging) {
                                    try {
                                        const payload = {
                                            notification: {
                                                title: "📞 Incoming Voice Call!",
                                                body: `Call from Passenger regarding trip: ${booking.itemName}`
                                            },
                                            data: {
                                                bookingId: booking._id.toString(),
                                                bookingName: booking.partnerName || 'Client Call',
                                                callerName: data.senderName || 'Client',
                                                offer: JSON.stringify(data.offer),
                                                type: 'incoming_call',
                                                click_action: '/driver'
                                            },
                                            token: driverUser.fcmToken,
                                            android: {
                                                priority: 'HIGH',
                                                notification: {
                                                    sound: 'default',
                                                    channelId: 'airgo-urgent-alerts'
                                                }
                                            }
                                        };
                                        await messaging.send(payload);
                                        console.log(`📡 FCM Push VoIP: Sent incoming call alert to driver ${booking.driverId}`);
                                    } catch (fcmErr) {
                                        console.error("FCM Push VoIP driver error:", fcmErr);
                                    }
                                }
                            }
                        } 
                        // If driver/partner is calling -> notify client in booking room
                        else {
                            io.to(`booking_${booking._id}`).emit('incoming_call_alert', {
                                bookingId: booking._id.toString(),
                                bookingName: booking.partnerName || 'Driver Call',
                                callerName: data.senderName || 'Driver',
                                offer: data.offer
                            });
                            console.log(`📡 WebSocket: Routed incoming_call_alert to client booking_${booking._id}`);
                            
                            // Send background FCM push alert to the passenger (client)
                            const clientUser = await User.findById(booking.userId);
                            if (clientUser && clientUser.fcmToken && messaging) {
                                try {
                                    const payload = {
                                        notification: {
                                            title: "📞 Incoming Voice Call!",
                                            body: `Call from Driver regarding trip: ${booking.itemName}`
                                        },
                                        data: {
                                            bookingId: booking._id.toString(),
                                            bookingName: booking.partnerName || 'Driver Call',
                                            callerName: data.senderName || 'Driver',
                                            offer: JSON.stringify(data.offer),
                                            type: 'incoming_call',
                                            click_action: '/dashboard'
                                        },
                                        token: clientUser.fcmToken,
                                        android: {
                                            priority: 'HIGH',
                                            notification: {
                                                sound: 'default',
                                                channelId: 'airgo-urgent-alerts'
                                            }
                                        }
                                    };
                                    await messaging.send(payload);
                                    console.log(`📡 FCM Push VoIP: Sent incoming call alert to client ${booking.userId}`);
                                } catch (fcmErr) {
                                    console.error("FCM Push VoIP client error:", fcmErr);
                                }
                            }
                        }
                    }
                } catch (err) {
                    console.error("Error routing global incoming call alert:", err);
                }
            }
        }
    });

    socket.on('disconnect', async () => {
        console.log('User disconnected from WebSocket');
        if (socket.driverId) {
            try {
                const User = require('./models/user');
                await User.findByIdAndUpdate(socket.driverId, { isOnline: false });
                console.log(`🔴 Driver ${socket.driverId} marked offline`);
            } catch (err) {
                console.error(`Error marking driver ${socket.driverId} offline:`, err);
            }
        }
    });
});

// Always answer errors (too-large body, bad JSON) with JSON, never Express's HTML error page.
app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status || err.statusCode || 500;
    console.error(`[error] ${req.method} ${req.originalUrl} -> ${status}: ${err.message}`);
    if (err.type === 'entity.too.large') {
        return res.status(413).json({ code: 'PAYLOAD_TOO_LARGE', message: 'Your documents are too large to upload together. Use smaller photos and try again.' });
    }
    res.status(status).json({ code: err.code, message: status >= 500 ? 'Server error' : err.message });
});

// Start the Engine
const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
    require('./utils/keepAlive').startKeepAlive();
    console.log(`
🚀 ==========================================
   AIRGO ENGINE IS LIVE
   Port: ${PORT}
   Env: Production
   Domain: airgo.ng
========================================== 🚀
    `);
});
