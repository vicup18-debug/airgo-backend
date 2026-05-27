const express = require('express');
const router = express.Router();
const nodemailer = require('nodemailer');
const PDFDocument = require('pdfkit');
const Booking = require('../models/booking');
const Room = require('../models/room'); // 🟢 REQUIRED FOR INVENTORY CHECK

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

// 🟢 1. GET ALL BOOKINGS
router.get('/', async (req, res) => {
    try {
        const bookings = await Booking.find().sort({ createdAt: -1 });
        res.status(200).json(bookings);
    } catch (error) {
        res.status(500).json({ message: "Error fetching all bookings" });
    }
});

// 🟢 2. GET BOOKINGS FOR SPECIFIC CLIENT/PARTNER
router.get('/user/:userId', async (req, res) => {
    try {
        const bookings = await Booking.find({ userId: req.params.userId }).sort({ createdAt: -1 });
        res.status(200).json(bookings);
    } catch (error) {
        res.status(500).json({ message: "Error fetching user bookings" });
    }
});

// 🟢 3. POST: Create Booking, Check Inventory, Handle Escrow, & Send PDF
router.post('/', async (req, res) => {
    try {
        // 🟢 Merged Payload (Includes new contact details)
        const {
            userId, itemId, itemName, itemType, partnerId,
            checkIn, checkOut, guests, totalPrice, status,
            clientName, clientEmail, clientPhone, deliveryAddress
        } = req.body;

        // 🛡️ DYNAMIC INVENTORY ENGINE (Prevents Hotel Overbooking)
        if (itemType === 'hotel') {
            const selectedTier = await Room.findById(itemId);
            if (!selectedTier) return res.status(404).json({ message: "Room type invalid." });

            let d = new Date(checkIn);
            const endD = new Date(checkOut);
            let requestedDates = [];

            while (d < endD) {
                requestedDates.push(d.toISOString().split('T')[0]);
                d.setDate(d.getDate() + 1);
            }

            // ATOMIC CHECK: Verify room allocation state day-by-day
            for (let day of requestedDates) {
                const dayMatch = selectedTier.bookedDates.find(b => b.date === day);
                const currentBookedCount = dayMatch ? dayMatch.count : 0;

                if (currentBookedCount >= selectedTier.totalAllocated) {
                    return res.status(400).json({
                        message: `Overbooking alert: The ${selectedTier.name} is completely sold out on ${day}.`
                    });
                }
            }

            // UPDATE MATRIX: Increment the daily tracking!
            for (let day of requestedDates) {
                const dayIndex = selectedTier.bookedDates.findIndex(b => b.date === day);
                if (dayIndex > -1) {
                    selectedTier.bookedDates[dayIndex].count += 1;
                } else {
                    selectedTier.bookedDates.push({ date: day, count: 1 });
                }
            }
            await selectedTier.save();
        }

        // 🟢 SAVE TO DATABASE (With Contact Info!)
        const newBooking = new Booking({
            userId, itemId, itemName, itemType, partnerId,
            checkIn, checkOut, guests, totalPrice,
            status: status || 'Pending Escrow',
            clientName, clientEmail, clientPhone, deliveryAddress
        });

        const savedBooking = await newBooking.save();

        // 🟢 PDF GENERATION & EMAIL DISPATCH
        try {
            const numericPrice = typeof totalPrice === 'string'
                ? parseInt(totalPrice.replace(/[^0-9]/g, ''))
                : totalPrice;

            const doc = new PDFDocument({ margin: 50 });
            let buffers = [];
            doc.on('data', buffers.push.bind(buffers));

            // Build PDF Design
            doc.fontSize(25).fillColor('#004A99').text('Airgo.ng', { align: 'center' });
            doc.fontSize(12).fillColor('#718096').text('Official VAT Invoice & Itinerary', { align: 'center' }).moveDown(2);

            doc.fillColor('#1A202C').fontSize(14).text(`Booking Reference: ${savedBooking._id}`);
            doc.fontSize(12).text(`Client Name: ${clientName || 'Valued Guest'}`);
            doc.text(`Property/Asset: ${itemName} (${itemType.toUpperCase()})`);
            doc.text(`Dates: ${new Date(checkIn).toLocaleDateString()} to ${new Date(checkOut).toLocaleDateString()}`);
            doc.moveDown();

            doc.fontSize(16).fillColor('#004A99').text(`Total Escrow: NGN ${totalPrice}`);
            doc.moveDown();

            // Refund Policy
            const refundAmount = numericPrice * 0.7;
            doc.fontSize(10).fillColor('#D97706').text('Airgo Escrow Protection Policy:');
            doc.fillColor('#718096').text(`Your funds are held securely. Cancellations within policy are eligible for a 70% refund (NGN ${refundAmount.toLocaleString()}).`);
            doc.end();

            doc.on('end', async () => {
                const pdfData = Buffer.concat(buffers);

                // 🟢 FIXED: Now sends directly to the client's email provided at checkout!
                const targetEmail = clientEmail || process.env.EMAIL_USER || 'vicup18@gmail.com';

                const mailOptions = {
                    from: '"Airgo Concierge" <no-reply@airgo.ng>',
                    to: targetEmail,
                    subject: `Airgo Booking Confirmed: ${itemName}`,
                    text: `Hello ${clientName || 'Guest'},\n\nYour reservation for ${itemName} is secured in escrow. Find your official itinerary and invoice attached.\n\nThank you for choosing Airgo.`,
                    attachments: [{ filename: `Airgo_Invoice_${savedBooking._id.toString().substring(0, 8)}.pdf`, content: pdfData }]
                };

                // 🟢 RESEND HTTPS API BYPASS (Bypasses Render/Hosting SMTP port blocks)
                if (process.env.RESEND_API_KEY) {
                    try {
                        const axios = require('axios');
                        console.log("🔄 Sending booking email via Resend HTTPS API...");
                        await axios.post('https://api.resend.com/emails', {
                            from: process.env.RESEND_FROM_EMAIL || mailOptions.from || '"Airgo Concierge" <no-reply@airgo.ng>',
                            to: mailOptions.to,
                            subject: mailOptions.subject,
                            text: mailOptions.text,
                            attachments: [{
                                filename: `Airgo_Invoice_${savedBooking._id.toString().substring(0, 8)}.pdf`,
                                content: pdfData.toString('base64')
                            }]
                        }, {
                            headers: {
                                'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
                                'Content-Type': 'application/json'
                            }
                        });
                        console.log("✅ Booking email sent via Resend API");
                        return;
                    } catch (apiError) {
                        console.log("❌ Resend Booking Email Error:", apiError.response?.data || apiError.message);
                    }
                }

                await transporter.sendMail(mailOptions);
            });
        } catch (emailError) {
            console.log("Booking saved, but PDF/Email failed.", emailError.message);
        }

        // 🟢 RESPOND TO FRONTEND IMMEDIATELY
        res.status(201).json({
            success: true,
            message: 'Booking confirmed, funds in escrow.',
            bookingId: savedBooking._id
        });

    } catch (error) {
        console.error('Booking Error:', error);
        res.status(500).json({ error: 'Server error processing booking' });
    }
});

// 🟢 4. PUT: Update Booking Status (e.g. Disburse/Paid Out)
router.put('/:id/status', async (req, res) => {
    try {
        const { status, paymentReference } = req.body;
        const updateFields = { status };
        if (paymentReference) {
            updateFields.paymentReference = paymentReference;
        }
        const updatedBooking = await Booking.findByIdAndUpdate(
            req.params.id,
            updateFields,
            { new: true }
        );
        if (!updatedBooking) {
            return res.status(404).json({ message: "Booking not found" });
        }
        res.status(200).json(updatedBooking);
    } catch (error) {
        console.error("Error updating booking status:", error);
        res.status(500).json({ message: "Server error updating status" });
    }
});

module.exports = router;