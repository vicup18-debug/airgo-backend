const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const Message = require('../../../models/message');
const Booking = require('../../../models/booking');
const User = require('../../../models/user');
const { getJwtSecret } = require('../../../utils/jwtSecret');

const JWT_SECRET = getJwtSecret();

// Local Auth Helper
async function getAuthUser(req) {
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return null;
        }
        const token = authHeader.split(' ')[1];
        const decoded = jwt.verify(token, JWT_SECRET);
        if (!decoded || !decoded.userId) {
            return null;
        }
        return await User.findById(decoded.userId);
    } catch (err) {
        return null;
    }
}

// 🟢 1. GET ALL MESSAGES FOR A BOOKING
router.get('/booking/:bookingId', async (req, res) => {
    try {
        const user = await getAuthUser(req);
        if (!user) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        const booking = await Booking.findById(req.params.bookingId);
        if (!booking) {
            return res.status(404).json({ message: "Booking not found." });
        }

        // Authorize access: client, partner, driver, or admin can read the chat
        const isClient = booking.userId === user._id.toString();
        const isPartner = booking.partnerId === user._id.toString();
        const isDriver = booking.driverId === user._id.toString();
        const isAdmin = user.role === 'admin';

        if (!isClient && !isPartner && !isDriver && !isAdmin) {
            return res.status(403).json({ message: "Forbidden. You cannot view this chat." });
        }

        const messages = await Message.find({ bookingId: req.params.bookingId }).sort({ createdAt: 1 });
        res.status(200).json(messages);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// 🟢 2. POST: Send a Message (REST Backup & REST client compatibility)
router.post('/message', async (req, res) => {
    try {
        const user = await getAuthUser(req);
        if (!user) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        const { bookingId, text } = req.body;
        if (!bookingId || !text) {
            return res.status(400).json({ message: "Booking ID and text are required." });
        }

        const booking = await Booking.findById(bookingId);
        if (!booking) {
            return res.status(404).json({ message: "Booking not found." });
        }

        // Authorize access: client, partner, driver, or admin can write
        const isClient = booking.userId === user._id.toString();
        const isPartner = booking.partnerId === user._id.toString();
        const isDriver = booking.driverId === user._id.toString();
        const isAdmin = user.role === 'admin';

        if (!isClient && !isPartner && !isDriver && !isAdmin) {
            return res.status(403).json({ message: "Forbidden. You cannot send messages in this chat." });
        }

        // 🚨 PHONE NUMBER FILTER: Block if message has 10 or more digits (more than 9 digits)
        const phoneRegex = /(?:\d[\s\-\.\(\)\+]*){10,}/;
        if (phoneRegex.test(text)) {
            return res.status(400).json({ message: "Phone number exchange is prohibited to prevent off-platform transactions." });
        }

        const senderRole = isAdmin ? 'admin' : (isDriver ? 'driver' : (isPartner ? 'partner' : 'client'));

        const newMessage = new Message({
            bookingId,
            senderId: user._id.toString(),
            senderName: user.name,
            senderRole,
            text
        });

        const savedMessage = await newMessage.save();

        // ⚡ REAL-TIME DISPATCH & NOTIFICATIONS
        const io = req.app.get('io');
        if (io) {
            io.to(bookingId).emit('receive_chat_message', savedMessage);
            
            const chatAlert = {
                bookingId: booking._id.toString(),
                bookingName: booking.itemName || 'Ride Chat',
                senderId: user._id.toString(),
                senderName: user.name || (isClient ? 'Passenger' : 'Driver'),
                senderRole,
                text: savedMessage.text,
                createdAt: savedMessage.createdAt
            };

            if (isClient) {
                // Sent by Passenger -> Notify Driver & Partner
                if (booking.driverId) {
                    io.to(booking.driverId).emit('incoming_chat_notification', chatAlert);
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
                }
            }
        }

        // 📱 BACKGROUND FCM PUSH NOTIFICATION
        try {
            const { sendPushNotification } = require('../../../utils/firebase');
            if (isClient) {
                const targetId = booking.driverId || booking.partnerId;
                if (targetId) {
                    sendPushNotification(
                        targetId,
                        `💬 New Message from ${user.name || 'Passenger'}`,
                        savedMessage.text,
                        {
                            bookingId: booking._id.toString(),
                            type: 'chat_message',
                            click_action: booking.driverId ? '/driver' : '/partner'
                        }
                    );
                }
            } else {
                if (booking.userId) {
                    sendPushNotification(
                        booking.userId,
                        `💬 New Message from Driver (${user.name || 'Driver'})`,
                        savedMessage.text,
                        {
                            bookingId: booking._id.toString(),
                            type: 'chat_message',
                            click_action: '/dashboard'
                        }
                    );
                }
            }
        } catch (pushErr) {
            console.error("Chat FCM push error:", pushErr);
        }

        res.status(201).json(savedMessage);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// 🟢 3. GET ACTIVE CHATROOMS (Superadmin only)
router.get('/active', async (req, res) => {
    try {
        const user = await getAuthUser(req);
        if (!user || user.role !== 'admin') {
            return res.status(403).json({ message: "Forbidden. Admin access required." });
        }

        // Aggregate unique bookingIds with chats
        const activeBookingIds = await Message.distinct('bookingId');
        
        // Find booking details
        const bookings = await Booking.find({ _id: { $in: activeBookingIds } }).sort({ createdAt: -1 });

        // Map bookings to chatroom sessions, including last message
        const chatrooms = await Promise.all(bookings.map(async (booking) => {
            const lastMessage = await Message.findOne({ bookingId: booking._id }).sort({ createdAt: -1 });
            return {
                booking,
                lastMessage
            };
        }));

        res.status(200).json(chatrooms);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

module.exports = router;
