const cron = require('node-cron');
const axios = require('axios');
const TripPayment = require('../models/tripPayment');
const Booking = require('../models/booking');
const User = require('../models/user');

const startPayoutCron = () => {
    // Run every 5 minutes
    cron.schedule('*/5 * * * *', async () => {
        try {
            console.log('[PayoutCron] Running check for eligible payouts...');
            
            // 1 hour ago
            const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
            
            // Find eligible payouts
            const eligiblePayouts = await TripPayment.find({
                payoutStatus: 'pending',
                paymentStatus: 'held',
                tripEndedAt: { $lte: oneHourAgo }
            }).populate('driverId');
            
            if (eligiblePayouts.length === 0) {
                return;
            }

            console.log(`[PayoutCron] Found ${eligiblePayouts.length} eligible payout(s). Checking Paystack balance...`);
            
            // Check float balance before attempting (optional but recommended)
            let hasSufficientBalance = true;
            try {
                const balanceRes = await axios.get('https://api.paystack.co/balance', {
                    headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` }
                });
                const balance = balanceRes.data.data[0].balance; // Balance is in kobo
                const totalNeeded = eligiblePayouts.reduce((sum, p) => sum + (p.driverPayoutAmount * 100), 0);
                
                if (balance < totalNeeded) {
                    console.error(`[PayoutCron] CRITICAL: Insufficient Paystack balance. Need ${totalNeeded/100} NGN, have ${balance/100} NGN.`);
                    hasSufficientBalance = false;
                    // We might not fail all of them, but skipping to be safe.
                    return;
                }
            } catch (err) {
                console.error('[PayoutCron] Failed to check balance:', err.message);
                // We proceed anyway if balance check fails, Paystack will just reject the transfer if it's too low.
            }

            // Process payouts
            for (const payment of eligiblePayouts) {
                try {
                    const driver = payment.driverId;
                    if (!driver || !driver.paystack_recipient_code) {
                        console.error(`[PayoutCron] Driver ${driver ? driver._id : 'Unknown'} has no paystack_recipient_code.`);
                        continue;
                    }

                    // Create transfer
                    const transferRes = await axios.post('https://api.paystack.co/transfer', {
                        source: 'balance',
                        amount: Math.round(payment.driverPayoutAmount * 100), // in kobo
                        reference: payment.idempotencyKey,
                        recipient: driver.paystack_recipient_code,
                        reason: `Payout for Trip ${payment.tripId}`
                    }, {
                        headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` }
                    });

                    // Update payment record
                    payment.payoutStatus = 'processing';
                    payment.paystackTransferCode = transferRes.data.data.transfer_code;
                    payment.paystackTransferReference = transferRes.data.data.reference;
                    await payment.save();

                    console.log(`[PayoutCron] Successfully initiated payout for TripPayment ${payment._id}`);
                } catch (transferErr) {
                    console.error(`[PayoutCron] Failed to initiate transfer for TripPayment ${payment._id}:`, transferErr.response?.data || transferErr.message);
                    
                    // If it failed synchronously (e.g. invalid recipient), mark as failed so it can be retried manually
                    payment.payoutStatus = 'failed';
                    await payment.save();
                }
            }
        } catch (error) {
            console.error('[PayoutCron] General error running cron:', error);
        }
    });
    
    console.log('[PayoutCron] Scheduled to run every 5 minutes.');
};

module.exports = startPayoutCron;
