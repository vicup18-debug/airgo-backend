const express = require('express');
const router = express.Router();
const axios = require('axios');
const nodemailer = require('nodemailer');
const PDFDocument = require('pdfkit');
const Booking = require('../models/booking'); // Ensure capital 'B' to match your model filename

// 🟢 MOCK EMAIL TRANSPORT (Replace user/pass with your real Airgo SMTP details)
const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: process.env.EMAIL_USER || 'airgotravelandtour@gmail.com',
        pass: process.env.EMAIL_PASS || 'your-app-password-here'
    }
});

// 🟢 1. GET ALL BOOKINGS (For Superadmin Dashboard)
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

// 🟢 3. POST: Create Booking, Handle Escrow, & Send PDF Invoice
router.post('/', async (req, res) => {
    try {
        // We use the unified names matching your frontend payload and unified schema
        const { userId, itemId, itemName, itemType, partnerId, checkIn, checkOut, guests, totalPrice } = req.body;

        // Strip commas and strings from the incoming price to do math
        const numericPrice = typeof totalPrice === 'string'
            ? parseInt(totalPrice.replace(/[^0-9]/g, ''))
            : totalPrice;

        // 🟢 SAVE TO DATABASE (Escrow Hold is True by default in Schema)
        const newBooking = new Booking({
            userId,
            itemId,
            itemName,
            itemType,
            partnerId,
            checkIn,
            checkOut,
            guests,
            totalPrice: totalPrice, // Save string format for display
            status: 'Pending Escrow'
        });

        const savedBooking = await newBooking.save();

        // --- OPTIONAL: EMAIL DISPATCH LOGIC ---
        // I have wrapped the email logic in a try/catch so if you haven't set up your 
        // real Gmail App Password yet, the booking will still save without crashing the server.
        try {
            const doc = new PDFDocument({ margin: 50 });
            let buffers = [];
            doc.on('data', buffers.push.bind(buffers));

            // Build PDF Design
            doc.fontSize(25).fillColor('#004A99').text('Airgo.ng', { align: 'center' });
            doc.fontSize(12).fillColor('#718096').text('Official VAT Invoice & Itinerary', { align: 'center' }).moveDown(2);

            doc.fillColor('#1A202C').fontSize(14).text(`Booking Reference: ${savedBooking._id}`);
            doc.fontSize(12).text(`Property/Asset: ${itemName} (${itemType.toUpperCase()})`);
            doc.text(`Dates: ${checkIn} to ${checkOut}`);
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

                // Note: We need a way to pass the user's real email from the frontend for this to work perfectly.
                // For now, it will attempt to send to your default Airgo email.
                const mailOptions = {
                    from: '"Airgo Transport" <no-reply@airgo.ng>',
                    to: process.env.EMAIL_USER || 'airgotravelandtour@gmail.com',
                    subject: `Airgo Booking Confirmed: ${itemName}`,
                    text: `Your reservation for ${itemName} is secured in escrow. Find your invoice attached.`,
                    attachments: [{ filename: `Airgo_Invoice_${savedBooking._id}.pdf`, content: pdfData }]
                };

                await transporter.sendMail(mailOptions);
            });
        } catch (emailError) {
            console.log("Booking saved, but PDF/Email failed (likely missing SMTP credentials).", emailError.message);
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

module.exports = router;