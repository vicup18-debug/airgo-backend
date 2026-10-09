const cron = require('node-cron');
const Booking = require('../models/booking');

// Payouts are never sent automatically. When a customer releases funds (or a stay or car hire ends),
// the booking becomes "Completed & Awaiting Disbursement" and waits in the admin Escrow Ledger until
// an admin approves it with their disbursement PIN. This job only reports how many are waiting.
const startPayoutCron = () => {
    cron.schedule('0 * * * *', async () => {
        try {
            const waiting = await Booking.countDocuments({ status: { $in: ['Completed & Awaiting Disbursement', 'Approved for Disbursement'] } });
            if (waiting) console.log(`[PayoutCron] ${waiting} payout(s) waiting for admin approval in the Escrow Ledger.`);
        } catch (error) {
            console.error('[PayoutCron] Could not count waiting payouts:', error.message);
        }
    });

    console.log('[PayoutCron] Payouts need admin approval; reminder runs hourly.');
};

module.exports = startPayoutCron;
