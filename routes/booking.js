const express = require('express');
const router = express.Router();
const axios = require('axios');
const nodemailer = require('nodemailer');
const PDFDocument = require('pdfkit');
const Booking = require('../models/booking');

// 🟢 MOCK EMAIL TRANSPORT (Replace user/pass with your real Airgo SMTP details)
const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: process.env.EMAIL_USER || 'airgotravelandtour@gmail.com',
        pass: process.env.EMAIL_PASS || 'your-app-password-here'
    }
});

// 🟢 POST: Create Booking, Verify Payment, & Send Invoice
router.post('/confirm', async (req, res) => {
    try {
        const { guestName, guestEmail, hotelId, hotelName, roomId, nights, totalPaid, paymentReference } = req.body;

        // 1. (Optional) Verify transaction with Paystack API before proceeding
        // const paystackRes = await axios.get(`https://api.paystack.co/transaction/verify/${paymentReference}`, {
        //     headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` }
        // });
        // if (paystackRes.data.data.status !== 'success') return res.status(400).json({ error: 'Payment verification failed' });

        // 2. Calculate the 70% Refund Policy Amount
        const refundAmount = totalPaid * 0.7;

        // 3. Save to Database (Funds go into Escrow Hold automatically)
        const newBooking = new Booking({
            guestName,
            guestEmail,
            hotelId,
            hotelName,
            roomId,
            nights,
            totalPaid,
            refundAmount,
            paymentReference,
            escrowHold: true,
            paymentStatus: 'Paid'
        });

        const savedBooking = await newBooking.save();

        // 4. Generate PDF Invoice in Memory
        const doc = new PDFDocument({ margin: 50 });
        let buffers = [];
        doc.on('data', buffers.push.bind(buffers));

        // Build the PDF Design
        doc.fontSize(25).fillColor('#004A99').text('Airgo.ng', { align: 'center' });
        doc.fontSize(12).fillColor('#718096').text('Official VAT Invoice & Itinerary', { align: 'center' }).moveDown(2);

        doc.fillColor('#1A202C').fontSize(14).text(`Booking Reference: ${savedBooking._id}`);
        doc.fontSize(12).text(`Guest Name: ${guestName}`);
        doc.text(`Hotel: ${hotelName}`);
        doc.text(`Nights: ${nights}`);
        doc.moveDown();

        doc.fontSize(16).fillColor('#004A99').text(`Total Paid: NGN ${totalPaid.toLocaleString()}`);
        doc.moveDown();

        // Inject the QA Refund Policy into the PDF
        doc.fontSize(10).fillColor('#D97706').text('Airgo Escrow Protection Policy:');
        doc.fillColor('#718096').text(`Your funds are held securely by Airgo.ng. Valid cancellations within the timeframe are eligible for a 70% refund (NGN ${refundAmount.toLocaleString()}).`);

        doc.end();

        // Wait for PDF to finish generating
        doc.on('end', async () => {
            const pdfData = Buffer.concat(buffers);

            // 5. Send the Email with the PDF attached
            const mailOptions = {
                from: '"Airgo Travel & Tours" <no-reply@airgo.ng>',
                to: guestEmail,
                subject: `Booking Confirmed: ${hotelName}`,
                text: `Hello ${guestName},\n\nYour stay at ${hotelName} is confirmed. Please find your official invoice attached.\n\nThank you for choosing Airgo.ng!`,
                attachments: [
                    {
                        filename: `Airgo_Invoice_${savedBooking._id}.pdf`,
                        content: pdfData
                    }
                ]
            };

            await transporter.sendMail(mailOptions);

            // 6. Respond to Frontend
            res.status(200).json({
                success: true,
                message: 'Booking confirmed, funds in escrow, invoice sent.',
                bookingId: savedBooking._id
            });
        });

    } catch (error) {
        console.error('Booking Error:', error);
        res.status(500).json({ error: 'Server error processing booking' });
    }
});

module.exports = router;