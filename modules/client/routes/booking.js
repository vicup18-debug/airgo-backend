const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const nodemailer = require('nodemailer');
const PDFDocument = require('pdfkit');
const jwt = require('jsonwebtoken');
const User = require('../../../models/user');
const Booking = require('../../../models/booking');
const Room = require('../../../models/room'); 
const Hotel = require('../../../models/hotel');
const Car = require('../../../models/cars'); 
const AuditLog = require('../../../models/auditLog');
const { bookingReference } = require('../../../utils/bookingRef');
const TripPayment = require('../../../models/tripPayment');
const Rating = require('../../../models/rating');
const crypto = require('crypto');
const { sendPushNotification } = require('../../../utils/firebase');
const { getDriverBidBlockReason, getClientBidBlockReason } = require('../../../utils/tripGuards');
const { stayPrice } = require('../../../utils/stayPricing');
const { bookingAccess } = require('../../../utils/bookingAccess');
const { getJwtSecret } = require('../../../utils/jwtSecret');
const { requestForDrivers } = require('../../../services/socketAccess');
const { PIN_PROTECTED_STATUSES, sendPinError, verifyDisbursementPin } = require('../../../utils/disbursementPin');
const { counterBlockReason, recordCounter } = require('../../../utils/negotiation');
const { ratingSummary } = require('../../../utils/ratings');

let ioInstance = null;

const formatDisplayDate = (dateStr, itemType) => {
    if (!dateStr) return 'N/A';
    try {
        const parts = dateStr.split('T');
        const datePart = parts[0];
        
        const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        const [year, month, day] = datePart.split('-').map(Number);
        
        if (!year || !month || !day) return dateStr;
        
        const formattedDate = `${months[month - 1]} ${day}, ${year}`;
        
        if (itemType === 'hotel') {
            return `${formattedDate} at 12:00 PM`;
        } else {
            if (parts[1]) {
                const [hourStr, minStr] = parts[1].split(':');
                let hour = parseInt(hourStr, 10);
                const min = minStr ? minStr.substring(0, 2) : '00';
                const ampm = hour >= 12 ? 'PM' : 'AM';
                hour = hour % 12;
                hour = hour ? hour : 12;
                return `${formattedDate} at ${hour}:${min} ${ampm}`;
            }
            return formattedDate;
        }
    } catch (e) {
        return dateStr;
    }
};
// `actor` is who made the change ('client' or 'partner'), so they are not notified of their own action.
const broadcastBookingUpdate = (req, booking, { actor } = {}) => {
    try {
        const io = req ? req.app.get('io') : ioInstance;
        if (io) {
            io.to(`booking_${booking._id}`).emit('booking_updated', booking);
            if (booking.userId) {
                io.to(booking.userId.toString()).emit('booking_updated', booking);
            }
            if (booking.partnerId) {
                io.to(`partner_${booking.partnerId}`).emit('booking_updated', booking);
            }
            if (booking.driverId) {
                io.to(booking.driverId.toString()).emit('booking_updated', booking);
            }
            // Not sent to the whole drivers channel: it carried every customer's contact details
            // to every connected driver. Assigned drivers/partners already get it in their own rooms.
            console.log(`📡 WebSocket: booking_updated event broadcast for ${booking._id}`);
        }

        // FCM background push — targets native device token so sleeping phones wake up.
        // We use setImmediate so the HTTP response is never blocked by the FCM round-trip.
        setImmediate(async () => {
            try {
                const status = booking.status;
                const offerStatus = booking.offerStatus;
                const isCarHire = booking.itemType === 'car' && !booking.rideRequestId;

                if (status === 'Trip Started') {
                    await sendPushNotification(
                        booking.userId,
                        '🚗 Your Trip Has Started!',
                        `Driver is on the way for ${booking.itemName}. Have a safe journey!`,
                        { bookingId: booking._id.toString(), type: 'trip_started', click_action: '/dashboard' }
                    );
                } else if (status === 'Completed' || status === 'Completed & Disbursed') {
                    await sendPushNotification(
                        booking.userId,
                        '✅ Trip Completed!',
                        `Your trip for ${booking.itemName} has been completed. Thank you for riding with Airgo!`,
                        { bookingId: booking._id.toString(), type: 'trip_completed', click_action: '/dashboard' }
                    );
                } else if (status === 'Cancelled') {
                    // Tell the other side; whoever cancelled already knows. (A car-hire owner's decline is
                    // pushed to the customer where it happens, with its own wording.)
                    if (actor !== 'client' && !(isCarHire && actor === 'partner')) {
                        await sendPushNotification(
                            booking.userId,
                            '❌ Booking Cancelled',
                            `Your booking for ${booking.itemName} has been cancelled.`,
                            { bookingId: booking._id.toString(), itemType: booking.itemType,
                                type: 'booking_cancelled', click_action: '/dashboard', targetApp: 'client' }
                        );
                    }
                    const declined = actor === 'client' && offerStatus === 'Rejected';
                    if (actor !== 'partner') {
                        if (isCarHire && booking.partnerId) {
                            await sendPushNotification(
                                booking.partnerId,
                                declined ? '❌ Customer Declined' : '❌ Booking Cancelled',
                                declined ? `The customer declined your price for ${booking.itemName}.` : `The hire booking for ${booking.itemName} was cancelled.`,
                                { bookingId: booking._id.toString(), type: 'booking_cancelled', click_action: '/car-hire', targetApp: 'vehicle' }
                            );
                        } else if (booking.driverId) {
                            await sendPushNotification(
                                booking.driverId,
                                declined ? '❌ Customer Declined' : '❌ Trip Cancelled',
                                declined ? `The customer declined your price for ${booking.itemName}.` : `The booking for ${booking.itemName} was cancelled by the client.`,
                                { bookingId: booking._id.toString(), type: declined ? 'client_rejected' : 'booking_cancelled', click_action: '/driver', targetApp: 'vehicle' }
                            );
                        }
                    }
                } else if (status === 'Confirmed') {
                    await sendPushNotification(
                        booking.userId,
                        '✅ Booking Confirmed',
                        `${booking.itemName} has confirmed your booking.`,
                        { bookingId: booking._id.toString(), itemType: booking.itemType,
                            type: 'booking_confirmed', channelId: 'bookings' }
                    );
                } else if (status === 'Trip Start Pending') {
                    await sendPushNotification(
                        booking.userId,
                        '🚗 Driver Is Ready to Start',
                        `Confirm when your trip for ${booking.itemName} begins.`,
                        { bookingId: booking._id.toString(), type: 'trip_start_pending', channelId: 'rides' }
                    );
                } else if (status === 'Trip End Pending') {
                    await sendPushNotification(
                        booking.userId,
                        '🏁 Confirm Trip Completion',
                        `Your driver marked the trip for ${booking.itemName} as complete.`,
                        { bookingId: booking._id.toString(), type: 'trip_end_pending', channelId: 'rides' }
                    );
                } else if (status === 'Paid - Escrow Secured' || status === 'Paid') {
                    // Payment confirmed — notify hotel partner, car owner for car hire, or driver for rides
                    if (booking.itemType === 'hotel' && booking.partnerId) {
                        await sendPushNotification(
                            booking.partnerId,
                            '💰 Hotel Booking Payment Secured!',
                            `Airgo booking ${bookingReference(booking)}: ${booking.clientName || 'Guest'} paid for ${booking.itemName}. Arriving ${formatDisplayDate(booking.checkIn, 'hotel')}.`,
                            { bookingId: booking._id.toString(), itemType: 'hotel', type: 'payment_secured', targetApp: 'property', channelId: 'bookings', url: '/bookings', click_action: '/dashboard' }
                        );
                    } else if (booking.itemType === 'car' && !booking.rideRequestId && booking.partnerId) {
                        await sendPushNotification(
                            booking.partnerId,
                            '💰 Payment Secured in Escrow!',
                            `Client has paid for ${booking.itemName}. Funds are secured in escrow.`,
                            { bookingId: booking._id.toString(), type: 'payment_secured', click_action: '/car-hire' }
                        );
                    } else if (booking.driverId) {
                        await sendPushNotification(
                            booking.driverId,
                            '💰 Payment Secured in Escrow!',
                            `Client has paid for ${booking.itemName}. Prepare for pickup!`,
                            { bookingId: booking._id.toString(), type: 'payment_secured', click_action: '/driver' }
                        );
                    }
                } else if (isCarHire) {
                    // Car-hire prices: the owner's price, acceptance and decline are pushed to the customer
                    // where the owner answers (PUT /:id). Here only the customer's counter goes to the owner.
                    if (offerStatus === 'Pending Partner' && actor === 'client' && booking.partnerId) {
                        const counterAmt = offerAmount(booking.offeredPrice || booking.totalPrice);
                        const formattedPrice = counterAmt > 0 ? ` of ₦${counterAmt.toLocaleString('en-NG')}` : '';
                        await sendPushNotification(
                            booking.partnerId,
                            '💬 Customer Counter-Offer',
                            `The customer offered${formattedPrice} for ${booking.itemName}. Tap to accept or reply.`,
                            { bookingId: booking._id.toString(), type: 'partner_counter', click_action: '/car-hire', targetApp: 'vehicle' }
                        );
                        try {
                            const partner = await User.findById(booking.partnerId);
                            if (partner && partner.email && !partner.email.includes('@airgo.ng')) {
                                const counterAmt = Number(booking.offeredPrice || booking.totalPrice || 0);
                                const formattedPrice = counterAmt > 0 ? `₦${counterAmt.toLocaleString()}` : 'a counter-bid';
                                const mailOptions = {
                                    from: '"Airgo Car Hire" <no-reply@airgo.ng>',
                                    to: partner.email,
                                    subject: `💬 [Airgo] Counter-Bid Received: ${booking.itemName}`,
                                    text: `Hello ${partner.businessName || partner.name},\n\nThe client has sent a counter-bid of ${formattedPrice} for ${booking.itemName}.\n\nPlease open your Airgo Drive app to review and respond.\n\nBest regards,\nAirgo Team`,
                                    html: `<h3>Hello ${partner.businessName || partner.name},</h3><p>The client has sent a counter-bid of <strong>${formattedPrice}</strong> for <strong>${booking.itemName}</strong>.</p><p>Please open your Airgo Drive app to review and accept or send a counter-offer.</p><p>Best regards,<br>Airgo Team</p>`
                                };
                                if (process.env.RESEND_API_KEY) {
                                    const axios = require('axios');
                                    await axios.post('https://api.resend.com/emails', {
                                        from: process.env.RESEND_FROM_EMAIL || mailOptions.from,
                                        to: mailOptions.to,
                                        subject: mailOptions.subject,
                                        html: mailOptions.html,
                                        text: mailOptions.text
                                    }, {
                                        headers: {
                                            'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
                                            'Content-Type': 'application/json'
                                        }
                                    });
                                } else {
                                    await transporter.sendMail(mailOptions);
                                }
                            }
                        } catch (emailErr) {
                            console.error('Failed to email partner on client counter-bid:', emailErr.message);
                        }
                    }
                } else if (offerStatus === 'Accepted' && status === 'Pending Escrow' && actor !== 'client') {
                    // Driver accepted the client's counter-offer — notify the client to pay
                    await sendPushNotification(
                        booking.userId,
                        '✅ Driver Accepted Your Offer!',
                        `Your counter-offer for ${booking.itemName} was accepted. Tap to complete payment.`,
                        { bookingId: booking._id.toString(), type: 'driver_accepted', click_action: '/dashboard', targetApp: 'client' }
                    );
                } else if (offerStatus === 'Pending Client' && actor !== 'client') {
                    // Driver countered back — notify the client to review
                    await sendPushNotification(
                        booking.userId,
                        '💬 Driver Counter-Offer!',
                        `The driver countered your offer on ${booking.itemName}. Tap to review.`,
                        { bookingId: booking._id.toString(), type: 'driver_counter_counter', requestType: booking.itemId === 'package_delivery' ? 'delivery' : 'ride', targetApp: 'client' }
                    );
                } else if (offerStatus === 'Pending Partner' && actor === 'client' && booking.driverId) {
                    // The customer countered the driver's (or rider's) price on a ride or delivery
                    const isDelivery = booking.itemId === 'package_delivery';
                    const counterAmt = offerAmount(booking.offeredPrice || booking.totalPrice);
                    await sendPushNotification(
                        booking.driverId,
                        '💬 Counter-Offer From Customer',
                        `The customer offered ₦${counterAmt.toLocaleString('en-NG')} for ${isDelivery ? 'the delivery' : 'the ride'}. Open Airgo Drive to accept, reject or counter.`,
                        { bookingId: booking._id.toString(), type: 'client_counter', click_action: '/driver', targetApp: 'vehicle', channelId: isDelivery ? 'deliveries' : 'rides' }
                    );
                }
            } catch (fcmErr) {
                console.error('FCM broadcastBookingUpdate push error:', fcmErr.message);
            }
        });
    } catch (err) {
        console.error("Failed to broadcast websocket event:", err);
    }
};

// Helper to initiate Paystack Transfer to Asset Owner (Partner)
const initiatePaystackPayout = async (booking) => {
    try {
        const axios = require('axios');
        const paystackSecret = (process.env.PAYSTACK_SECRET_KEY || '').trim();
        if (!paystackSecret) {
            throw new Error("Paystack Secret Key is not configured on the server. Please add PAYSTACK_SECRET_KEY to your environment variables.");
        }

        // Fetch partner details
        const partner = await User.findById(booking.partnerId);
        if (!partner) {
            throw new Error(`Partner not found with ID: ${booking.partnerId}`);
        }

        // Check if bank details are complete
        if (!partner.accountNumber || !partner.bankCode) {
            throw new Error(`Partner has incomplete bank details (Account: ${partner.accountNumber}, Bank Code: ${partner.bankCode})`);
        }

        // 1. Create Transfer Recipient
        const recipientResponse = await axios.post(
            'https://api.paystack.co/transferrecipient',
            {
                type: 'nuban',
                name: partner.accountName || partner.name,
                account_number: partner.accountNumber,
                bank_code: partner.bankCode,
                currency: 'NGN'
            },
            {
                headers: {
                    Authorization: `Bearer ${paystackSecret}`,
                    'Content-Type': 'application/json'
                }
            }
        );

        if (!recipientResponse.data || !recipientResponse.data.status) {
            throw new Error(recipientResponse.data?.message || "Failed to create transfer recipient");
        }

        const recipientCode = recipientResponse.data.data.recipient_code;
        if (!recipientCode) {
            throw new Error("Recipient code not found in response");
        }

        // Convert payout to kobo. Net payout is in booking.netPayout (NGN)
        const payoutKobo = Math.round((booking.netPayout || 0) * 100);
        if (payoutKobo <= 0) {
            throw new Error(`Invalid payout amount: ${booking.netPayout}`);
        }

        // 2. Initiate Transfer
        const transferResponse = await axios.post(
            'https://api.paystack.co/transfer',
            {
                source: 'balance',
                amount: payoutKobo,
                recipient: recipientCode,
                reason: `Airgo Trip Payout: Booking ${booking._id}`
            },
            {
                headers: {
                    Authorization: `Bearer ${paystackSecret}`,
                    'Content-Type': 'application/json'
                }
            }
        );

        if (!transferResponse.data || !transferResponse.data.status) {
            throw new Error(transferResponse.data?.message || "Failed to initiate transfer");
        }

        console.log(`💸 Paystack Transfer initiated successfully for booking ${booking._id} to partner ${partner._id}. Reference: ${transferResponse.data.data.reference}`);
        return transferResponse.data.data;
    } catch (error) {
        const errorMsg = error.response?.data?.message || error.message || "Unknown Paystack transfer error";
        console.error(`Paystack payout failed for booking ${booking._id}:`, errorMsg);
        throw new Error(errorMsg);
    }
};


const releaseInventory = async (booking) => {
    try {
        if (booking.itemType === 'hotel') {
            const Room = require('../../../models/room');
            const selectedTier = await Room.findById(booking.itemId);
            if (selectedTier) {
                const startStr = booking.checkIn.split('T')[0];
                const endStr = booking.checkOut.split('T')[0];
                let d = new Date(startStr + 'T00:00:00.000Z');
                const endD = new Date(endStr + 'T00:00:00.000Z');
                while (d < endD) {
                    const day = d.toISOString().split('T')[0];
                    const dayIndex = selectedTier.bookedDates.findIndex(b => b.date === day);
                    if (dayIndex > -1) {
                        selectedTier.bookedDates[dayIndex].count = Math.max(0, selectedTier.bookedDates[dayIndex].count - (booking.rooms || 1));
                    }
                    d.setUTCDate(d.getUTCDate() + 1);
                }
                await selectedTier.save();
            }
        } else if (booking.itemType === 'car') {
            const mongoose = require('mongoose');
            if (mongoose.Types.ObjectId.isValid(booking.itemId)) {
                const selectedCar = await Car.findById(booking.itemId);
                if (selectedCar && selectedCar.bookedDates) {
                    const startStr = booking.checkIn.split('T')[0];
                    const endStr = booking.checkOut.split('T')[0];
                    let d = new Date(startStr + 'T00:00:00.000Z');
                    const endD = new Date(endStr + 'T00:00:00.000Z');
                    do {
                        const day = d.toISOString().split('T')[0];
                        const dayIndex = selectedCar.bookedDates.findIndex(b => b.date === day);
                        if (dayIndex > -1) {
                            selectedCar.bookedDates[dayIndex].count = Math.max(0, selectedCar.bookedDates[dayIndex].count - 1);
                        }
                        d.setUTCDate(d.getUTCDate() + 1);
                    } while (d < endD);
                    await selectedCar.save();
                }
            }
        }
    } catch (err) {
        console.error(`Error releasing inventory for booking ${booking._id}:`, err);
    }
};

const autoCancelPendingBookings = async () => {
    try {
        const twentyMinutesAgo = new Date(Date.now() - 20 * 60 * 1000);
        const expiredBookings = await Booking.find({
            status: 'Pending Escrow',
            createdAt: { $lt: twentyMinutesAgo },
            $or: [{ rideRequestId: { $exists: false } }, { rideRequestId: null }]
        });

        if (expiredBookings.length > 0) {
            console.log(`⏰ Found ${expiredBookings.length} expired Pending Escrow bookings to auto-cancel.`);
            for (let booking of expiredBookings) {
                try {
                    await releaseInventory(booking);
                    booking.status = 'Cancelled';
                    booking.cancelledBy = 'system';
                    booking.cancelledAt = new Date();
                    await booking.save();
                    
                    // Broadcast WebSocket updates to client and driver rooms
                    const io = ioInstance;
                    if (io) {
                        if (booking.driverId) {
                            io.to(booking.driverId).emit('booking_cancelled', { bookingId: booking._id.toString() });
                            console.log(`📡 WebSocket: Sent booking_cancelled to driver_${booking.driverId} for booking ${booking._id}`);
                        }
                        io.to('drivers_room').emit('booking_claimed', { bookingId: booking._id.toString() });
                    }
                    broadcastBookingUpdate(null, booking);

                    // FCM background push on auto-cancellation (Pending Escrow expired)
                    setImmediate(async () => {
                        try {
                            await sendPushNotification(
                                booking.userId,
                                '⏰ Booking Expired',
                                `Your booking for ${booking.itemName} was auto-cancelled due to unpaid escrow. Please re-book to continue.`,
                                { bookingId: booking._id.toString(), type: 'booking_expired', click_action: '/dashboard' }
                            );
                        } catch (e) { console.error('FCM auto-cancel push error:', e.message); }
                    });

                    console.log(`❌ Auto-cancelled expired booking ${booking._id}`);
                } catch (err) {
                    console.error(`Error auto-cancelling expired booking ${booking._id}:`, err);
                }
            }
        }
    } catch (error) {
        console.error("Error running auto-cancellation job:", error);
    }
};

const autoCompleteActiveTrips = async () => {
    try {
        const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const expiredTrips = await Booking.find({
            status: 'Trip Started',
            tripStartedAt: { $lt: twentyFourHoursAgo },
            itemType: 'car'
        });

        if (expiredTrips.length > 0) {
            console.log(`⏰ Found ${expiredTrips.length} active trips older than 24 hours to auto-complete.`);
            for (let booking of expiredTrips) {
                try {
                    console.log(`🔄 Auto-completing expired trip ${booking._id}`);
                    // Paid car hire waits for an admin to approve the payout (with their PIN); nothing is sent automatically.
                    booking.status = booking.paymentReference ? 'Completed & Awaiting Disbursement' : 'Completed';
                    await booking.save();
                    broadcastBookingUpdate(null, booking);
                    console.log(`✅ Auto-completed trip ${booking._id}`);
                } catch (err) {
                    console.error(`Error completing expired trip ${booking._id}:`, err);
                }
            }
        }
    } catch (error) {
        console.error("Error running auto-completion job:", error);
    }
};

const autoCancelUnpaidBids = async () => {
    try {
        const twentyMinutesAgo = new Date(Date.now() - 20 * 60 * 1000);
        // Find bookings where status is 'Accepted' or 'Pending Escrow' AND updatedAt is older than 20 minutes
        const expiredBookings = await Booking.find({
            status: { $in: ['Accepted', 'Pending Escrow'] },
            updatedAt: { $lt: twentyMinutesAgo },
            itemType: 'car',
            $or: [{ rideRequestId: { $exists: false } }, { rideRequestId: null }]
        });

        if (expiredBookings.length > 0) {
            console.log(`⏰ Found ${expiredBookings.length} unpaid accepted/pending escrow bookings to auto-cancel.`);
            for (let booking of expiredBookings) {
                try {
                    await releaseInventory(booking);
                    booking.status = 'Cancelled';
                    booking.cancelledBy = 'system';
                    booking.cancelledAt = new Date();
                    await booking.save();
                    
                    // Broadcast WebSocket updates
                    const io = ioInstance;
                    if (io) {
                        if (booking.driverId) {
                            io.to(`driver_${booking.driverId}`).emit('booking_cancelled', { bookingId: booking._id.toString() });
                            console.log(`📡 WebSocket: Sent booking_cancelled to driver_${booking.driverId} for booking ${booking._id}`);
                        }
                        io.to('drivers_room').emit('booking_claimed', { bookingId: booking._id.toString() });
                    }
                    broadcastBookingUpdate(null, booking);

                    // FCM background push on auto-cancellation (unpaid bid)
                    setImmediate(async () => {
                        try {
                            await sendPushNotification(
                                booking.userId,
                                '⏰ Booking Auto-Cancelled',
                                `Your booking for ${booking.itemName} was cancelled because escrow payment was not completed in time.`,
                                { bookingId: booking._id.toString(), type: 'booking_expired', click_action: '/dashboard' }
                            );
                        } catch (e) { console.error('FCM auto-cancel bid push error:', e.message); }
                    });

                    console.log(`❌ Auto-cancelled unpaid booking ${booking._id}`);
                } catch (err) {
                    console.error(`Error auto-cancelling unpaid booking ${booking._id}:`, err);
                }
            }
        }
    } catch (error) {
        console.error("Error running autoCancelUnpaidBids job:", error);
    }
};

const autoCompleteHotelBookings = async () => {
    try {
        const now = new Date();
        // checkOut is stored as 'YYYY-MM-DDT12:00' format string
        const expiredBookings = await Booking.find({
            status: { $in: ['Paid', 'Paid - Escrow Secured', 'Approved for Disbursement'] },
            itemType: { $ne: 'car' },
            checkOut: { $lt: now.toISOString() } // automatically triggers after 12:00 PM on the check-out date
        });

        if (expiredBookings.length > 0) {
            console.log(`⏱️ Found ${expiredBookings.length} expired hotel bookings to auto-complete.`);
            for (let booking of expiredBookings) {
                try {
                    console.log(`🏨 Auto-completing expired hotel booking ${booking._id}`);
                    // The stay is over; the host's payout now waits for an admin to approve it (with their PIN).
                    booking.status = 'Completed & Awaiting Disbursement';
                    await booking.save();
                    broadcastBookingUpdate(null, booking);
                    console.log(`✅ Auto-completed hotel booking ${booking._id}`);
                } catch (err) {
                    console.error(`Error completing expired hotel booking ${booking._id}:`, err);
                }
            }
        }
    } catch (error) {
        console.error("Error running autoCompleteHotelBookings job:", error);
    }
};

// Run the auto-cancellation check every 1 minute
setInterval(autoCancelPendingBookings, 60 * 1000);
// Run the auto-completion check every 1 minute
setInterval(autoCompleteActiveTrips, 60 * 1000);
// Run the unpaid bids cancellation check every 1 minute
setInterval(autoCancelUnpaidBids, 60 * 1000);
// Run the hotel auto-completion check every 1 minute
setInterval(autoCompleteHotelBookings, 60 * 1000);

// Helper to notify drivers of a new car booking request
const notifyDriversOfRequest = async (booking) => {
    try {
        if (booking.itemType !== 'car') return;
        // Car hire requests belong exclusively to the car owner, not general drivers.
        if (!booking.rideRequestId) return;

        const query = {
            $or: [
                { role: 'driver' },
                { role: 'partner', partnerType: { $in: ['car', 'shuttle', 'airport-shuttle'] } }
            ],
            isActive: true
        };

        if (booking.city) {
            query.$and = [
                {
                    $or: [
                        { city: { $regex: new RegExp('^' + booking.city + '$', 'i') } },
                        { city: { $in: [null, ''] } }
                    ]
                }
            ];
        }

        // Find matching drivers and car partners in the system
        const drivers = await User.find(query);
        console.log(`📣 Dispatched request for car booking ${booking._id} in city '${booking.city || 'general'}' to ${drivers.length} drivers.`);

        // Log the driver notification event in AuditLog
        const logEntry = new AuditLog({
            actorEmail: 'system@airgo.ng',
            actorName: 'Airgo Auto Dispatcher',
            actorRole: 'admin',
            action: 'DISPATCH_DRIVERS_NOTIFIED',
            bookingId: booking._id.toString(),
            details: {
                carName: booking.itemName,
                pickupAddress: booking.deliveryAddress,
                rentalType: booking.rentalType,
                fuelPlan: booking.fuelPlan,
                travelScope: booking.travelScope,
                driversCount: drivers.length
            }
        });
        await logEntry.save();

        // Email dispatch simulation to each driver
        for (let driver of drivers) {
            try {
                const mailOptions = {
                    from: '"Airgo Dispatch" <no-reply@airgo.ng>',
                    to: driver.email,
                    subject: `🚗 [Airgo Dispatch] New Car Request: ${booking.itemName}`,
                    text: `Hello ${driver.name},\n\nA new car rental has been requested:\n- Vehicle: ${booking.itemName}\n- Service Type: ${booking.rentalType}\n- Fuel Option: ${booking.fuelPlan}\n- Travel Scope: ${booking.travelScope}\n- Pickup Location: ${booking.deliveryAddress}\n- Pickup: ${formatDisplayDate(booking.checkIn, booking.itemType)}\n- Return: ${formatDisplayDate(booking.checkOut, booking.itemType)}\n\nPlease log in to accept the dispatch.\n\nBest regards,\nAirgo Team`,
                    html: `<h3>Hello ${driver.name},</h3><p>A new car rental has been requested:</p><ul><li>Vehicle: <strong>${booking.itemName}</strong></li><li>Service Type: <strong>${booking.rentalType}</strong></li><li>Fuel Option: <strong>${booking.fuelPlan}</strong></li><li>Travel Scope: <strong>${booking.travelScope}</strong></li><li>Pickup Location: <strong>${booking.deliveryAddress}</strong></li><li>Pickup Date: <strong>${formatDisplayDate(booking.checkIn, booking.itemType)}</strong></li><li>Return Date: <strong>${formatDisplayDate(booking.checkOut, booking.itemType)}</strong></li></ul><p>Please log in to your portal to accept the dispatch.</p><p>Best regards,<br>Airgo Team</p>`
                };

                if (process.env.RESEND_API_KEY) {
                    const axios = require('axios');
                    await axios.post('https://api.resend.com/emails', {
                        from: process.env.RESEND_FROM_EMAIL || mailOptions.from,
                        to: mailOptions.to,
                        subject: mailOptions.subject,
                        html: mailOptions.html,
                        text: mailOptions.text
                    }, {
                        headers: {
                            'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
                            'Content-Type': 'application/json'
                        }
                    });
                } else {
                    await transporter.sendMail(mailOptions);
                }
                console.log(`✉️ Dispatch email sent to driver: ${driver.email}`);
            } catch (emailError) {
                console.error(`❌ Failed to email driver ${driver.email}:`, emailError.message);
            }
        }
    } catch (err) {
        console.error("Error notifying drivers of car request:", err);
    }
};

// 🟢 MOCK EMAIL TRANSPORT
const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    auth: {
        user: process.env.EMAIL_USER || 'vicup18@gmail.com',
        pass: process.env.EMAIL_PASS || 'your-app-password-here'
    }
});

// 🟢 CREDIT AFFILIATE ON SUCCESSFUL ESCROW PAYMENT
const creditAffiliate = async (booking) => {
    if (booking.referredBy && !booking.affiliateCredited && ['Paid', 'Paid - Escrow Secured', 'Paid Out', 'Approved for Disbursement'].includes(booking.status)) {
        try {
            const Affiliate = require('../../../models/affiliate');
            const affiliate = await Affiliate.findOne({ email: booking.referredBy.toLowerCase() });
            if (affiliate) {
                const price = typeof booking.totalPrice === 'string'
                    ? parseInt(booking.totalPrice.replace(/[^0-9]/g, ''))
                    : Number(booking.totalPrice) || 0;
                // 5% commission rate for both hotels and cars
                const rate = 0.05;
                const commission = Math.round(price * rate);
                
                affiliate.commissionEarned = (affiliate.commissionEarned || 0) + commission;
                await affiliate.save();
                
                booking.affiliateCredited = true;
                await booking.save();
                console.log(`🎉 Credited affiliate ${affiliate.email} with ₦${commission.toLocaleString()} for booking ${booking._id}`);
            }
        } catch (err) {
            console.error("Error crediting affiliate:", err);
        }
    }
};

// 🟢 SEND INVOICE TO CLIENT ON CONFIRMED PAYMENT
const sendInvoiceToClient = async (booking) => {
    try {
        const doc = new PDFDocument({ margin: 50 });
        let buffers = [];
        doc.on('data', buffers.push.bind(buffers));

        generatePremiumPDF(booking, doc);
        doc.end();

        doc.on('end', async () => {
            try {
                const pdfData = Buffer.concat(buffers);
                const targetEmail = booking.clientEmail || process.env.EMAIL_USER || 'vicup18@gmail.com';

                if (targetEmail && targetEmail.toLowerCase().trim() === 'client@airgo.ng') {
                    console.log(`ℹ️ Skipping client invoice email dispatch to placeholder: ${targetEmail}`);
                    return;
                }

                const mailOptions = {
                    from: '"Airgo Concierge" <no-reply@airgo.ng>',
                    to: targetEmail,
                    subject: `Airgo Booking Confirmed: ${booking.itemName}`,
                    text: `Hello ${booking.clientName || 'Guest'},\n\nYour reservation payment has been confirmed and secured in escrow. Find your official itinerary and invoice attached.\n\nBooking Reference: ${bookingReference(booking)}\n\nThank you for choosing Airgo.`,
                    attachments: [{ filename: `Airgo_Invoice_${booking._id.toString().substring(0, 8)}.pdf`, content: pdfData }]
                };

                if (process.env.RESEND_API_KEY) {
                    try {
                        const axios = require('axios');
                        await axios.post('https://api.resend.com/emails', {
                            from: process.env.RESEND_FROM_EMAIL || mailOptions.from || '"Airgo Concierge" <no-reply@airgo.ng>',
                            to: mailOptions.to,
                            subject: mailOptions.subject,
                            text: mailOptions.text,
                            attachments: [{
                                filename: `Airgo_Invoice_${booking._id.toString().substring(0, 8)}.pdf`,
                                content: pdfData.toString('base64')
                            }]
                        }, {
                            headers: {
                                'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
                                'Content-Type': 'application/json'
                            }
                        });
                        return;
                    } catch (apiError) {
                        console.log("❌ Resend Booking Email Error:", apiError.response?.data || apiError.message);
                    }
                }

                await transporter.sendMail(mailOptions);
                console.log(`✉️ Client invoice email sent to ${targetEmail} for booking ${booking._id}`);
            } catch (innerErr) {
                console.error("❌ Failed inside doc.on('end') email sender:", innerErr);
            }
        });
    } catch (emailError) {
        console.log("PDF/Email dispatch failed.", emailError.message);
    }
};

// 🟢 NOTIFY PARTNER OF PAID RESERVATION BY EMAIL
const notifyPartnerOfBooking = async (booking) => {
    try {
        const partner = await User.findById(booking.partnerId);
        if (partner && partner.email) {
            const mailOptions = {
                from: '"Airgo Concierge" <no-reply@airgo.ng>',
                to: partner.email,
                subject: `Airgo booking ${bookingReference(booking)}: ${booking.itemName}`,
                text: `Hello ${partner.name || 'Partner'},\n\nWe are pleased to inform you that a reservation has been made and fully paid for your property through Airgo.\n\nAirgo booking reference: ${bookingReference(booking)}\nThe guest will show this reference when they arrive. You can also find it under Bookings in the Airgo Stay app.\n\nDetails:\n- Item: ${booking.itemName}\n- Client Name: ${booking.clientName}\n- Check-in: ${formatDisplayDate(booking.checkIn, booking.itemType)}\n- Check-out: ${formatDisplayDate(booking.checkOut, booking.itemType)}\n- Guests: ${booking.guests}\n- Status: Paid (Escrow Secured)\n\nPlease ensure everything is prepared for the client's arrival.\n\nBest regards,\nAirgo Team`
            };

            if (process.env.RESEND_API_KEY) {
                try {
                    const axios = require('axios');
                    await axios.post('https://api.resend.com/emails', {
                        from: process.env.RESEND_FROM_EMAIL || mailOptions.from || '"Airgo Concierge" <no-reply@airgo.ng>',
                        to: mailOptions.to,
                        subject: mailOptions.subject,
                        text: mailOptions.text
                    }, {
                        headers: {
                            'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
                            'Content-Type': 'application/json'
                        }
                    });
                } catch (apiError) {
                    console.log("❌ Resend Partner Email Error:", apiError.response?.data || apiError.message);
                }
            } else {
                await transporter.sendMail(mailOptions);
                console.log(`✉️ Partner notification email sent to ${partner.email} for booking ${booking._id}`);
            }
        } else {
            console.log(`No partner found or no email for partnerId ${booking.partnerId}`);
        }

        // Also notify assigned driver if driverId is present
        if (booking.driverId) {
            const driver = await User.findById(booking.driverId);
            if (driver && driver.email) {
                const driverMailOptions = {
                    from: '"Airgo Concierge" <no-reply@airgo.ng>',
                    to: driver.email,
                    subject: `Assigned Taxi Ride: ${booking.itemName}`,
                    text: `Hello ${driver.name || 'Driver'},\n\nYou have been assigned a new taxi ride.\n\nDetails:\n- Ride: ${booking.itemName}\n- Client Name: ${booking.clientName}\n- Client Phone: ${booking.clientPhone || 'N/A'}\n- Pickup: ${booking.checkIn}\n- Price/Fare: ₦${booking.totalPrice}\n\nPlease log in to the Airgo Driver App to manage this trip.\n\nBest regards,\nAirgo Team`
                };

                if (process.env.RESEND_API_KEY) {
                    try {
                        const axios = require('axios');
                        await axios.post('https://api.resend.com/emails', {
                            from: process.env.RESEND_FROM_EMAIL || driverMailOptions.from,
                            to: driverMailOptions.to,
                            subject: driverMailOptions.subject,
                            text: driverMailOptions.text
                        }, {
                            headers: {
                                'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
                                'Content-Type': 'application/json'
                            }
                        });
                    } catch (apiError) {
                        console.log("❌ Resend Driver Email Error:", apiError.response?.data || apiError.message);
                    }
                } else {
                    await transporter.sendMail(driverMailOptions);
                    console.log(`✉️ Driver notification email sent to ${driver.email} for booking ${booking._id}`);
                }
            }
        }
    } catch (err) {
        console.error("Failed to notify partner/driver by email:", err);
    }
};

// Helper to securely verify transaction with Paystack API
const verifyPaystackPayment = async (reference, expectedAmountString, expectedBookingId) => {
    try {
        const axios = require('axios');
        const paystackSecret = (process.env.PAYSTACK_SECRET_KEY || '').trim();
        if (!paystackSecret) {
            throw new Error("Paystack Secret Key is not configured on the server. Please add PAYSTACK_SECRET_KEY to your environment variables.");
        }

        const response = await axios.get(`https://api.paystack.co/transaction/verify/${reference.trim()}`, {
            headers: {
                Authorization: `Bearer ${paystackSecret}`
            }
        });

        if (!response.data || !response.data.status) {
            throw new Error(response.data?.message || "Verification failed");
        }

        const data = response.data.data;
        if (data.status !== 'success') {
            throw new Error(`Transaction status is ${data.status}`);
        }

        // Validate amount (Paystack works in kobo, so convert booking total price to kobo)
        const expectedAmountKobo = Math.round(parseFloat(String(expectedAmountString).replace(/[^0-9.-]+/g,"")) * 100);
        if (data.amount !== expectedAmountKobo) {
            throw new Error(`Transaction amount mismatch. Expected ${expectedAmountKobo} kobo, got ${data.amount} kobo.`);
        }

        // Verify reference is not already used on another booking
        const duplicate = await Booking.findOne({ paymentReference: reference, _id: { $ne: expectedBookingId } });
        if (duplicate) {
            throw new Error("This payment reference has already been used for another booking.");
        }

        return true;
    } catch (error) {
        console.error("Paystack transaction verification failed:", error.response?.data || error.message);
        throw new Error(error.response?.data?.message || error.message || "Payment verification failed.");
    }
};

// 🟢 CONFIRM PAYMENT AND TRIGGER WORKFLOWS
// Statuses that mean the customer has already paid for this booking.
const ALREADY_PAID_STATUSES = ['Paid', 'Paid - Escrow Secured', 'Approved for Disbursement', 'Paid Out',
    'Completed & Awaiting Disbursement', 'Completed & Disbursed'];

/**
 * Refunds, in full, a successful Paystack charge that should not have happened: a second payment
 * for a booking that was already paid, or a payment that landed after the booking was cancelled.
 * Each reference is only ever refunded once, even if Paystack sends the webhook again.
 */
const refundUnexpectedPayment = async (booking, reference, why) => {
    const claimed = await Booking.updateOne(
        { _id: booking._id, 'duplicatePayments.reference': { $ne: reference } },
        { $push: { duplicatePayments: { reference, detectedAt: new Date(), refundStatus: 'initiating' } } });
    if (!claimed.modifiedCount) return;
    console.warn(`Booking ${booking._id}: refunding payment ${reference} (${why}).`);
    const record = (fields) => Booking.updateOne({ _id: booking._id, 'duplicatePayments.reference': reference },
        { $set: Object.fromEntries(Object.entries(fields).map(([key, value]) => [`duplicatePayments.$.${key}`, value])) });
    const secret = (process.env.PAYSTACK_SECRET_KEY || '').trim();
    if (!secret) {
        await record({ refundStatus: 'needs_review', error: 'Paystack is not configured.' });
        return;
    }
    try {
        const axios = require('axios');
        const response = await axios.post('https://api.paystack.co/refund', {
            transaction: reference, merchant_note: `Airgo booking ${booking._id}: ${why}`
        }, { headers: { Authorization: `Bearer ${secret}` }, timeout: 10000 });
        if (!response.data?.status || !response.data?.data?.id) throw new Error(response.data?.message || 'Refund was not accepted.');
        await record({ refundId: String(response.data.data.id), refundStatus: response.data.data.status || 'pending' });
    } catch (error) {
        // A timed-out request may still have reached Paystack, so a person must check before retrying.
        console.error(`Refund of payment ${reference} for booking ${booking._id} needs review:`, error.message);
        await record({ refundStatus: 'needs_review', error: error.response?.data?.message || error.message });
    }
};

const confirmBookingPayment = async (bookingId, reference) => {
    const booking = await Booking.findById(bookingId);
    if (!booking) return null;
    if (reference) {
        // The same payment reported again (webhook retry, status poll): nothing to do.
        if (booking.paidReference === reference) return booking;
        const paidWith = booking.paidReference ||
            (ALREADY_PAID_STATUSES.includes(booking.status) ? booking.paymentReference : null);
        if (paidWith && paidWith !== reference) {
            await refundUnexpectedPayment(booking, reference, 'duplicate payment');
            return booking;
        }
        if (booking.status === 'Cancelled' && !paidWith && !booking.refundId) {
            await refundUnexpectedPayment(booking, reference, 'paid after the booking was cancelled');
            return null;
        }
    }
    const postTripPayment = booking.itemType === 'car' && ['Completed', 'Trip Ended'].includes(booking.status);
    if (!postTripPayment && !['Pending Escrow', 'Accepted', 'Paid', 'Paid - Escrow Secured'].includes(booking.status)) return null;

    const oldStatus = booking.status;
    booking.status = postTripPayment ? 'Completed & Awaiting Disbursement' : 'Paid - Escrow Secured';
    if (reference) {
        booking.paymentReference = reference;
        booking.paidReference = reference;
    }

    if (postTripPayment) {
        await TripPayment.findOneAndUpdate(
            { idempotencyKey: `payment_${booking._id}` },
            {
                $setOnInsert: {
                    tripId: booking._id,
                    clientId: booking.userId,
                    driverId: booking.driverId || booking.partnerId,
                    amountCollected: Number(String(booking.totalPrice).replace(/[^0-9.-]/g, '')) || 0,
                    platformCommission: booking.commissionAmount || 0,
                    driverPayoutAmount: booking.netPayout || 0,
                    paymentStatus: 'held',
                    payoutStatus: 'pending',
                    paystackTransactionReference: reference,
                    tripEndedAt: booking.updatedAt || new Date(),
                    idempotencyKey: `payment_${booking._id}`
                }
            },
            { upsert: true, new: true }
        );
    }

    await booking.save();

    // Trigger confirmation workflows if transitioning to Paid status
    if (oldStatus !== 'Paid' && oldStatus !== 'Paid - Escrow Secured') {
        await creditAffiliate(booking);
        await sendInvoiceToClient(booking);
        await notifyPartnerOfBooking(booking);

        if (ioInstance) {
            // Notify booking specific room
            ioInstance.to(`booking_${booking._id}`).emit('booking_updated', booking);
            ioInstance.to(`booking_${booking._id}`).emit('payment_received', booking);

            // Notify client room
            if (booking.userId) {
                ioInstance.to(booking.userId.toString()).emit('booking_updated', booking);
                ioInstance.to(booking.userId.toString()).emit('payment_received', booking);
                console.log(`📡 WebSocket: payment_received & booking_updated emitted to client ${booking.userId} for booking ${booking._id}`);
            }

            // Notify specific driver
            if (booking.driverId) {
                ioInstance.to(booking.driverId.toString()).emit('booking_updated', booking);
                ioInstance.to(booking.driverId.toString()).emit('payment_received', booking);
                console.log(`📡 WebSocket: payment_received & booking_updated emitted to driver ${booking.driverId} for booking ${booking._id}`);
            }

            // Notify specific partner (hotel/fleet owner)
            if (booking.partnerId) {
                ioInstance.to(`partner_${booking.partnerId}`).emit('booking_updated', booking);
                ioInstance.to(`partner_${booking.partnerId}`).emit('payment_received', booking);
                console.log(`📡 WebSocket: payment_received & booking_updated emitted to partner_${booking.partnerId} for booking ${booking._id}`);
            }

        }

        // FCM background push — confirms payment to both parties even if app is sleeping
        setImmediate(async () => {
            try {
                const priceNum = parseFloat((booking.totalPrice || '').replace(/[^0-9.-]+/g, '')) || 0;
                // Notify client — payment confirmed
                await sendPushNotification(
                    booking.userId,
                    '💳 Payment Confirmed!',
                    postTripPayment
                        ? `₦${priceNum.toLocaleString()} payment received for your completed ride.`
                        : booking.itemType === 'hotel'
                            ? `₦${priceNum.toLocaleString()} secured in Airgo Escrow for ${booking.itemName}. Your booking reference is ${bookingReference(booking)}; show it when you check in.`
                            : `₦${priceNum.toLocaleString()} secured in Airgo Escrow for ${booking.itemName}. Your driver will contact you shortly.`,
                    { bookingId: booking._id.toString(), itemType: booking.itemType,
                        type: 'payment_confirmed', channelId: booking.itemType === 'hotel' ? 'bookings' : 'rides' }
                );
                // Notify hotel partner, car owner if car hire, or driver if rides
                if (booking.itemType === 'hotel' && booking.partnerId) {
                    await sendPushNotification(
                        booking.partnerId,
                        '💰 Hotel Booking Payment Secured!',
                        `Airgo booking ${bookingReference(booking)}: ${booking.clientName || 'Guest'} paid for ${booking.itemName}. Arriving ${formatDisplayDate(booking.checkIn, 'hotel')}.`,
                        { bookingId: booking._id.toString(), itemType: 'hotel', type: 'payment_secured', targetApp: 'property', channelId: 'bookings', url: '/bookings', click_action: '/dashboard' }
                    );
                } else if (booking.itemType === 'car' && !booking.rideRequestId && booking.partnerId) {
                    await sendPushNotification(
                        booking.partnerId,
                        '💰 Funds Secured in Escrow!',
                        `Client payment for ${booking.itemName} is locked in escrow.`,
                        { bookingId: booking._id.toString(), type: 'payment_secured', click_action: '/car-hire' }
                    );
                } else if (booking.driverId) {
                    await sendPushNotification(
                        booking.driverId,
                        '💰 Funds Secured in Escrow!',
                        `Client payment for ${booking.itemName} is locked in escrow. Proceed to pickup!`,
                        { bookingId: booking._id.toString(), type: 'payment_secured', click_action: '/driver' }
                    );
                }
            } catch (fcmErr) {
                console.error('FCM confirmBookingPayment push error:', fcmErr.message);
            }
        });
    }
    return booking;
};

// 🟢 PREMIUM PDF GENERATION HELPER
function generatePremiumPDF(booking, doc) {
    const { _id, clientName, itemName, itemType, checkIn, checkOut, totalPrice } = booking;
    const numericPrice = typeof totalPrice === 'string'
        ? parseInt(totalPrice.replace(/[^0-9]/g, ''))
        : totalPrice;

    // Draw header accent band (Navy)
    doc.rect(0, 0, doc.page.width, 100).fill('#000080');

    // Title
    doc.fillColor('#FFFFFF').fontSize(24).font('Helvetica-Bold').text('Airgo.ng', 50, 30);
    doc.fontSize(11).font('Helvetica-Bold').text('VIP ESCROW CONCIERGE & SECURED INVENTORIES', 50, 58);
    
    // Official Invoice Details (Right-aligned in header)
    doc.fillColor('#FFB81C').fontSize(16).font('Helvetica-Bold').text('VAT INVOICE', doc.page.width - 200, 32, { align: 'right', width: 150 });
    doc.fillColor('#E2E8F0').fontSize(10).font('Helvetica').text(`Booking Ref: ${bookingReference(booking)}`, doc.page.width - 200, 52, { align: 'right', width: 150 });
    doc.text(`Issued: ${new Date(booking.createdAt || Date.now()).toLocaleDateString()}`, doc.page.width - 200, 66, { align: 'right', width: 150 });

    let y = 130;

    // Customer & Vendor Section
    doc.fillColor('#718096').fontSize(10).font('Helvetica-Bold').text('ISSUED TO:', 50, y);
    doc.text('ESTABLISHED INVENTORIES FOR:', 300, y);

    let yLeft = y + 18;
    let yRight = y + 18;

    // Left Column (Issued To)
    doc.fillColor('#1A202C').fontSize(13).font('Helvetica-Bold').text(clientName || 'Valued Airgo Guest', 50, yLeft, { width: 230 });
    yLeft += doc.heightOfString(clientName || 'Valued Airgo Guest', { width: 230 }) + 6;

    doc.fillColor('#4A5568').fontSize(11).font('Helvetica');
    
    doc.text(`Email: ${booking.clientEmail || 'N/A'}`, 50, yLeft, { width: 230 });
    yLeft += doc.heightOfString(`Email: ${booking.clientEmail || 'N/A'}`, { width: 230 }) + 4;
    
    doc.text(`Phone: ${booking.clientPhone || 'N/A'}`, 50, yLeft, { width: 230 });
    yLeft += doc.heightOfString(`Phone: ${booking.clientPhone || 'N/A'}`, { width: 230 }) + 4;
    
    doc.text(`Booking Reference: ${bookingReference(booking)}`, 50, yLeft, { width: 230 });
    yLeft += doc.heightOfString(`Booking Reference: ${bookingReference(booking)}`, { width: 230 }) + 4;

    // Right Column (Established Inventories For)
    doc.fillColor('#1A202C').fontSize(13).font('Helvetica-Bold').text(itemName, 300, yRight, { width: 240 });
    yRight += doc.heightOfString(itemName || '', { width: 240 }) + 6;

    doc.fillColor('#4A5568').fontSize(11).font('Helvetica');
    
    doc.text(`Category: ${itemType.toUpperCase()}`, 300, yRight, { width: 240 });
    yRight += doc.heightOfString(`Category: ${itemType.toUpperCase()}`, { width: 240 }) + 4;
    
    doc.text(`Location/Address: ${booking.deliveryAddress || 'Nigeria'}`, 300, yRight, { width: 240 });
    yRight += doc.heightOfString(`Location/Address: ${booking.deliveryAddress || 'Nigeria'}`, { width: 240 }) + 4;
    
    if (itemType === 'car' && booking.vehicleNumber) {
        doc.text(`Vehicle Plate No: ${booking.vehicleNumber}`, 300, yRight, { width: 240 });
        yRight += doc.heightOfString(`Vehicle Plate No: ${booking.vehicleNumber}`, { width: 240 }) + 4;
    }

    // Set y to the maximum of both columns + spacing
    y = Math.max(yLeft, yRight) + 20;
    
    // Draw horizontal line separator
    doc.moveTo(50, y).lineTo(doc.page.width - 50, y).strokeColor('#E2E8F0').lineWidth(1).stroke();

    y += 20;
    
    // Schedule details
    doc.fillColor('#718096').fontSize(10).font('Helvetica-Bold').text('SERVICE TIMEFRAME SCHEDULE', 50, y);
    y += 20;
    
    doc.fillColor('#1A202C').fontSize(12).font('Helvetica-Bold');
    doc.text('Check-In / Pickup Date:', 50, y);
    doc.text(formatDisplayDate(checkIn, itemType), 200, y);
    
    y += 20;
    doc.text('Check-Out / Return Date:', 50, y);
    doc.text(formatDisplayDate(checkOut, itemType), 200, y);

    y += 35;

    // Billing Summary Card (Rounded grey background)
    doc.roundedRect(50, y, doc.page.width - 100, 80, 12).fill('#F7FAFC');
    
    // Content inside card
    doc.fillColor('#4A5568').fontSize(11).font('Helvetica-Bold').text('ESCROW PAYMENT GUARANTEE SUMMARY', 65, y + 15);
    
    doc.fillColor('#000080').fontSize(22).font('Helvetica-Bold').text(`NGN ${numericPrice.toLocaleString()}`, 65, y + 38);
    doc.fillColor('#10B981').fontSize(11).font('Helvetica-Bold').text('🛡️ SECURED IN AIRGO ESCROW', doc.page.width - 290, y + 41, { align: 'right', width: 220 });

    y += 115;

    // Refund policy card (amber bordered card)
    doc.roundedRect(50, y, doc.page.width - 100, 75, 12).strokeColor('#FEE2E2').lineWidth(1.5).stroke();
    doc.fillColor('#991B1B').fontSize(11).font('Helvetica-Bold').text('Cancellation & Refund Policy:', 65, y + 15);
    
    const refundAmount = numericPrice * 0.7;
    doc.fillColor('#7F1D1D').fontSize(10).font('Helvetica').text(`This reservation is fully covered by the Airgo Escrow framework. Cancellations within the standard policy window are eligible for a 70% refund of NGN ${refundAmount.toLocaleString()} directly to the client's verified payout account.`, 65, y + 32, { width: doc.page.width - 130, align: 'left', lineGap: 2 });

    // Footer signature
    y = doc.page.height - 110;
    doc.moveTo(50, y).lineTo(doc.page.width - 50, y).strokeColor('#E2E8F0').lineWidth(0.5).stroke();
    
    y += 15;
    doc.fillColor('#718096').fontSize(9).font('Helvetica').text('Airgo.ng is a registered trademark of Airgo Operations Ltd. Payouts are protected under multi-sig partner protocols.', 50, y, { align: 'center', width: doc.page.width - 100 });
    doc.text('For assistance, contact official concierge hotlines or dispatch services: support@airgo.ng', 50, y + 14, { align: 'center', width: doc.page.width - 100 });
}

// Helper to get authenticated user from authorization header
async function getAuthUser(req) {
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return null;
        }
        const token = authHeader.split(' ')[1];
        const JWT_SECRET = getJwtSecret();
        const decoded = jwt.verify(token, JWT_SECRET);
        if (!decoded || !decoded.userId) {
            return null;
        }
        return await User.findById(decoded.userId);
    } catch (err) {
        return null;
    }
}

// 🟢 1. GET ALL BOOKINGS
router.get('/', async (req, res) => {
    try {
        await autoCancelPendingBookings(); // Auto-cancel expired bookings before querying
        const user = await getAuthUser(req);
        if (!user) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        let query = {};
        let redact = false;

        if ((['admin', 'superadmin'].includes(user.role))) {
            // Superadmin sees all bookings with full details
            query = {};
        } else if (user.role === 'partner') {
            // Partner sees only their bookings, and client details are redacted
            const secureId = user._id.toString();
            query = { partnerId: secureId };
            redact = true;
        } else if (user.role === 'driver') {
            // Driver sees bookings assigned to them (full details are not redacted so they can perform the trip)
            const secureId = user._id.toString();
            query = { driverId: secureId };
            redact = false;
        } else {
            // Clients see only their bookings (full details are okay for their own bookings)
            const secureId = user._id.toString();
            query = { userId: secureId };
        }

        let bookings = await Booking.find(query).sort({ createdAt: -1 });

        if (redact) {
            // Redact sensitive delivery address, email, and phone for partners
            bookings = bookings.map(booking => {
                const b = booking.toObject();
                b.deliveryAddress = 'Redacted for Privacy';
                b.clientEmail = 'Redacted for Privacy';
                b.clientPhone = 'Redacted for Privacy';
                return b;
            });
        }

        res.status(200).json(bookings);
    } catch (error) {
        console.error("Error fetching all bookings:", error);
        res.status(500).json({ message: "Error fetching all bookings" });
    }
});

// 🟢 1b. GET: Retrieve Available Ride Requests (for partners/drivers)
router.get('/available-requests', async (req, res) => {
    try {
        const user = await getAuthUser(req);
        if (!user) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        if (user.role !== 'driver' && user.role !== 'admin') {
            return res.status(403).json({ message: "Forbidden. Access restricted to drivers." });
        }

        // Available requests are: itemType === 'car', status === 'Pending Escrow'
        const bookings = await Booking.find({
            itemType: 'car',
            status: 'Pending Escrow'
        }).sort({ createdAt: -1 });

        res.status(200).json(bookings);
    } catch (error) {
        console.error("Error fetching available requests:", error);
        res.status(500).json({ message: "Error fetching available requests" });
    }
});

// 🟢 2. GET BOOKINGS FOR SPECIFIC CLIENT/PARTNER
// dYY NEW: GET /partner/:partnerId - Get all bookings for a partner
router.get('/partner/:partnerId', async (req, res) => {
    try {
        const user = await getAuthUser(req);
        if (!user) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        const requestedPartnerId = req.params.partnerId;
        const currentUserId = user._id.toString();

        if (user.role !== 'admin' && user.role !== 'superadmin' && currentUserId !== requestedPartnerId) {
            return res.status(403).json({ message: "Forbidden. Access to other partners' bookings is restricted." });
        }

        const bookings = await Booking.find({ partnerId: requestedPartnerId }).sort({ createdAt: -1 });
        res.status(200).json(bookings);
    } catch (error) {
        console.error("Error fetching partner bookings:", error);
        res.status(500).json({ message: "Error fetching partner bookings" });
    }
});

router.get('/user/:userId', async (req, res) => {
    try {
        await autoCancelPendingBookings(); // Auto-cancel expired bookings before querying
        const user = await getAuthUser(req);
        if (!user) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        // Authorize access: admin can view any user's bookings, clients can view only their own bookings
        const requestedUserId = req.params.userId;
        const currentUserId = user._id.toString();

        if (user.role !== 'admin' && currentUserId !== requestedUserId) {
            return res.status(403).json({ message: "Forbidden. Access to other users' bookings is restricted." });
        }

        const bookings = await Booking.find({ userId: requestedUserId }).sort({ createdAt: -1 });
        res.status(200).json(bookings);
    } catch (error) {
        res.status(500).json({ message: "Error fetching user bookings" });
    }
});

// 🟢 LIGHTWEIGHT ACTIVE LOCK CHECK — called by mobile before enabling "Request Ride"
// Returns { hasActiveLock: boolean, booking?: object } without downloading all past bookings.
router.get('/user/:userId/active-lock', async (req, res) => {
    try {
        const requestedUserId = req.params.userId;

        // Active means: car booking that is NOT yet completed or cancelled
        const ACTIVE_STATUSES = [
            'Pending Escrow',
            'Accepted',
            'Paid',
            'Paid - Escrow Secured',
            'Escrow Active',
            'Trip Started',
        ];

        const activeBooking = await Booking.findOne({
            userId:   requestedUserId,
            itemType: 'car',
            status:   { $in: ACTIVE_STATUSES },
        }).select('_id status itemName createdAt').lean();

        if (activeBooking) {
            return res.status(200).json({ hasActiveLock: true, booking: activeBooking });
        }

        return res.status(200).json({ hasActiveLock: false });
    } catch (error) {
        console.error('Error checking active lock:', error);
        res.status(500).json({ message: 'Error checking active lock' });
    }
});


router.post('/', async (req, res) => {
    try {
        await autoCancelPendingBookings(); // Clean up expired bookings to free up inventory before allocation check
        const authUser = await getAuthUser(req);
        let createdBy = 'client';
        if (authUser) {
            if (['admin', 'superadmin'].includes(authUser.role)) {
                createdBy = authUser.email;
            } else {
                createdBy = authUser.role;
            }
        }

        let {
            userId, itemId, itemName, itemType, partnerId,
            checkIn, checkOut, guests, totalPrice, status, rooms, adults, children,
            clientName, clientEmail, clientPhone, deliveryAddress,
            pickupAddress, destinationAddress, stops, durationUnit, durationValue,
            referredBy, rentalType, fuelPlan, travelScope,
            isOffer, offerStatus, offeredPrice, counterPrice,
            couponCode, city, phoneVerificationToken
        } = req.body;

        if (itemType === 'car' && !authUser) {
            return res.status(401).json({ message: 'Sign in to book a car.' });
        }
        if (authUser && !['admin', 'superadmin'].includes(authUser.role)) {
            userId = authUser._id.toString();
            clientName = authUser.name;
            clientEmail = authUser.email;
            clientPhone = authUser.phoneNumber || clientPhone;
        }

        const roomsRequested = itemType === 'hotel' ? Number(rooms || 1) : 1;
        if (!Number.isInteger(roomsRequested) || roomsRequested < 1 || roomsRequested > 10) {
            return res.status(400).json({ message: 'rooms must be an integer from 1 to 10.' });
        }
        let phoneVerified = false;
        if (phoneVerificationToken) {
            try {
                const verification = jwt.verify(phoneVerificationToken, getJwtSecret());
                const normalizedPhone = require('./phone').normalizePhone(clientPhone);
                if (verification.purpose !== 'phone-verification' || verification.phone !== normalizedPhone) {
                    return res.status(400).json({ message: 'Phone verification does not match the booking phone.' });
                }
                clientPhone = normalizedPhone;
                phoneVerified = true;
            } catch (_error) {
                return res.status(400).json({ message: 'Phone verification is invalid or expired.' });
            }
        }

        // 🟢 RESOLVE CLIENT & DETAILS FROM DATABASE
        if (clientEmail) {
            const clientUser = await User.findOne({ email: clientEmail.toLowerCase().trim() });
            if (clientUser) {
                userId = clientUser._id.toString();
                if (!clientName) clientName = clientUser.name;
                if (!clientPhone) clientPhone = clientUser.phoneNumber;
            } else {
                // Client user does not exist. Auto-register a new client!
                const bcrypt = require('bcryptjs');
                const crypto = require('crypto');
                
                // Generate a random temporary password (8 characters)
                const tempPassword = crypto.randomBytes(4).toString('hex');
                const salt = await bcrypt.genSalt(10);
                const hashedPassword = await bcrypt.hash(tempPassword, salt);
                
                const newClient = new User({
                    name: clientName || 'Guest Client',
                    email: clientEmail.toLowerCase().trim(),
                    password: hashedPassword,
                    phoneNumber: clientPhone || '',
                    role: 'client',
                    isEmailVerified: true, // Mark verified since admin/concierge booked for them
                    isApproved: true,
                    isActive: true
                });
                
                const savedClient = await newClient.save();
                userId = savedClient._id.toString();
                
                // Send welcome email with login credentials
                try {
                    const targetCleanEmail = clientEmail.toLowerCase().trim();
                    if (targetCleanEmail === 'client@airgo.ng') {
                        console.log("ℹ️ Skipping welcome credential email to placeholder: client@airgo.ng");
                    } else {
                        const mailOptions = {
                            from: '"Airgo Concierge" <no-reply@airgo.ng>',
                            to: targetCleanEmail,
                            subject: 'Welcome to Airgo - Account Created',
                            text: `Hello ${clientName || 'Guest'},\n\nAn Airgo client account has been automatically created for you by our concierge admin.\n\nYour Login Credentials:\n- Email: ${targetCleanEmail}\n- Temporary Password: ${tempPassword}\n\nPlease log in at https://airgo.ng/login and change your password.\n\nBest regards,\nAirgo Team`,
                            html: `<h3>Hello ${clientName || 'Guest'},</h3><p>An Airgo client account has been automatically created for you by our concierge admin.</p><p><strong>Your Login Credentials:</strong><br>- Email: <strong>${targetCleanEmail}</strong><br>- Temporary Password: <strong>${tempPassword}</strong></p><p>Please <a href="https://airgo.ng/login">log in here</a> and change your password in your settings.</p><p>Best regards,<br>Airgo Team</p>`
                        };
                        
                        if (process.env.RESEND_API_KEY) {
                            const axios = require('axios');
                            await axios.post('https://api.resend.com/emails', {
                                from: process.env.RESEND_FROM_EMAIL || mailOptions.from,
                                to: mailOptions.to,
                                subject: mailOptions.subject,
                                html: mailOptions.html,
                                text: mailOptions.text
                            }, {
                                headers: {
                                    'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
                                    'Content-Type': 'application/json'
                                }
                            });
                        } else {
                            await transporter.sendMail(mailOptions);
                        }
                        console.log(`✉️ Welcome credential email sent to new client: ${targetCleanEmail}`);
                    }
                } catch (emailError) {
                    console.log("❌ Failed to send welcome credential email:", emailError.message);
                }
            }
        }

        if (userId && (!clientName || !clientEmail || !clientPhone)) {
            const dbUser = await User.findById(userId);
            if (dbUser) {
                if (!clientName) clientName = dbUser.name;
                if (!clientEmail) clientEmail = dbUser.email;
                if (!clientPhone) clientPhone = dbUser.phoneNumber;
            }
        }

        // 🟢 RESOLVE HOTEL ADDRESS IF STAYS RESERVATION IS BLANK
        if (itemType === 'hotel' && !deliveryAddress && itemId) {
            const selectedRoom = await Room.findById(itemId);
            if (selectedRoom && selectedRoom.hotelAddress) {
                deliveryAddress = selectedRoom.hotelAddress;
            }
        }

        // Email & Phone format validations
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (clientEmail && !emailRegex.test(clientEmail.trim())) {
            return res.status(400).json({ message: "Invalid client email format." });
        }
        const phoneRegex = /^\+?[0-9]{10,15}$/;
        if (clientPhone && !phoneRegex.test(clientPhone.trim())) {
            return res.status(400).json({ message: "Invalid client phone number format." });
        }

        // Hotel check-in/check-out time normalization (always 12 noon of check-in to 12 noon of check-out)
        if (itemType === 'hotel') {
            if (checkIn) {
                checkIn = `${checkIn.split('T')[0]}T12:00`;
            }
            if (checkOut) {
                checkOut = `${checkOut.split('T')[0]}T12:00`;
            }
        }

        let computedPrice = 0;
        // What a hotel is paid for the room (the customer's total also carries Airgo's processing fee).
        let stayRoomCost = 0;
        let vehicleNumber = '';
        let assignedDriverId = '';
        let assignedDriverName = '';
        let assignedDriverPhone = '';
        const days = Math.ceil((new Date(checkOut).getTime() - new Date(checkIn).getTime()) / (1000 * 3600 * 24));
        const activeDays = days > 0 ? days : 1;

        // 🛡️ DYNAMIC INVENTORY ENGINE (Prevents Hotel Overbooking) & PRICE RECALCULATION
        if (itemType === 'hotel') {
            let selectedRoom = null;
            let hotelDoc = null;

            // 1. Try finding by Room ID first
            if (itemId && itemId !== 'apartment-base-room' && mongoose.Types.ObjectId.isValid(itemId)) {
                selectedRoom = await Room.findById(itemId);
            }

            // 2. If no Room found, check if itemId is a Hotel document ID
            if (!selectedRoom && itemId && mongoose.Types.ObjectId.isValid(itemId)) {
                hotelDoc = await Hotel.findById(itemId);
                if (hotelDoc) {
                    // Try finding any room associated with this hotel
                    selectedRoom = await Room.findOne({ 
                        $or: [
                            { hotelName: hotelDoc.name, partnerId: hotelDoc.partnerId },
                            { partnerId: hotelDoc.partnerId }
                        ]
                    });
                }
            }

            // 3. Fallback search by hotel name if provided
            if (!selectedRoom && !hotelDoc && itemName) {
                const cleanedName = itemName.split(' - ')[0].trim();
                hotelDoc = await Hotel.findOne({ name: { $regex: new RegExp(`^${cleanedName}$`, 'i') } });
                if (hotelDoc) {
                    selectedRoom = await Room.findOne({ 
                        $or: [
                            { hotelName: hotelDoc.name, partnerId: hotelDoc.partnerId },
                            { partnerId: hotelDoc.partnerId }
                        ]
                    });
                }
            }

            if (!selectedRoom && !hotelDoc) {
                return res.status(404).json({ message: "Room type invalid." });
            }

            if (!hotelDoc && selectedRoom) {
                const propertyMatch = [
                    { name: selectedRoom.hotelName, partnerId: selectedRoom.partnerId }
                ];
                if (mongoose.Types.ObjectId.isValid(selectedRoom.propertyId)) {
                    propertyMatch.unshift({ _id: selectedRoom.propertyId });
                }
                hotelDoc = await Hotel.findOne({ $or: propertyMatch });
            }
            if (!hotelDoc || hotelDoc.isApproved !== true || hotelDoc.isActive === false ||
                (selectedRoom && (selectedRoom.isApproved !== true || selectedRoom.isActive === false))) {
                return res.status(404).json({ message: "This stay is unavailable." });
            }

            const resolvedPartnerId = (selectedRoom && selectedRoom.partnerId) || (hotelDoc && hotelDoc.partnerId);
            if (resolvedPartnerId) {
                partnerId = resolvedPartnerId.toString();
            }

            const quote = stayPrice(selectedRoom || hotelDoc, activeDays, roomsRequested);
            computedPrice = quote.total;
            stayRoomCost = quote.roomCost;

            if (!selectedRoom && roomsRequested > 1) {
                return res.status(400).json({ message: 'Multiple rooms require a room tier ID.' });
            }

            if (selectedRoom) {
                const startStr = checkIn.split('T')[0];
                const endStr = checkOut.split('T')[0];
                let d = new Date(startStr + 'T00:00:00.000Z');
                const endD = new Date(endStr + 'T00:00:00.000Z');
                let requestedDates = [];

                while (d < endD) {
                    requestedDates.push(d.toISOString().split('T')[0]);
                    d.setUTCDate(d.getUTCDate() + 1);
                }

                // ATOMIC CHECK: Verify room allocation state day-by-day
                for (let day of requestedDates) {
                    const dayMatch = (selectedRoom.bookedDates || []).find(b => b.date === day);
                    const currentBookedCount = dayMatch ? dayMatch.count : 0;

                    if (currentBookedCount + roomsRequested > (selectedRoom.totalAllocated || 1)) {
                        return res.status(400).json({
                            message: `Overbooking alert: The ${selectedRoom.name || 'selected property'} is completely sold out on ${day}.`
                        });
                    }
                }

                // UPDATE MATRIX: Increment the daily tracking!
                if (!Array.isArray(selectedRoom.bookedDates)) {
                    selectedRoom.bookedDates = [];
                }
                for (let day of requestedDates) {
                    const dayIndex = selectedRoom.bookedDates.findIndex(b => b.date === day);
                    if (dayIndex > -1) {
                        selectedRoom.bookedDates[dayIndex].count += roomsRequested;
                    } else {
                        selectedRoom.bookedDates.push({ date: day, count: roomsRequested });
                    }
                }
                await selectedRoom.save();
            }
        } else if (itemType === 'car') {
            if (itemId !== 'airgo_direct') {
                const selectedCar = await Car.findOne({ _id: itemId, available: true, isApproved: true });
                if (!selectedCar) return res.status(404).json({ message: "Car invalid." });

                vehicleNumber = selectedCar.vehicleNumber || '';
                assignedDriverId = selectedCar.driverId || '';
                assignedDriverName = selectedCar.driverName || '';
                assignedDriverPhone = selectedCar.driverPhone || '';

                const rawPrice = typeof selectedCar.price === 'string'
                    ? parseInt(selectedCar.price.replace(/\D/g, ''))
                    : selectedCar.price || 0;
                const discount = selectedCar.discountPercentage || 0;
                const discountedRate = Math.round(rawPrice * (1 - discount / 100));
                
                // Premium car pricing system calculation
                const selectedTravelScope = travelScope || 'Intra-City';
                
                let dailyExtra = 0;
                if (selectedTravelScope === 'Inter-State') dailyExtra += 35000;
                
                const safeDurationValue = Math.max(1, Number(durationValue) || activeDays);
                const safeDurationUnit = durationUnit === 'hour' ? 'hour' : 'day';
                computedPrice = safeDurationUnit === 'hour'
                    ? Math.round(((discountedRate + dailyExtra) / 10) * safeDurationValue)
                    : (discountedRate + dailyExtra) * safeDurationValue;

                const startStr = checkIn.split('T')[0];
                const endStr = checkOut.split('T')[0];
                let d = new Date(startStr + 'T00:00:00.000Z');
                const endD = new Date(endStr + 'T00:00:00.000Z');
                let requestedDates = [];

                do {
                    requestedDates.push(d.toISOString().split('T')[0]);
                    d.setUTCDate(d.getUTCDate() + 1);
                } while (d < endD);

                // ATOMIC CHECK: Verify car allocation state day-by-day
                for (let day of requestedDates) {
                    const dayMatch = selectedCar.bookedDates ? selectedCar.bookedDates.find(b => b.date === day) : null;
                    const currentBookedCount = dayMatch ? dayMatch.count : 0;

                    if (currentBookedCount >= (selectedCar.totalAllocated || 1)) {
                        return res.status(400).json({
                            message: `Overbooking alert: The vehicle ${selectedCar.name} is completely booked on ${day}.`
                        });
                    }
                }

                // UPDATE MATRIX: Increment the daily tracking!
                if (!selectedCar.bookedDates) selectedCar.bookedDates = [];
                for (let day of requestedDates) {
                    const dayIndex = selectedCar.bookedDates.findIndex(b => b.date === day);
                    if (dayIndex > -1) {
                        selectedCar.bookedDates[dayIndex].count += 1;
                    } else {
                        selectedCar.bookedDates.push({ date: day, count: 1 });
                    }
                }
                await selectedCar.save();
            } else {
                // Direct taxi escrow, rely on client's computed price
                computedPrice = parseFloat(totalPrice.replace(/[^0-9.-]+/g,"")) || 0;
            }
        }

        let gross;
        if (isOffer) {
            gross = parseFloat(offeredPrice.replace(/[^0-9.-]+/g,"")) || 0;
        } else {
            gross = computedPrice > 0 ? computedPrice : (parseFloat(totalPrice.replace(/[^0-9.-]+/g,"")) || 0);
        }
        let discountApplied = 0;
        let originalPrice = '';
        if (couponCode && gross > 0) {
            const Coupon = require('../../../models/coupon');
            const coupon = await Coupon.findOne({ code: couponCode.trim().toUpperCase(), isActive: true });
            if (coupon) {
                if (!coupon.expiresAt || new Date() <= new Date(coupon.expiresAt)) {
                    originalPrice = gross.toLocaleString();
                    if (coupon.discountType === 'percentage') {
                        discountApplied = Math.round(gross * (coupon.discountValue / 100));
                    } else if (coupon.discountType === 'flat') {
                        discountApplied = Math.min(gross, coupon.discountValue);
                    }
                    gross = Math.max(0, gross - discountApplied);
                }
            }
        }

        let commissionAmount = 0;
        let netPayout = 0;

        if (gross > 0) {
            if (itemType === 'hotel') {
                const days = Math.ceil((new Date(checkOut).getTime() - new Date(checkIn).getTime()) / (1000 * 3600 * 24));
                const activeDays = days > 0 ? days : 1;
                // The customer pays the room price plus Airgo's processing fee (stayPrice). The hotel is paid
                // the room price; Airgo keeps the fee. (A coupon comes out of Airgo's fee, never the hotel's.)
                const rate = activeDays >= 3 ? 0.15 : 0.11;
                netPayout = stayRoomCost > 0 ? Math.min(gross, stayRoomCost) : Math.round(gross / (1 + rate));
                commissionAmount = gross - netPayout;
            } else if (itemType === 'car') {
                commissionAmount = Math.round(gross * 0.11);
                netPayout = gross - commissionAmount;
            }
        }

        const finalPriceString = gross > 0 ? gross.toLocaleString() : totalPrice;

        // 🟢 SAVE TO DATABASE
        const newBooking = new Booking({
            userId, itemId, itemName, itemType, partnerId,
            checkIn, checkOut, guests, rooms: roomsRequested, adults: adults || 1, children: children || 0,
            totalPrice: finalPriceString,
            commissionAmount,
            netPayout,
            status: authUser && ['admin', 'superadmin'].includes(authUser.role) ? (status || 'Pending Escrow') : 'Pending Escrow',
            clientName, clientEmail, clientPhone, deliveryAddress,
            pickupAddress: pickupAddress || deliveryAddress,
            destinationAddress,
            stops: Array.isArray(stops) ? stops.map(stop => String(stop ?? '').trim()).filter(Boolean).slice(0, 5) : [],
            durationUnit: durationUnit === 'hour' ? 'hour' : 'day',
            durationValue: Math.max(1, Number(durationValue) || activeDays),
            vehicleNumber,
            driverId: assignedDriverId,
            driverName: assignedDriverName,
            driverPhone: assignedDriverPhone,
            rentalType: rentalType || 'Chauffeur Driven',
            fuelPlan: fuelPlan || 'Self Fueling',
            travelScope: travelScope || 'Intra-City',
            referredBy,
            createdBy,
            isOffer: isOffer || false,
            // A new offer always waits for the owner; the customer cannot create it pre-accepted.
            offerStatus: authUser && ['admin', 'superadmin'].includes(authUser.role)
                ? (offerStatus || (isOffer ? 'Pending Partner' : 'None'))
                : (isOffer ? 'Pending Partner' : 'None'),
            offeredPrice: offeredPrice || '',
            counterPrice: counterPrice || '',
            couponCode,
            discountApplied,
            originalPrice,
            city: city || ''
        });

        const savedBooking = await newBooking.save();

        // Trigger notifications for car bookings
        if (savedBooking.itemType === 'car') {
            if (savedBooking.rideRequestId) {
                // Street taxi ride: notify drivers
                notifyDriversOfRequest(savedBooking);

                const io = req.app.get('io');
                if (io) {
                    const bookingCity = savedBooking.city ? savedBooking.city.toLowerCase().trim() : '';
                    if (bookingCity) {
                        io.to(`drivers_${bookingCity}`).emit('new_booking_request', requestForDrivers(savedBooking));
                        console.log(`📡 WebSocket: New booking request broadcast to drivers_${bookingCity} for ${savedBooking._id}`);
                    } else {
                        io.to('drivers_room').emit('new_booking_request', requestForDrivers(savedBooking));
                        console.log(`📡 WebSocket: New booking request broadcast to drivers_room for ${savedBooking._id}`);
                    }
                }
            } else {
                // Car hire: notify the car owner ONLY
                const io = req.app.get('io');
                if (io && savedBooking.partnerId) {
                    io.to(`partner_${savedBooking.partnerId}`).emit('new_hire_request', savedBooking);
                    io.to(`partner_${savedBooking.partnerId}`).emit('booking_updated', savedBooking);
                    console.log(`📡 WebSocket: New hire request emitted to partner_${savedBooking.partnerId} for ${savedBooking._id}`);
                }
                if (savedBooking.partnerId) {
                    setImmediate(async () => {
                        try {
                            await sendPushNotification(
                                savedBooking.partnerId,
                                '🚗 New Car Hire Request!',
                                `New car hire request received for ${savedBooking.itemName}. Tap to review and set your price.`,
                                { bookingId: savedBooking._id.toString(), type: 'new_hire_request', click_action: '/car-hire' }
                            );
                            const partner = await User.findById(savedBooking.partnerId);
                            // Stops the customer added between pickup and destination: the owner prices them in.
                            const hireStops = (savedBooking.stops || []).map(stop => String(stop || '').trim()).filter(Boolean);
                            const escapeHtml = (value) => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
                            const stopsText = hireStops.map((stop, i) => `Stop ${i + 1}: ${stop}\n`).join('');
                            const stopsHtml = hireStops.map((stop, i) => `<li>Stop ${i + 1}: <strong>${escapeHtml(stop)}</strong></li>`).join('');
                            if (partner && partner.email && !partner.email.includes('@airgo.ng')) {
                                const mailOptions = {
                                    from: '"Airgo Car Hire" <no-reply@airgo.ng>',
                                    to: partner.email,
                                    subject: `🚗 [Airgo] New Car Hire Request: ${savedBooking.itemName}`,
                                    text: `Hello ${partner.businessName || partner.name},\n\nA new car hire request has been received for ${savedBooking.itemName}.\nPickup: ${savedBooking.pickupAddress || savedBooking.deliveryAddress || 'N/A'}\n${stopsText}Destination: ${savedBooking.destinationAddress || 'N/A'}\nDates: ${formatDisplayDate(savedBooking.checkIn, 'car')} – ${formatDisplayDate(savedBooking.checkOut, 'car')}\n\nPlease open your Airgo Drive app to respond with your price.\n\nBest regards,\nAirgo Team`,
                                    html: `<h3>Hello ${partner.businessName || partner.name},</h3><p>A new car hire request has been received for <strong>${savedBooking.itemName}</strong>.</p><ul><li>Pickup: <strong>${savedBooking.pickupAddress || savedBooking.deliveryAddress || 'N/A'}</strong></li>${stopsHtml}<li>Destination: <strong>${savedBooking.destinationAddress || 'N/A'}</strong></li><li>Dates: <strong>${formatDisplayDate(savedBooking.checkIn, 'car')} – ${formatDisplayDate(savedBooking.checkOut, 'car')}</strong></li></ul><p>Please open your Airgo Drive app to review and set your price.</p><p>Best regards,<br>Airgo Team</p>`
                                };
                                if (process.env.RESEND_API_KEY) {
                                    const axios = require('axios');
                                    await axios.post('https://api.resend.com/emails', {
                                        from: process.env.RESEND_FROM_EMAIL || mailOptions.from,
                                        to: mailOptions.to,
                                        subject: mailOptions.subject,
                                        html: mailOptions.html,
                                        text: mailOptions.text
                                    }, {
                                        headers: {
                                            'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
                                            'Content-Type': 'application/json'
                                        }
                                    });
                                } else {
                                    await transporter.sendMail(mailOptions);
                                }
                            }
                        } catch (pErr) {
                            console.error('Failed to notify car owner of hire request:', pErr.message);
                        }
                    });
                }
            }
        } else if (savedBooking.itemType === 'hotel' && savedBooking.partnerId) {
            const io = req.app.get('io');
            if (io) {
                io.to(`partner_${savedBooking.partnerId}`).emit('new_booking', savedBooking);
                io.to(`partner_${savedBooking.partnerId}`).emit('booking_updated', savedBooking);
                console.log(`📡 WebSocket: New hotel booking emitted to partner_${savedBooking.partnerId} for ${savedBooking._id}`);
            }

            setImmediate(async () => {
                try {
                    // Send push notification to Hotel Partner
                    await sendPushNotification(
                        savedBooking.partnerId,
                        '🏨 New Hotel Reservation!',
                        `New reservation for ${savedBooking.itemName}. Guest: ${savedBooking.clientName || 'Guest'}. Dates: ${formatDisplayDate(savedBooking.checkIn, 'hotel')} – ${formatDisplayDate(savedBooking.checkOut, 'hotel')}.`,
                        { bookingId: savedBooking._id.toString(), itemType: 'hotel', type: 'new_hotel_booking', targetApp: 'property', channelId: 'bookings', url: '/bookings', click_action: '/dashboard' }
                    );

                    // Send email notification to Hotel Partner
                    const partner = await User.findById(savedBooking.partnerId);
                    if (partner && partner.email) {
                        const rawAmt = Number(String(savedBooking.totalPrice).replace(/[^0-9.-]/g, '') || 0);
                        const netAmt = Number(String(savedBooking.netPayout || 0));
                        const priceFormatted = rawAmt > 0 ? `₦${rawAmt.toLocaleString()}` : 'Pending calculation';
                        const netFormatted = netAmt > 0 ? `₦${netAmt.toLocaleString()}` : priceFormatted;
                        const mailOptions = {
                            from: '"Airgo Stays" <no-reply@airgo.ng>',
                            to: partner.email,
                            subject: `🏨 [Airgo] New Reservation: ${savedBooking.itemName}`,
                            text: `Hello ${partner.businessName || partner.name},\n\nA new reservation has been made for your property: ${savedBooking.itemName}.\n\nDetails:\n- Guest: ${savedBooking.clientName || 'Guest'}\n- Email: ${savedBooking.clientEmail || 'N/A'}\n- Phone: ${savedBooking.clientPhone || 'N/A'}\n- Check-in: ${formatDisplayDate(savedBooking.checkIn, 'hotel')}\n- Check-out: ${formatDisplayDate(savedBooking.checkOut, 'hotel')}\n- Guests: ${savedBooking.guests || 1}\n- Client Total: ${priceFormatted}\n- Your Payout: ${netFormatted}\n\nPlease open your Airgo Hotel Partner app to manage this booking.\n\nBest regards,\nAirgo Team`,
                            html: `<h3>Hello ${partner.businessName || partner.name},</h3><p>A new reservation has been made for your property: <strong>${savedBooking.itemName}</strong>.</p><ul><li>Guest: <strong>${savedBooking.clientName || 'Guest'}</strong></li><li>Phone: <strong>${savedBooking.clientPhone || 'N/A'}</strong></li><li>Email: <strong>${savedBooking.clientEmail || 'N/A'}</strong></li><li>Dates: <strong>${formatDisplayDate(savedBooking.checkIn, 'hotel')} – ${formatDisplayDate(savedBooking.checkOut, 'hotel')}</strong></li><li>Guests: <strong>${savedBooking.guests || 1}</strong></li><li>Client Total: <strong>${priceFormatted}</strong></li><li>Your Payout: <strong>${netFormatted}</strong></li></ul><p>Please open your Airgo Hotel Partner app to view and manage this booking.</p><p>Best regards,<br>Airgo Team</p>`
                        };

                        if (process.env.RESEND_API_KEY) {
                            const axios = require('axios');
                            try {
                                await axios.post('https://api.resend.com/emails', {
                                    from: process.env.RESEND_FROM_EMAIL || mailOptions.from,
                                    to: mailOptions.to,
                                    subject: mailOptions.subject,
                                    html: mailOptions.html,
                                    text: mailOptions.text
                                }, {
                                    headers: {
                                        'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
                                        'Content-Type': 'application/json'
                                    }
                                });
                                console.log(`✉️ Hotel partner reservation email sent via Resend to ${partner.email} for booking ${savedBooking._id}`);
                            } catch (resendErr) {
                                console.error('❌ Resend hotel partner email failed:', resendErr.response?.data || resendErr.message);
                            }
                        } else {
                            console.warn('⚠️ RESEND_API_KEY not set — attempting SMTP fallback for hotel partner email');
                            try {
                                await transporter.sendMail(mailOptions);
                                console.log(`✉️ Hotel partner reservation email sent via SMTP to ${partner.email} for booking ${savedBooking._id}`);
                            } catch (smtpErr) {
                                console.error('❌ SMTP hotel partner email failed:', smtpErr.message);
                            }
                        }
                    } else {
                        console.log(`⚠️ No email address on hotel partner ${savedBooking.partnerId} — skipping email notification`);
                    }
                } catch (hotelNotifyErr) {
                    console.error('Failed to notify hotel partner of new booking:', hotelNotifyErr.message);
                }
            });
        }

        // Write to AuditLog
        try {
            const auditData = {
                bookingId: savedBooking._id.toString(),
                action: 'CREATE_BOOKING',
                details: {
                    clientName,
                    clientEmail,
                    itemName,
                    itemType,
                    totalPrice: finalPriceString,
                    status: savedBooking.status,
                    createdBy
                }
            };
            if (authUser) {
                auditData.actorId = authUser._id.toString();
                auditData.actorEmail = authUser.email;
                auditData.actorName = authUser.name;
                auditData.actorRole = authUser.role;
            } else {
                auditData.actorEmail = 'anonymous@airgo.ng';
                auditData.actorName = 'Anonymous Client';
                auditData.actorRole = 'client';
            }
            const logEntry = new AuditLog(auditData);
            await logEntry.save();
        } catch (auditErr) {
            console.error("Failed to write audit log for booking creation:", auditErr.message);
        }

        // 🟢 EMAIL DISPATCH & WORKFLOW TRIGGERS
        if (savedBooking.status === 'Paid') {
            await confirmBookingPayment(savedBooking._id);
        } else if (savedBooking.status === 'Pending Escrow' && savedBooking.clientEmail) {
            try {
                const targetEmail = savedBooking.clientEmail;
                if (targetEmail.toLowerCase().trim() === 'client@airgo.ng') {
                    console.log(`ℹ️ Skipping pending escrow email to placeholder: ${targetEmail}`);
                } else {
                    const mailOptions = {
                        from: '"Airgo Concierge" <no-reply@airgo.ng>',
                        to: targetEmail,
                        subject: `Airgo Reservation Received: ${savedBooking.itemName}`,
                        text: `Hello ${savedBooking.clientName || 'Guest'},\n\nYour reservation for ${savedBooking.itemName} has been successfully created and is awaiting escrow payment.\n\nPlease sign in to your dashboard at https://airgo.ng/dashboard to complete the payment.\n\nThank you for choosing Airgo.`,
                        html: `<h3>Hello ${savedBooking.clientName || 'Guest'},</h3><p>Your reservation for <strong>${savedBooking.itemName}</strong> has been successfully created and is awaiting escrow payment.</p><p>Please <a href="https://airgo.ng/dashboard">sign in to your dashboard</a> to complete the payment.</p><p>Thank you for choosing Airgo.</p>`
                    };

                    if (process.env.RESEND_API_KEY) {
                        try {
                            const axios = require('axios');
                            await axios.post('https://api.resend.com/emails', {
                                from: process.env.RESEND_FROM_EMAIL || mailOptions.from,
                                to: mailOptions.to,
                                subject: mailOptions.subject,
                                html: mailOptions.html,
                                text: mailOptions.text
                            }, {
                                headers: {
                                    'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
                                    'Content-Type': 'application/json'
                                }
                            });
                        } catch (apiError) {
                            console.log("❌ Resend Creation Email Error:", apiError.response?.data || apiError.message);
                        }
                    } else {
                        await transporter.sendMail(mailOptions);
                    }
                    console.log(`✉️ Reservation notification email sent to ${targetEmail}`);
                }
            } catch (emailError) {
                console.log("Creation email dispatch failed.", emailError.message);
            }
        }

        res.status(201).json({
            success: true,
            message: 'Booking created, awaiting payment.',
            bookingId: savedBooking._id,
            bookingToken: (phoneVerified || (!authUser && savedBooking.itemType === 'hotel')) ? jwt.sign({ purpose: 'booking-access', bookingId: String(savedBooking._id) },
                getJwtSecret(), { expiresIn: '7d' }) : undefined
        });

    } catch (error) {
        console.error('Booking Error:', error);
        res.status(500).json({ error: 'Server error processing booking' });
    }
});

// 🟢 3.5 POST: Driver claims a regular car booking
router.post('/:id/claim', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) {
            return res.status(401).json({ message: "Unauthorized." });
        }
        if (authUser.role !== 'driver' && authUser.role !== 'admin') {
            return res.status(403).json({ message: "Forbidden. Only drivers can claim bookings." });
        }

        const booking = await Booking.findById(req.params.id);
        if (!booking) {
            return res.status(404).json({ message: "Booking not found." });
        }

        if (booking.driverId) {
            return res.status(400).json({ message: "This ride may have already been claimed." });
        }
        if (booking.status === 'Cancelled' || booking.status === 'Archived') {
            return res.status(400).json({ message: "This booking has been cancelled." });
        }

        const driverId = authUser._id.toString();
        const car = await Car.findOne({ driverId });
        
        booking.driverId = driverId;
        booking.partnerId = car ? car.partnerId : driverId;
        booking.vehicleNumber = car ? car.vehicleNumber : (authUser.vehicleNumber || 'ABJ-888-GW');
        
        await booking.save();

        const io = req.app.get('io');
        if (io) {
            io.to('drivers_room').emit('booking_claimed', { bookingId: booking._id.toString() });
        }

        res.status(200).json({ message: "Booking claimed successfully!", booking });
    } catch (error) {
        console.error("Error claiming booking:", error);
        res.status(500).json({ message: "Server error claiming booking" });
    }
});

// 🟢 4. PUT: Update Booking Status (e.g. Disburse/Paid Out)
router.put('/:id/status', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        const { status, paymentReference } = req.body;
        const booking = await Booking.findById(req.params.id);
        if (!booking) {
            return res.status(404).json({ message: "Booking not found" });
        }

        const isOwner = authUser._id.toString() === booking.userId;
        const isAdmin = ['admin', 'superadmin'].includes(authUser.role);

        if (!isAdmin) {
            if (isOwner && (status === 'Paid' || status === 'Paid - Escrow Secured')) {
                if (booking.status !== 'Pending Escrow' && booking.status !== 'Accepted') {
                    return res.status(400).json({ message: "Status update forbidden. Booking is not pending or accepted." });
                }
            } else {
                return res.status(403).json({ message: "Forbidden. You do not have permission to update this booking status." });
            }
        }

        // Approving or sending a payout moves money: admin only, on a paid escrow booking, once, with the PIN.
        if (PIN_PROTECTED_STATUSES.includes(status)) {
            const directPay = Boolean(booking.rideRequestId) || ['taxi_ride', 'package_delivery'].includes(booking.itemId);
            if (directPay) {
                return res.status(409).json({ message: "Rides and deliveries are paid to the driver directly. There is nothing to disburse." });
            }
            if (['Pending Escrow', 'Accepted', 'Cancelled', 'Archived'].includes(booking.status)) {
                return res.status(409).json({ message: `This booking is ${booking.status}. Only paid bookings can be disbursed.` });
            }
            if (['Paid Out', 'Completed & Disbursed'].includes(booking.status)) {
                return res.status(409).json({ message: "This booking has already been paid out." });
            }
            try {
                await verifyDisbursementPin(authUser._id, req.body.disbursementPin, { action: 'booking_status', bookingId: booking._id.toString(), status });
            } catch (pinError) {
                if (sendPinError(res, pinError)) return;
                throw pinError;
            }
        }

        const oldStatus = booking.status;
        if (status === 'Paid' || status === 'Paid - Escrow Secured') {
            if (!paymentReference) {
                return res.status(400).json({ message: "Payment reference is required to verify payment." });
            }

            try {
                await verifyPaystackPayment(paymentReference, booking.totalPrice, booking._id.toString());
            } catch (verifyErr) {
                return res.status(400).json({ message: verifyErr.message || "Payment verification failed." });
            }

            const updatedBooking = await confirmBookingPayment(req.params.id, paymentReference);
            if (!updatedBooking) return res.status(404).json({ message: "Booking not found" });

            try {
                const logEntry = new AuditLog({
                    actorId: authUser._id.toString(),
                    actorEmail: authUser.email,
                    actorName: authUser.name,
                    actorRole: authUser.role,
                    action: 'UPDATE_BOOKING_STATUS',
                    bookingId: updatedBooking._id.toString(),
                    details: { oldStatus, newStatus: 'Paid' }
                });
                await logEntry.save();
            } catch (err) {
                console.error("Failed to write audit log for status change:", err.message);
            }

            return res.status(200).json(updatedBooking);
        }

        // Initiate Paystack payout if status is being updated to 'Paid Out'
        if (status === 'Paid Out') {
            try {
                if (booking.partnerId) {
                    await initiatePaystackPayout(booking);
                } else {
                    console.log(`Booking ${booking._id} has no partnerId. Skipping Paystack payout.`);
                }
            } catch (payoutErr) {
                console.error(`Paystack payout failed for booking ${booking._id}:`, payoutErr.message);
                return res.status(400).json({ message: `Payout transfer failed: ${payoutErr.message}` });
            }
            await TripPayment.updateMany(
                { tripId: booking._id, payoutStatus: { $in: ['pending', 'failed'] } },
                { $set: { payoutStatus: 'processing', paymentStatus: 'released', payoutReleasedAt: new Date() } }
            ).catch(err => console.error(`Could not update trip payment for booking ${booking._id}:`, err.message));
        }

        booking.status = status;
        if (status === 'Cancelled' && oldStatus !== 'Cancelled') {
            booking.cancelledBy = 'admin';
            booking.cancelledAt = new Date();
        }
        if (paymentReference) {
            booking.paymentReference = paymentReference;
        }
        await booking.save();
        broadcastBookingUpdate(req, booking);

        // Credit affiliate if approved/paid out
        if (['Paid Out', 'Approved for Disbursement'].includes(status)) {
            await creditAffiliate(booking);
        }

        try {
            const logEntry = new AuditLog({
                actorId: authUser._id.toString(),
                actorEmail: authUser.email,
                actorName: authUser.name,
                actorRole: authUser.role,
                action: 'UPDATE_BOOKING_STATUS',
                bookingId: booking._id.toString(),
                details: { oldStatus, newStatus: status }
            });
            await logEntry.save();
        } catch (err) {
            console.error("Failed to write audit log for status change:", err.message);
        }

        res.status(200).json(booking);
    } catch (error) {
        console.error("Error updating booking status:", error);
        res.status(500).json({ message: "Server error updating status" });
    }
});

// Driver arrival is tracked separately so escrow/payment status remains unchanged.
router.put('/:id/arrived', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) return res.status(401).json({ message: 'Unauthorized. Token missing or invalid.' });
        const booking = await Booking.findById(req.params.id);
        if (!booking) return res.status(404).json({ message: 'Booking not found.' });

        const isDriver = String(booking.driverId) === String(authUser._id) || String(booking.partnerId) === String(authUser._id);
        const isAdmin = ['admin', 'superadmin'].includes(authUser.role);
        if (!isDriver && !isAdmin) return res.status(403).json({ message: 'Only the assigned driver can mark arrival.' });
        if (!['Pending Escrow', 'Accepted', 'Paid', 'Paid - Escrow Secured', 'Approved for Disbursement', 'Confirmed'].includes(booking.status)) {
            return res.status(409).json({ message: `Arrival cannot be recorded while the booking is '${booking.status}'.` });
        }

        if (!booking.driverArrivedAt) {
            booking.driverArrivedAt = new Date();
            await booking.save();
            broadcastBookingUpdate(req, booking);
            setImmediate(() => sendPushNotification(
                booking.userId,
                '📍 Your Driver Has Arrived',
                `Your driver is waiting for you for ${booking.itemName}.`,
                { bookingId: booking._id.toString(), type: 'driver_arrived', channelId: 'rides' }
            ));
        }
        res.json({ message: 'Driver arrival recorded.', driverArrivedAt: booking.driverArrivedAt, booking });
    } catch (error) {
        res.status(500).json({ message: 'Could not record driver arrival.', error: error.message });
    }
});

// 🟢 4b. PUT: Start Trip (Driver or client requests to start the trip)
router.put('/:id/start-trip', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        const booking = await Booking.findById(req.params.id);
        if (!booking) {
            return res.status(404).json({ message: "Booking not found" });
        }

        // Both the assigned driver (partnerId/driverId), client (userId), or admin can start the trip
        const isPartner = authUser._id.toString() === booking.partnerId || authUser._id.toString() === booking.driverId;
        const isClient = authUser._id.toString() === booking.userId;
        const isAdmin = ['admin', 'superadmin'].includes(authUser.role);
        if (!isPartner && !isClient && !isAdmin) {
            return res.status(403).json({ message: "Forbidden. Only the assigned partner/driver or client can start this trip." });
        }

        // Ride payment is collected after completion, so an accepted ride can start unpaid.
        const allowedStatuses = ['Pending Escrow', 'Accepted', 'Paid', 'Paid - Escrow Secured', 'Approved for Disbursement', 'Confirmed'];
        if (!allowedStatuses.includes(booking.status)) {
            return res.status(400).json({ message: `Cannot start trip. Booking is currently '${booking.status}'.` });
        }

        const oldStatus = booking.status;
        booking.status = 'Trip Started';
        booking.tripStartedAt = new Date();
        await booking.save();
        broadcastBookingUpdate(req, booking);

        // Respond before email and audit side effects so the driver UI never waits on external services.
        res.status(200).json({ message: "Trip started successfully!", booking });

        // Send Email Notifications
        const clientEmail = booking.clientEmail || 'client@airgo.ng';
        const adminEmail = process.env.EMAIL_USER || 'vicup18@gmail.com';

        const subject = `Airgo Trip Started`;
        const text = `Hello ${booking.clientName || 'Guest'},\n\nThis is to notify you that the trip has started for your booking: ${booking.itemName} (${booking._id.toString().substring(0, 8)}).\n\nHave a safe trip!\n\nBest regards,\nAirgo Concierge`;

        const adminSubject = `[TRIP STARTED] Booking ${booking._id.toString().substring(0, 8)} - ${booking.itemName}`;
        const adminText = `Hello Airgo Admin,\n\nTrip has started for Booking Ref: ${booking._id}.\n\nClient Name: ${booking.clientName}\nClient Phone: ${booking.clientPhone}\nItem: ${booking.itemName}\nPrice: ₦${booking.totalPrice}\n\nTrip is now active.`;

        // Send to Client
        if (clientEmail && clientEmail.toLowerCase().trim() !== 'client@airgo.ng') {
            const clientMailOptions = {
                from: '"Airgo Concierge" <no-reply@airgo.ng>',
                to: clientEmail,
                subject,
                text
            };
            if (process.env.RESEND_API_KEY) {
                try {
                    const axios = require('axios');
                    await axios.post('https://api.resend.com/emails', {
                        from: process.env.RESEND_FROM_EMAIL || clientMailOptions.from,
                        to: clientMailOptions.to,
                        subject: clientMailOptions.subject,
                        text: clientMailOptions.text
                    }, {
                        headers: {
                            'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
                            'Content-Type': 'application/json'
                        }
                    });
                } catch (err) {
                    console.error("Failed to send client start-trip email via Resend:", err.message);
                }
            } else {
                try {
                    await transporter.sendMail(clientMailOptions);
                } catch (err) {
                    console.error("Failed to send client start-trip email via SMTP:", err.message);
                }
            }
        }

        // Send to Admin (Airgo)
        const adminMailOptions = {
            from: '"Airgo Concierge" <no-reply@airgo.ng>',
            to: adminEmail,
            subject: adminSubject,
            text: adminText
        };
        if (process.env.RESEND_API_KEY) {
            try {
                const axios = require('axios');
                await axios.post('https://api.resend.com/emails', {
                    from: process.env.RESEND_FROM_EMAIL || adminMailOptions.from,
                    to: adminMailOptions.to,
                    subject: adminMailOptions.subject,
                    text: adminMailOptions.text
                }, {
                    headers: {
                        'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
                        'Content-Type': 'application/json'
                    }
                });
            } catch (err) {
                console.error("Failed to send admin start-trip email via Resend:", err.message);
            }
        } else {
            try {
                await transporter.sendMail(adminMailOptions);
            } catch (err) {
                console.error("Failed to send admin start-trip email via SMTP:", err.message);
            }
        }

        // Audit Log
        try {
            const logEntry = new AuditLog({
                actorId: authUser._id.toString(),
                actorEmail: authUser.email,
                actorName: authUser.name,
                actorRole: authUser.role,
                action: 'START_TRIP',
                bookingId: booking._id.toString(),
                details: { oldStatus, newStatus: 'Trip Started' }
            });
            await logEntry.save();
        } catch (err) {
            console.error("Failed to write audit log for trip start:", err.message);
        }

    } catch (error) {
        console.error("Error starting trip:", error);
        if (!res.headersSent) res.status(500).json({ message: "Server error starting trip" });
    }
});

// 🟢 4c. PUT: Confirm Start Trip (Client confirms that driver has started the trip)
router.put('/:id/confirm-start-trip', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        const booking = await Booking.findById(req.params.id);
        if (!booking) {
            return res.status(404).json({ message: "Booking not found" });
        }

        // Only the assigned client (userId) or admin can confirm the start
        const isClient = authUser._id.toString() === booking.userId;
        const isAdmin = ['admin', 'superadmin'].includes(authUser.role);
        if (!isClient && !isAdmin) {
            return res.status(403).json({ message: "Forbidden. Only the client can confirm this trip start." });
        }

        if (booking.status !== 'Trip Start Pending') {
            return res.status(400).json({ message: `Cannot confirm trip start. Booking is currently '${booking.status}'.` });
        }

        const oldStatus = booking.status;
        booking.status = 'Trip Started';
        booking.tripStartedAt = new Date();
        await booking.save();
        broadcastBookingUpdate(req, booking);

        // Audit Log
        try {
            const logEntry = new AuditLog({
                actorId: authUser._id.toString(),
                actorEmail: authUser.email,
                actorName: authUser.name,
                actorRole: authUser.role,
                action: 'CONFIRM_START_TRIP',
                bookingId: booking._id.toString(),
                details: { oldStatus, newStatus: 'Trip Started' }
            });
            await logEntry.save();
        } catch (err) {
            console.error("Failed to write audit log for confirm trip start:", err.message);
        }

        res.status(200).json({ message: "Trip start confirmed successfully!", booking });
    } catch (error) {
        console.error("Error confirming trip start:", error);
        res.status(500).json({ message: "Server error confirming trip start" });
    }
});

// 🟢 4d. PUT: End Trip (Client or driver requests to end the trip)
router.put('/:id/end-trip', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        const booking = await Booking.findById(req.params.id);
        if (!booking) {
            return res.status(404).json({ message: "Booking not found" });
        }

        // Both the assigned client (userId), driver (partnerId/driverId), or admin can end the trip
        const isClient = authUser._id.toString() === booking.userId;
        const isPartner = authUser._id.toString() === booking.partnerId || authUser._id.toString() === booking.driverId;
        const isAdmin = ['admin', 'superadmin'].includes(authUser.role);
        if (!isClient && !isPartner && !isAdmin) {
            return res.status(403).json({ message: "Forbidden. Only the client or driver can end this trip." });
        }

        if (booking.status !== 'Trip Started') {
            return res.status(400).json({ message: `Cannot end trip. Booking is currently '${booking.status}'.` });
        }

        const oldStatus = booking.status;
        // Set it to Completed
        booking.status = 'Completed';
        await booking.save();
        broadcastBookingUpdate(req, booking);

        // Audit Log
        try {
            const logEntry = new AuditLog({
                actorId: authUser._id.toString(),
                actorEmail: authUser.email,
                actorName: authUser.name,
                actorRole: authUser.role,
                action: 'END_TRIP',
                bookingId: booking._id.toString(),
                details: { oldStatus, newStatus: 'Completed' }
            });
            await logEntry.save();
        } catch (err) {
            console.error("Failed to write audit log for end trip:", err.message);
        }

        res.status(200).json({ message: "Trip ended successfully!", booking });
    } catch (error) {
        console.error("Error ending trip:", error);
        res.status(500).json({ message: "Server error ending trip" });
    }
});

// 🟢 4e. PUT: Confirm End Trip (Driver/Partner confirms that trip has ended)
router.put('/:id/confirm-end-trip', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        const booking = await Booking.findById(req.params.id);
        if (!booking) {
            return res.status(404).json({ message: "Booking not found" });
        }

        // Only the assigned driver (partnerId/driverId) or admin can confirm the end
        const isPartner = authUser._id.toString() === booking.partnerId || authUser._id.toString() === booking.driverId;
        const isAdmin = ['admin', 'superadmin'].includes(authUser.role);
        if (!isPartner && !isAdmin) {
            return res.status(403).json({ message: "Forbidden. Only the assigned partner/driver can confirm this trip end." });
        }

        if (booking.status !== 'Trip End Pending') {
            return res.status(400).json({ message: `Cannot confirm trip end. Booking is currently '${booking.status}'.` });
        }

        const oldStatus = booking.status;
        booking.status = 'Trip Ended';
        await booking.save();
        broadcastBookingUpdate(req, booking);

        // Audit Log
        try {
            const logEntry = new AuditLog({
                actorId: authUser._id.toString(),
                actorEmail: authUser.email,
                actorName: authUser.name,
                actorRole: authUser.role,
                action: 'CONFIRM_END_TRIP',
                bookingId: booking._id.toString(),
                details: { oldStatus, newStatus: 'Completed' }
            });
            await logEntry.save();
        } catch (err) {
            console.error("Failed to write audit log for confirm trip end:", err.message);
        }

        res.status(200).json({ message: "Trip end confirmed and booking completed!", booking });
    } catch (error) {
        console.error("Error confirming trip end:", error);
        res.status(500).json({ message: "Server error confirming trip end" });
    }
});

// 🟢 4f. PUT: Client Confirm Payout (Client releases funds, starting the 1-hour payout timer)
router.put('/:id/client-confirm-payout', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        const booking = await Booking.findById(req.params.id);
        if (!booking) {
            return res.status(404).json({ message: "Booking not found" });
        }

        // Only the assigned client or admin can release funds
        const isClient = authUser._id.toString() === booking.userId;
        const isAdmin = ['admin', 'superadmin'].includes(authUser.role);
        if (!isClient && !isAdmin) {
            return res.status(403).json({ message: "Forbidden. Only the client can release funds." });
        }

        if (booking.status !== 'Trip Ended' && booking.status !== 'Completed') {
            return res.status(400).json({ message: `Cannot release funds. Trip must be ended first.` });
        }

        const oldStatus = booking.status;
        booking.status = 'Completed & Awaiting Disbursement';
        
        // Create the TripPayment record
        const tripPayment = new TripPayment({
            tripId: booking._id,
            clientId: booking.userId,
            driverId: booking.driverId || booking.partnerId,
            amountCollected: booking.totalPrice,
            platformCommission: booking.commissionAmount,
            driverPayoutAmount: booking.netPayout,
            paymentStatus: 'held',
            payoutStatus: 'pending',
            paystackTransactionReference: booking.paymentReference || 'unknown',
            tripEndedAt: new Date(), // Sets the start of the 1-hour hold timer
            idempotencyKey: `payout_${booking._id}_${Date.now()}`
        });
        await tripPayment.save();

        await booking.save();
        broadcastBookingUpdate(req, booking);

        // Audit Log
        try {
            const logEntry = new AuditLog({
                actorId: authUser._id.toString(),
                actorEmail: authUser.email,
                actorName: authUser.name,
                actorRole: authUser.role,
                action: 'CLIENT_RELEASE_FUNDS',
                bookingId: booking._id.toString(),
                details: { oldStatus, newStatus: booking.status, tripPaymentId: tripPayment._id }
            });
            await logEntry.save();
        } catch (err) {
            console.error("Failed to write audit log for client release funds:", err.message);
        }

        res.status(200).json({ message: "Funds released! Driver will receive payout shortly.", booking });
    } catch (error) {
        console.error("Error releasing funds:", error);
        res.status(500).json({ message: "Server error releasing funds" });
    }
});

// A trip participant can rate the other participant once the trip has ended.
router.post('/:id/ratings', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) return res.status(401).json({ message: 'Unauthorized. Token missing or invalid.' });
        const booking = await Booking.findById(req.params.id);
        if (!booking) return res.status(404).json({ message: 'Booking not found.' });

        const score = Number(req.body.score);
        if (!Number.isInteger(score) || score < 1 || score > 5) return res.status(400).json({ message: 'score must be an integer from 1 to 5.' });
        if (!['Completed', 'Trip Ended', 'Completed & Awaiting Disbursement', 'Completed & Disbursed', 'Paid Out'].includes(booking.status)) {
            return res.status(409).json({ message: 'Ratings are available after the trip has ended.' });
        }

        const userId = String(authUser._id);
        const isDriver = userId === String(booking.driverId) || userId === String(booking.partnerId);
        const isClient = userId === String(booking.userId);
        const isAdmin = ['admin', 'superadmin'].includes(authUser.role);
        if (!isDriver && !isClient && !isAdmin) return res.status(403).json({ message: 'Only trip participants can submit a rating.' });

        let subjectId;
        let subjectRole;
        let raterRole;
        if (isDriver && !isAdmin) {
            subjectId = booking.userId;
            subjectRole = 'client';
            raterRole = 'driver';
        } else if (isClient && !isAdmin) {
            subjectId = booking.driverId || booking.partnerId;
            subjectRole = 'driver';
            raterRole = 'client';
        } else {
            subjectId = req.body.subjectId;
            subjectRole = req.body.subjectRole;
            raterRole = 'admin';
        }
        if (!subjectId || !['client', 'driver'].includes(subjectRole)) return res.status(400).json({ message: 'A valid rating subject is required.' });

        const rating = await Rating.findOneAndUpdate(
            { bookingId: booking._id, raterId: authUser._id, subjectId },
            { $set: { raterRole, subjectRole, score, review: String(req.body.review || '').trim().slice(0, 500) } },
            { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );
        res.status(201).json({ rating, summary: await ratingSummary(rating.subjectId) });
    } catch (error) {
        res.status(500).json({ message: 'Could not save the rating.', error: error.message });
    }
});

// The rating the signed-in participant gave on this trip (if any), so the apps can show it again.
router.get('/:id/ratings/mine', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) return res.status(401).json({ message: 'Unauthorized. Token missing or invalid.' });
        if (!/^[a-f0-9]{24}$/i.test(String(req.params.id))) return res.status(400).json({ message: 'Invalid booking.' });
        const rating = await Rating.findOne({ bookingId: req.params.id, raterId: authUser._id }).select('score review subjectRole').lean();
        res.json({ rating: rating ? { score: rating.score, review: rating.review || '', subjectRole: rating.subjectRole } : null });
    } catch (error) {
        res.status(500).json({ message: 'Could not load your rating.', error: error.message });
    }
});

// 🟢 4f. POST: Submit a Driver Fare Offer for a Ride Request
router.post('/:id/driver-offers', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        if (authUser.role !== 'driver' && authUser.role !== 'admin') {
            return res.status(403).json({ message: "Forbidden. Only drivers can submit fare offers." });
        }

        const { fare, vehicleDetails } = req.body;
        if (!fare) {
            return res.status(400).json({ message: "Fare is required." });
        }

        const booking = await Booking.findById(req.params.id);
        if (!booking) {
            return res.status(404).json({ message: "Booking not found" });
        }

        if (booking.itemType !== 'car') {
            return res.status(400).json({ message: "Offers can only be submitted for car/ride bookings." });
        }

        const driverId = authUser._id.toString();
        const driverBlockReason = await getDriverBidBlockReason(driverId, {
            excludeBookingId: booking._id.toString()
        });
        if (driverBlockReason) {
            return res.status(409).json({ message: driverBlockReason });
        }

        // Look up assigned vehicle details
        const car = await Car.findOne({ driverId });
        const resolvedVehicleDetails = car ? `${car.name} (${car.vehicleNumber || ''})` : (vehicleDetails || 'Premium Vehicle');

        booking.driverOffers = booking.driverOffers.filter(o => o.driverId !== driverId);
        booking.driverOffers.push({
            driverId,
            driverName: authUser.name,
            driverEmail: authUser.email,
            driverPhone: authUser.phoneNumber || authUser.phone || '',
            fare: Number(fare),
            vehicleDetails: resolvedVehicleDetails
        });

        await booking.save();

        // Broadcast real-time websocket event to the client room
        const io = req.app.get('io');
        if (io) {
            io.to(`booking_${booking._id}`).emit('new_driver_bid', {
                bookingId: booking._id.toString(),
                driverOffers: booking.driverOffers
            });
            console.log(`📡 WebSocket: New driver bid broadcast to booking_${booking._id}`);
        }

        const clientEmail = booking.clientEmail;
        if (clientEmail && clientEmail.toLowerCase().trim() !== 'client@airgo.ng') {
            const mailOptions = {
                from: '"Airgo Concierge" <no-reply@airgo.ng>',
                to: clientEmail,
                subject: `🚗 New Fare Bid for your Ride Request`,
                text: `Hello ${booking.clientName || 'Guest'},\n\nA driver has submitted a fare bid of ₦${Number(fare).toLocaleString()} for your booking: ${booking.itemName}.\n\nPlease log in to your dashboard to review and select or negotiate this fare.\n\nBest regards,\nAirgo Team`,
                html: `<h3>Hello ${booking.clientName || 'Guest'},</h3><p>A driver has submitted a fare bid of <strong>₦${Number(fare).toLocaleString()}</strong> for your booking: <strong>${booking.itemName}</strong>.</p><p>Please <a href="https://airgo.ng/dashboard">log in to your dashboard</a> to review and select or negotiate this fare.</p><p>Best regards,<br>Airgo Team</p>`
            };

            if (process.env.RESEND_API_KEY) {
                const axios = require('axios');
                try {
                    await axios.post('https://api.resend.com/emails', {
                        from: process.env.RESEND_FROM_EMAIL || mailOptions.from,
                        to: mailOptions.to,
                        subject: mailOptions.subject,
                        html: mailOptions.html,
                        text: mailOptions.text
                    }, {
                        headers: {
                            'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
                            'Content-Type': 'application/json'
                        }
                    });
                } catch (emailErr) {
                    console.error("Failed to send driver-offer email via Resend:", emailErr.message);
                }
            } else {
                try {
                    await transporter.sendMail(mailOptions);
                } catch (emailErr) {
                    console.error("Failed to send driver-offer email via SMTP:", emailErr.message);
                }
            }
        }

        res.status(200).json({ message: "Fare offer submitted successfully!", booking });
    } catch (error) {
        console.error("Error submitting driver offer:", error);
        res.status(500).json({ message: "Server error submitting driver offer" });
    }
});

// 🟢 4g. PUT: Select a Driver and Accept/Counter their Bid
router.put('/:id/select-driver', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        const booking = await Booking.findById(req.params.id);
        if (!booking) {
            return res.status(404).json({ message: "Booking not found" });
        }

        const isClient = authUser._id.toString() === booking.userId;
        const isAdmin = ['admin', 'superadmin'].includes(authUser.role);
        if (!isClient && !isAdmin) {
            return res.status(403).json({ message: "Forbidden. Only the booking client can select the driver." });
        }

        const { driverId, counterFare } = req.body;
        if (!driverId) {
            return res.status(400).json({ message: "Driver ID is required." });
        }

        const clientBlockReason = await getClientBidBlockReason(booking.userId, {
            excludeBookingId: booking._id.toString()
        });
        if (clientBlockReason) {
            return res.status(409).json({ message: clientBlockReason });
        }

        const selectedOffer = booking.driverOffers.find(o => o.driverId === driverId);
        if (!selectedOffer) {
            return res.status(404).json({ message: "Selected driver offer not found on this booking." });
        }

        // Look up assigned vehicle and owner
        const car = await Car.findOne({ driverId });
        booking.partnerId = car ? car.partnerId : driverId;
        booking.driverId = driverId;
        booking.vehicleNumber = car ? car.vehicleNumber : (selectedOffer.vehicleDetails || 'ABJ-888-GW');

        if (counterFare) {
            booking.isOffer = true;
            booking.offerStatus = 'Pending Partner';
            const sanitizedCounterFare = parseInt(String(counterFare).replace(/[^0-9]/g, ''), 10);
            if (isNaN(sanitizedCounterFare) || sanitizedCounterFare <= 0) {
                return res.status(400).json({ message: "Invalid counter fare offer." });
            }
            booking.offeredPrice = sanitizedCounterFare.toLocaleString();
            booking.totalPrice = sanitizedCounterFare.toLocaleString();
        } else {
            // Direct accept — client accepted driver's quoted price.
            // Must save isOffer=true and offerStatus='Accepted' so the Paystack
            // button guard (!booking.isOffer || offerStatus==='Accepted') passes
            // after fetchMyBookings re-reads from the DB.
            booking.isOffer = true;
            booking.offerStatus = 'Accepted';
            booking.status = 'Accepted';
            booking.totalPrice = selectedOffer.fare.toLocaleString();
        }

        const gross = parseFloat(booking.totalPrice.replace(/[^0-9.-]+/g,"")) || 0;
        let commissionAmount = 0;
        let netPayout = 0;
        if (gross > 0) {
            commissionAmount = Math.round(gross * 0.11);
            netPayout = gross - commissionAmount;
        }
        booking.commissionAmount = commissionAmount;
        booking.netPayout = netPayout;

        booking.driverOffers = [];
        await booking.save();

        // Broadcast real-time websocket event
        const io = req.app.get('io');
        if (io) {
            io.to(`booking_${booking._id}`).emit('booking_updated', booking);
            if (booking.partnerId) {
                io.to(`partner_${booking.partnerId}`).emit('booking_updated', booking);
            }
            io.to('drivers_room').emit('booking_claimed', { bookingId: booking._id.toString() });
            console.log(`📡 WebSocket: booking_updated and booking_claimed emitted for ${booking._id}`);
        }

        res.status(200).json({ message: "Driver selected successfully!", booking });
    } catch (error) {
        console.error("Error selecting driver:", error);
        res.status(500).json({ message: "Server error selecting driver" });
    }
});

// 🛠️ Offer negotiation rules used by PUT /bookings/:id.
// Whoever accepts an offer gets the OTHER side's standing price (booking.totalPrice for the
// customer's counter, booking.counterPrice for the driver's). A price sent by the accepting
// party is never used, so nobody can accept a ride or stay at a price they made up.
const OFFER_LOCKED_STATUSES = ['Paid', 'Paid - Escrow Secured', 'Paid Out', 'Approved for Disbursement', 'Completed',
    'Completed & Awaiting Disbursement', 'Trip Started', 'Trip Start Pending', 'Trip End Pending', 'Trip Ended', 'Cancelled'];
const offerAmount = (value) => Math.round(Number(String(value ?? '').replace(/[^0-9.]/g, ''))) || 0;
const setOfferPrice = (booking, amount) => {
    booking.totalPrice = String(amount);
    booking.commissionAmount = Math.round(amount * 0.11);
    booking.netPayout = amount - booking.commissionAmount;
};

/** Applies an accept / decline / counter. Returns an error message, or null when applied. */
function applyOfferChange(booking, actor, { offerStatus, counterPrice }) {
    if (OFFER_LOCKED_STATUSES.includes(booking.status)) return 'Offers can no longer change on this booking.';
    const open = ['Pending Partner', 'Pending Client'].includes(booking.offerStatus);
    if (offerStatus === 'Rejected') {
        // An agreed price can still be withdrawn before anyone starts paying for it.
        const withdrawable = booking.offerStatus === 'Accepted' && !booking.paymentReference;
        if (!open && !withdrawable) return 'There is no open offer to decline.';
        booking.offerStatus = 'Rejected';
        booking.status = 'Cancelled';
        booking.cancelledBy = actor === 'client' ? 'client' : 'partner';
        booking.cancelledAt = new Date();
        return null;
    }
    if (offerStatus === 'Accepted') {
        const waitingOn = actor === 'client' ? 'Pending Client' : 'Pending Partner';
        if (booking.offerStatus !== waitingOn) return 'There is no offer waiting for your answer.';
        const amount = actor === 'client' ? offerAmount(booking.counterPrice || booking.totalPrice) : offerAmount(booking.totalPrice);
        if (!amount) return 'The offer has no valid price.';
        setOfferPrice(booking, amount);
        booking.offerStatus = 'Accepted';
        booking.status = 'Accepted';
        return null;
    }
    // The customer may answer an owner's price with their own; it always goes back to the owner.
    if (actor === 'client' && (offerStatus === 'Pending Partner' || counterPrice !== undefined)) {
        if (booking.offerStatus !== 'Pending Client') return 'There is no owner price to counter.';
        const limitReason = counterBlockReason(booking, 'client');
        if (limitReason) return limitReason;
        const amount = offerAmount(counterPrice);
        if (!amount) return 'A valid counter price is required.';
        booking.offeredPrice = String(amount);
        setOfferPrice(booking, amount);
        booking.offerStatus = 'Pending Partner';
        recordCounter(booking, 'client');
        return null;
    }
    if (actor === 'partner' && (offerStatus === 'Pending Client' || counterPrice !== undefined)) {
        if (!open) return 'There is no open offer to counter.';
        const limitReason = counterBlockReason(booking, 'driver');
        if (limitReason) return limitReason;
        const amount = offerAmount(counterPrice);
        if (!amount) return 'A valid counter price is required.';
        // Recorded before the status changes, so a car-hire owner's opening price is not counted as a counter.
        recordCounter(booking, 'driver');
        booking.counterPrice = String(amount);
        setOfferPrice(booking, amount);
        booking.offerStatus = 'Pending Client';
        return null;
    }
    return 'Unsupported offer change.';
}

// 🛠️ 5. PUT: Edit Booking Details, Recalculate Pricing, & Shift Calendar Matrix slots
router.put('/:id', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        let { clientName, clientEmail, clientPhone, deliveryAddress, checkIn, checkOut, guests, vehicleNumber, vehiclePlateUrl, vehiclePlateStatus, isOffer, offerStatus, counterPrice, totalPrice } = req.body;
        const booking = await Booking.findById(req.params.id);
        if (!booking) return res.status(404).json({ message: "Booking not found" });

        // Security check: Only admin OR the booking owner OR the booking partner/driver can edit
        const isOwner = authUser._id.toString() === booking.userId;
        const isPartner = authUser._id.toString() === booking.partnerId || authUser._id.toString() === booking.driverId;
        const isAdmin = ['admin', 'superadmin'].includes(authUser.role);
        if (!isAdmin && !isOwner && !isPartner) {
            return res.status(403).json({ message: "Forbidden. You do not have permission to modify this booking." });
        }

        // If a partner wants to update plate verification details, let them do it even if the booking status is locked (Paid, Paid Out, etc.)
        if (isPartner && !isAdmin) {
            let updated = false;
            if (vehicleNumber !== undefined) {
                booking.vehicleNumber = vehicleNumber;
                updated = true;
            }
            if (vehiclePlateUrl !== undefined) {
                booking.vehiclePlateUrl = vehiclePlateUrl;
                updated = true;
            }
            if (vehiclePlateStatus !== undefined) {
                booking.vehiclePlateStatus = vehiclePlateStatus;
                updated = true;
            }
            if (offerStatus !== undefined || counterPrice !== undefined || totalPrice !== undefined) {
                // Older driver apps send the counter amount as totalPrice too; it is only used as a counter.
                const counter = counterPrice !== undefined ? counterPrice : (offerStatus === 'Pending Client' ? totalPrice : undefined);
                const problem = applyOfferChange(booking, 'partner', { offerStatus, counterPrice: counter });
                if (problem) return res.status(409).json({ message: problem });
                if (booking.status === 'Cancelled') await releaseInventory(booking);
                updated = true;

                // Car hire: tell the customer about the owner's price, acceptance or decline.
                if (booking.userId && booking.itemType === 'car' && !booking.rideRequestId) {
                    const { sendPushNotification } = require('../../../utils/firebase');
                    if (booking.offerStatus === 'Pending Client') {
                        const formattedPrice = `₦${Math.round(Number(String(booking.counterPrice || booking.totalPrice || 0).replace(/[^0-9.-]/g, '')) || 0).toLocaleString('en-NG')}`;
                        sendPushNotification(
                            booking.userId,
                            '💬 Car Hire Counter Offer',
                            `${booking.partnerName || 'The owner'} countered with ${formattedPrice} for ${booking.itemName || 'your car hire'}. Tap to respond.`,
                            { bookingId: booking._id.toString(), type: 'hire_counter_offer', targetApp: 'client' }
                        ).catch(console.error);
                    } else if (booking.offerStatus === 'Accepted') {
                        sendPushNotification(
                            booking.userId,
                            '✅ Car Hire Accepted!',
                            `${booking.partnerName || 'The owner'} accepted your offer for ${booking.itemName || 'your car hire'}. Tap to complete payment.`,
                            { bookingId: booking._id.toString(), type: 'hire_accepted', targetApp: 'client' }
                        ).catch(console.error);
                    } else if (booking.offerStatus === 'Rejected') {
                        sendPushNotification(
                            booking.userId,
                            '❌ Car Hire Declined',
                            `${booking.partnerName || 'The owner'} declined your request for ${booking.itemName || 'your car hire'}.`,
                            { bookingId: booking._id.toString(), type: 'hire_rejected', targetApp: 'client' }
                        ).catch(console.error);
                    }
                }
            }
            if (!updated) {
                return res.status(400).json({ message: "Partners are only permitted to update vehicle plate and offer details." });
            }
            await booking.save();
            broadcastBookingUpdate(req, booking, { actor: 'partner' });
            return res.status(200).json({ message: "Booking updated successfully!", booking });
        }

        // If the booking owner (client) wants to update the plate verification status, let them do it even if the status is locked
        if (isOwner && !isAdmin) {
            let updated = false;
            if (vehiclePlateStatus !== undefined) {
                booking.vehiclePlateStatus = vehiclePlateStatus;
                updated = true;
            }
            if (offerStatus !== undefined || counterPrice !== undefined) {
                // The customer can only answer an open offer; any totalPrice they send is ignored.
                const problem = applyOfferChange(booking, 'client', { offerStatus, counterPrice });
                if (problem) return res.status(409).json({ message: problem });
                updated = true;
                if (offerStatus === 'Accepted') {
                    if (booking.driverId) {
                        const { sendPushNotification } = require('../../../utils/firebase');
                        sendPushNotification(
                            booking.driverId,
                            '🤝 Passenger Accepted!',
                            `The passenger accepted your final bid for ${booking.itemName || 'their ride'}. You can proceed to pickup.`,
                            { bookingId: booking._id.toString(), type: 'client_accepted', click_action: '/driver' }
                        ).catch(console.error);
                    }
                } else if (offerStatus === 'Rejected') {
                    await releaseInventory(booking);
                    
                    // The driver or owner is told by broadcastBookingUpdate below (booking cancelled).
                }
            }
            const isOnlyPlateOrOfferUpdate = clientName === undefined && clientEmail === undefined && clientPhone === undefined && 
                                            deliveryAddress === undefined && guests === undefined && checkIn === undefined && 
                                            checkOut === undefined && vehicleNumber === undefined && vehiclePlateUrl === undefined;
            if (updated && isOnlyPlateOrOfferUpdate) {
                await booking.save();
                broadcastBookingUpdate(req, booking, { actor: 'client' });
                return res.status(200).json({ message: "Booking updated successfully by Client!", booking });
            }
        }

        // Admins can also update plate information directly, regardless of status
        if (isAdmin && (vehicleNumber !== undefined || vehiclePlateUrl !== undefined || vehiclePlateStatus !== undefined)) {
            if (vehicleNumber !== undefined) booking.vehicleNumber = vehicleNumber;
            if (vehiclePlateUrl !== undefined) booking.vehiclePlateUrl = vehiclePlateUrl;
            if (vehiclePlateStatus !== undefined) booking.vehiclePlateStatus = vehiclePlateStatus;
            
            const isOnlyPlateUpdate = clientName === undefined && clientEmail === undefined && clientPhone === undefined && 
                                      deliveryAddress === undefined && guests === undefined && checkIn === undefined && checkOut === undefined;
            if (isOnlyPlateUpdate) {
                await booking.save();
                broadcastBookingUpdate(req, booking);
                return res.status(200).json({ message: "Booking plate details updated successfully by Admin!", booking });
            }
        }

        // Lock paid reservations check: If the booking status is Paid, it cannot be modified.
        const lockedStatuses = ['Paid', 'Paid - Escrow Secured', 'Paid Out', 'Approved for Disbursement', 'Completed'];
        if (lockedStatuses.includes(booking.status)) {
            return res.status(400).json({ message: "Security restriction: Paid bookings cannot be modified." });
        }

        const oldDetails = {
            clientName: booking.clientName,
            clientEmail: booking.clientEmail,
            clientPhone: booking.clientPhone,
            deliveryAddress: booking.deliveryAddress,
            guests: booking.guests,
            checkIn: booking.checkIn,
            checkOut: booking.checkOut,
            totalPrice: booking.totalPrice
        };

        // Email & Phone format validations
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (clientEmail && !emailRegex.test(clientEmail.trim())) {
            return res.status(400).json({ message: "Invalid client email format." });
        }
        const phoneRegex = /^\+?[0-9]{10,15}$/;
        if (clientPhone && !phoneRegex.test(clientPhone.trim())) {
            return res.status(400).json({ message: "Invalid client phone number format." });
        }

        // Hotel check-in/check-out time normalization (always 12 noon of check-in to 12 noon of check-out)
        if (booking.itemType === 'hotel') {
            if (checkIn) {
                checkIn = `${checkIn.split('T')[0]}T12:00`;
            }
            if (checkOut) {
                checkOut = `${checkOut.split('T')[0]}T12:00`;
            }
        }

        const dateChanged = (checkIn && checkIn !== booking.checkIn) || (checkOut && checkOut !== booking.checkOut);
        let finalPriceString = booking.totalPrice;
        let editedRoomCost = 0;

        if (dateChanged && checkIn && checkOut) {
            // Validate availability of the new dates
            const days = Math.ceil((new Date(checkOut).getTime() - new Date(checkIn).getTime()) / (1000 * 3600 * 24));
            const activeDays = days > 0 ? days : 1;

            if (booking.itemType === 'hotel') {
                const selectedTier = await Room.findById(booking.itemId);
                if (selectedTier) {
                    // Release original dates
                    const oldStartStr = booking.checkIn.split('T')[0];
                    const oldEndStr = booking.checkOut.split('T')[0];
                    let oldD = new Date(oldStartStr + 'T00:00:00.000Z');
                    const oldEndD = new Date(oldEndStr + 'T00:00:00.000Z');
                    while (oldD < oldEndD) {
                        const day = oldD.toISOString().split('T')[0];
                        const dayIndex = selectedTier.bookedDates.findIndex(b => b.date === day);
                        if (dayIndex > -1) {
                            selectedTier.bookedDates[dayIndex].count = Math.max(0, selectedTier.bookedDates[dayIndex].count - 1);
                        }
                        oldD.setUTCDate(oldD.getUTCDate() + 1);
                    }

                    // Block new dates
                    const newStartStr = checkIn.split('T')[0];
                    const newEndStr = checkOut.split('T')[0];
                    let newD = new Date(newStartStr + 'T00:00:00.000Z');
                    const newEndD = new Date(newEndStr + 'T00:00:00.000Z');
                    let requestedDates = [];
                    while (newD < newEndD) {
                        requestedDates.push(newD.toISOString().split('T')[0]);
                        newD.setUTCDate(newD.getUTCDate() + 1);
                    }

                    for (let day of requestedDates) {
                        const dayMatch = selectedTier.bookedDates.find(b => b.date === day);
                        const currentBookedCount = dayMatch ? dayMatch.count : 0;
                        if (currentBookedCount >= selectedTier.totalAllocated) {
                            return res.status(400).json({ message: `New dates unavailable: sold out on ${day}` });
                        }
                    }

                    for (let day of requestedDates) {
                        const dayIndex = selectedTier.bookedDates.findIndex(b => b.date === day);
                        if (dayIndex > -1) {
                            selectedTier.bookedDates[dayIndex].count += 1;
                        } else {
                            selectedTier.bookedDates.push({ date: day, count: 1 });
                        }
                    }
                    await selectedTier.save();

                    // Recalculate price
                    const rate = selectedTier.pricePerNight * (1 - (selectedTier.discountPercentage || 0) / 100);
                    const processingFeeDays = activeDays > 3 ? 2 : 1;
                    const baseRoomCost = rate * activeDays;
                    const processingFee = rate * processingFeeDays * 0.11;
                    finalPriceString = String(Math.round(baseRoomCost + processingFee));
                    editedRoomCost = Math.round(baseRoomCost);
                }
            } else if (booking.itemType === 'car') {
                const mongoose = require('mongoose');
                // Car hires are priced by offers, so new dates move the booking but keep the agreed price.
                if (mongoose.Types.ObjectId.isValid(booking.itemId) && !booking.isOffer) {
                    const selectedCar = await Car.findById(booking.itemId);
                    if (selectedCar) {
                        // Release original dates
                        const oldStartStr = booking.checkIn.split('T')[0];
                        const oldEndStr = booking.checkOut.split('T')[0];
                        let oldD = new Date(oldStartStr + 'T00:00:00.000Z');
                        const oldEndD = new Date(oldEndStr + 'T00:00:00.000Z');
                        while (oldD < oldEndD) {
                            const day = oldD.toISOString().split('T')[0];
                            const dayIndex = selectedCar.bookedDates.findIndex(b => b.date === day);
                            if (dayIndex > -1) {
                                selectedCar.bookedDates[dayIndex].count = Math.max(0, selectedCar.bookedDates[dayIndex].count - 1);
                            }
                            oldD.setUTCDate(oldD.getUTCDate() + 1);
                        }

                        // Block new dates
                        const newStartStr = checkIn.split('T')[0];
                        const newEndStr = checkOut.split('T')[0];
                        let newD = new Date(newStartStr + 'T00:00:00.000Z');
                        const newEndD = new Date(newEndStr + 'T00:00:00.000Z');
                        let requestedDates = [];
                        while (newD < newEndD) {
                            requestedDates.push(newD.toISOString().split('T')[0]);
                            newD.setUTCDate(newD.getUTCDate() + 1);
                        }

                        for (let day of requestedDates) {
                            const dayMatch = selectedCar.bookedDates ? selectedCar.bookedDates.find(b => b.date === day) : null;
                            const currentBookedCount = dayMatch ? dayMatch.count : 0;
                            if (currentBookedCount >= (selectedCar.totalAllocated || 1)) {
                                return res.status(400).json({ message: `New dates unavailable: vehicle fully booked on ${day}` });
                            }
                        }

                        if (!selectedCar.bookedDates) selectedCar.bookedDates = [];
                        for (let day of requestedDates) {
                            const dayIndex = selectedCar.bookedDates.findIndex(b => b.date === day);
                            if (dayIndex > -1) {
                                selectedCar.bookedDates[dayIndex].count += 1;
                            } else {
                                selectedCar.bookedDates.push({ date: day, count: 1 });
                            }
                        }
                        await selectedCar.save();

                        // Recalculate price
                        const baseRetail = selectedCar.retailPrice || selectedCar.price || 0;
                        const discount = selectedCar.discountPercentage || 0;
                        const discountedRate = Math.round(baseRetail * (1 - discount / 100));

                        const selectedTravelScope = booking.travelScope || 'Intra-City';

                        let dailyExtra = 0;
                        if (selectedTravelScope === 'Inter-State') dailyExtra += 35000;

                        finalPriceString = String(Math.round((discountedRate + dailyExtra) * activeDays));
                    }
                }
            }
        }

        // Apply edits
        if (clientName !== undefined) booking.clientName = clientName;
        if (clientEmail !== undefined) booking.clientEmail = clientEmail;
        if (clientPhone !== undefined) booking.clientPhone = clientPhone;
        if (deliveryAddress !== undefined) booking.deliveryAddress = deliveryAddress;
        if (guests !== undefined) booking.guests = Number(guests);
        if (checkIn && checkOut) {
            booking.checkIn = checkIn;
            booking.checkOut = checkOut;
        }
        booking.totalPrice = finalPriceString;
        
        // Recalculate escrow commission splits
        const gross = parseFloat(finalPriceString.replace(/[^0-9.-]+/g,"")) || 0;
        let commissionAmount = 0;
        let netPayout = 0;

        if (gross > 0) {
            if (booking.itemType === 'hotel') {
                const days = Math.ceil((new Date(booking.checkOut).getTime() - new Date(booking.checkIn).getTime()) / (1000 * 3600 * 24));
                const activeDays = days > 0 ? days : 1;
                // The hotel is paid the room price; Airgo keeps the processing fee (see stayPrice).
                const rate = activeDays >= 3 ? 0.15 : 0.11;
                netPayout = editedRoomCost > 0 ? Math.min(gross, editedRoomCost)
                    : booking.netPayout > 0 && !dateChanged ? Math.min(gross, booking.netPayout) : Math.round(gross / (1 + rate));
                commissionAmount = gross - netPayout;
            } else if (booking.itemType === 'car') {
                commissionAmount = Math.round(gross * 0.11);
                netPayout = gross - commissionAmount;
            }
        }
        booking.commissionAmount = commissionAmount;
        booking.netPayout = netPayout;

        await booking.save();
        broadcastBookingUpdate(req, booking);

        try {
            const logEntry = new AuditLog({
                actorId: authUser._id.toString(),
                actorEmail: authUser.email,
                actorName: authUser.name,
                actorRole: authUser.role,
                action: 'EDIT_BOOKING_DETAILS',
                bookingId: booking._id.toString(),
                details: {
                    old: oldDetails,
                    new: {
                        clientName: booking.clientName,
                        clientEmail: booking.clientEmail,
                        clientPhone: booking.clientPhone,
                        deliveryAddress: booking.deliveryAddress,
                        guests: booking.guests,
                        checkIn: booking.checkIn,
                        checkOut: booking.checkOut,
                        totalPrice: booking.totalPrice
                    }
                }
            });
            await logEntry.save();
        } catch (auditErr) {
            console.error("Failed to write audit log for booking edit:", auditErr.message);
        }

        res.status(200).json({ message: "Booking corrected successfully!", booking });
    } catch (error) {
        console.error("Error editing booking:", error);
        res.status(500).json({ message: "Server error editing booking." });
    }
});

// 🟢 6. GET: Download Invoice PDF
router.get('/:id/invoice', async (req, res) => {
    try {
        const booking = await Booking.findById(req.params.id);
        if (!booking) return res.status(404).json({ message: "Booking not found" });

        // Enforce invoice restriction: only available after payment has been confirmed
        const allowedStatuses = ['Paid', 'Paid - Escrow Secured', 'Paid Out', 'Approved for Disbursement', 'Confirmed', 'Completed'];
        if (!allowedStatuses.includes(booking.status)) {
            return res.status(403).send(`Invoice/receipt is not available for this booking status (status: ${booking.status}).`);
        }

        const doc = new PDFDocument({ margin: 50 });
        
        // Set HTTP headers for PDF download
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="Airgo_Invoice_${booking._id.toString().substring(0, 8)}.pdf"`);

        doc.pipe(res);
        generatePremiumPDF(booking, doc);
        doc.end();
    } catch (error) {
        console.error("Error streaming receipt:", error);
        res.status(500).send("Error streaming PDF receipt.");
    }
});

// 🟢 7. DELETE: Cancel Booking & Release Inventory Matrix slots
router.delete('/:id', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        const booking = await Booking.findById(req.params.id);
        if (!booking) return res.status(404).json({ message: "Booking not found" });

        // Security check: Only admin, booking owner, or the assigned driver/partner can cancel
        const isOwner = authUser._id.toString() === booking.userId;
        const isAdmin = ['admin', 'superadmin'].includes(authUser.role);
        const isDriver = booking.driverId && authUser._id.toString() === booking.driverId.toString();
        const isPartner = booking.partnerId && authUser._id.toString() === booking.partnerId.toString();
        
        if (!isAdmin && !isOwner && !isDriver && !isPartner) {
            return res.status(403).json({ message: "Forbidden. You do not have permission to cancel this booking." });
        }

        // Lock paid reservations check: If the booking status is Paid, it cannot be deleted or archived.
        const lockedStatuses = ['Paid', 'Paid - Escrow Secured', 'Paid Out', 'Approved for Disbursement', 'Completed'];
        if (lockedStatuses.includes(booking.status)) {
            return res.status(400).json({ message: "Security restriction: Paid bookings cannot be deleted or archived." });
        }

        await releaseInventory(booking);

        const oldStatus = booking.status;
        booking.status = 'Archived';
        await booking.save();

        try {
            const logEntry = new AuditLog({
                actorId: authUser._id.toString(),
                actorEmail: authUser.email,
                actorName: authUser.name,
                actorRole: authUser.role,
                action: 'ARCHIVE_BOOKING',
                bookingId: booking._id.toString(),
                details: {
                    oldStatus,
                    newStatus: 'Archived',
                    itemName: booking.itemName,
                    itemType: booking.itemType,
                    clientName: booking.clientName,
                    clientEmail: booking.clientEmail
                }
            });
            await logEntry.save();
        } catch (auditErr) {
            console.error("Failed to write audit log for booking archiving:", auditErr.message);
        }

        // Broadcast cancellation across all channels (client, driver, partner)
        const io = req.app.get('io') || ioInstance;
        if (io) {
            io.to(`booking_${booking._id}`).emit('booking_cancelled', { bookingId: booking._id.toString(), status: 'Cancelled' });
            io.to(`booking_${booking._id}`).emit('booking_updated', booking);

            if (booking.userId) {
                io.to(booking.userId).emit('booking_cancelled', { bookingId: booking._id.toString(), status: 'Cancelled' });
                io.to(booking.userId).emit('booking_updated', booking);
            }

            if (booking.driverId) {
                io.to(booking.driverId).emit('booking_cancelled', { bookingId: booking._id.toString(), status: 'Cancelled' });
                io.to(booking.driverId).emit('booking_updated', booking);
            }

            if (booking.partnerId) {
                io.to(`partner_${booking.partnerId}`).emit('booking_cancelled', { bookingId: booking._id.toString(), status: 'Cancelled' });
                io.to(`partner_${booking.partnerId}`).emit('booking_updated', booking);
            }

            io.to('drivers_room').emit('booking_cancelled', { bookingId: booking._id.toString() });
            io.emit('booking_cancelled', { bookingId: booking._id.toString(), status: 'Cancelled' });
        }

        const { sendPushNotification } = require('../../../utils/firebase');
        if (isDriver && booking.userId) {
            sendPushNotification(
                booking.userId,
                "Ride Cancelled ❌",
                `Your driver has cancelled the ride request for ${booking.itemName}.`,
                { type: 'booking_cancelled', bookingId: booking._id.toString(), targetApp: 'client' }
            );
        } else if (booking.driverId) {
            sendPushNotification(
                booking.driverId,
                "Ride Cancelled ❌",
                `The ride request for ${booking.itemName} was cancelled.`,
                { type: 'booking_cancelled', bookingId: booking._id.toString(), click_action: '/driver', targetApp: 'vehicle' }
            );
        } else if (booking.itemType === 'car' && !booking.rideRequestId && booking.partnerId && String(booking.partnerId) !== String(authUser?._id)) {
            sendPushNotification(
                booking.partnerId,
                "Hire Cancelled ❌",
                `The customer cancelled the hire request for ${booking.itemName}.`,
                { type: 'booking_cancelled', bookingId: booking._id.toString(), click_action: '/car-hire', targetApp: 'vehicle' }
            );
        }

        res.status(200).json({ message: "Booking archived and inventory released successfully!" });
    } catch (error) {
        console.error("Error cancelling booking:", error);
        res.status(500).json({ message: "Server error cancelling booking." });
    }
});

router.confirmBookingPayment = confirmBookingPayment;

// ✉️ RESEND BOOKING EMAILS
router.post('/:id/resend-email', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser) {
            return res.status(401).json({ message: "Unauthorized. Token missing or invalid." });
        }

        const booking = await Booking.findById(req.params.id);
        if (!booking) {
            return res.status(404).json({ message: "Booking not found" });
        }

        // Authorization check: Only admin, the client themselves, or the partner/driver of the booking can resend
        const isClient = authUser._id.toString() === booking.userId;
        const isPartner = authUser._id.toString() === booking.partnerId || authUser._id.toString() === booking.driverId;
        const isAdmin = ['admin', 'superadmin'].includes(authUser.role);

        if (!isClient && !isPartner && !isAdmin) {
            return res.status(403).json({ message: "Forbidden. You are not authorized to resend emails for this booking." });
        }

        // Check status and dispatch appropriate emails
        if (['Paid', 'Paid - Escrow Secured', 'Paid Out', 'Approved for Disbursement', 'Confirmed', 'Completed'].includes(booking.status)) {
            // Resend invoice to client
            await sendInvoiceToClient(booking);
            // Resend notification to partner
            await notifyPartnerOfBooking(booking);
            
            // If it is a car booking, also notify drivers
            if (booking.itemType === 'car') {
                if (typeof notifyDriversOfRequest === 'function') {
                    await notifyDriversOfRequest(booking);
                }
            }
            
            return res.status(200).json({ message: "Confirmation emails resent successfully to client and partner." });
        } else if (booking.status === 'Pending Escrow' || booking.status === 'Accepted') {
            // Resend pending escrow email to client
            if (booking.clientEmail) {
                const targetEmail = booking.clientEmail;
                if (targetEmail.toLowerCase().trim() !== 'client@airgo.ng') {
                    const mailOptions = {
                        from: '"Airgo Concierge" <no-reply@airgo.ng>',
                        to: targetEmail,
                        subject: `Airgo Reservation Received: ${booking.itemName} (Resent)`,
                        text: `Hello ${booking.clientName || 'Guest'},\n\nYour reservation for ${booking.itemName} has been successfully created and is awaiting escrow payment.\n\nPlease sign in to your dashboard at https://airgo.ng/dashboard to complete the payment.\n\nThank you for choosing Airgo.`,
                        html: `<h3>Hello ${booking.clientName || 'Guest'},</h3><p>Your reservation for <strong>${booking.itemName}</strong> has been successfully created and is awaiting escrow payment.</p><p>Please <a href="https://airgo.ng/dashboard">sign in to your dashboard</a> to complete the payment.</p><p>Thank you for choosing Airgo.</p>`
                    };

                    if (process.env.RESEND_API_KEY) {
                        const axios = require('axios');
                        await axios.post('https://api.resend.com/emails', {
                            from: process.env.RESEND_FROM_EMAIL || mailOptions.from,
                            to: mailOptions.to,
                            subject: mailOptions.subject,
                            html: mailOptions.html,
                            text: mailOptions.text
                        }, {
                            headers: {
                                'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
                                'Content-Type': 'application/json'
                            }
                        });
                    } else {
                        await transporter.sendMail(mailOptions);
                    }
                }
            }
            return res.status(200).json({ message: "Pending escrow email resent successfully to client." });
        } else {
            return res.status(400).json({ message: "Cannot resend email for booking with current status." });
        }
    } catch (error) {
        console.error("Resend email route error:", error);
        res.status(500).json({ message: "Failed to resend email.", error: error.message });
    }
});

router.setIo = (io) => {
    ioInstance = io;
};

router.confirmBookingPayment = confirmBookingPayment;
router.refundUnexpectedPayment = refundUnexpectedPayment;
// 🟢 Admin: Get all Trip Payments
router.get('/trip-payments/all', async (req, res) => {
    try {
        const authUser = await getAuthUser(req);
        if (!authUser || authUser.role !== 'admin') {
            return res.status(403).json({ message: "Forbidden. Admin access required." });
        }
        const payments = await TripPayment.find().populate('tripId clientId driverId').sort({ createdAt: -1 });
        res.status(200).json(payments);
    } catch (error) {
        console.error("Error fetching trip payments:", error);
        res.status(500).json({ message: "Server error fetching trip payments" });
    }
});

// GET: Fetch a specific booking by ID (Must be at the end to avoid shadowing other routes like /trip-payments/all or /:id/invoice)
router.get('/:id', async (req, res) => {
    try {
        const booking = await Booking.findById(req.params.id);
        if (!booking) {
            return res.status(404).json({ message: "Booking not found" });
        }
        if (!await bookingAccess(req, booking)) {
            return res.status(403).json({ message: "Forbidden." });
        }
        res.json(booking);
    } catch (err) {
        console.error("Error fetching booking by ID:", err);
        res.status(500).json({ message: "Server error fetching booking" });
    }
});

// Exposed for the negotiation tests in test/securityFixes.test.js.
router.applyOfferChange = applyOfferChange;
router.releaseInventory = releaseInventory;
module.exports = router;
