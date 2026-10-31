const cron = require('node-cron');
const FlightOrder = require('../models/flightOrder');
const FlightPriceAlert = require('../models/flightPriceAlert');
const flights = require('../services/flights');

// Flight housekeeping:
//  - every 5 minutes: release unpaid holds that ran out (a late payment is still ticketed or refunded)
//  - every 15 minutes: "check-in is open" and "book your ride to the airport" reminders
//  - every 6 hours: price-drop alerts
const GRACE_MS = 10 * 60000;

async function expireHolds(now = new Date()) {
    const due = await FlightOrder.find({ status: 'awaiting_payment', holdExpiresAt: { $lt: new Date(now.getTime() - GRACE_MS) } }).limit(50);
    for (const order of due) {
        try { await flights.expireOrder(order); } catch (error) { console.error(`[FlightCron] Could not expire ${order.ref}:`, error.message); }
    }
    // Paid but stuck in "ticketing" (server restarted mid-way): try the airline again.
    const stuck = await FlightOrder.find({ status: 'ticketing', updatedAt: { $lt: new Date(now.getTime() - 5 * 60000) } }).limit(10);
    for (const order of stuck) {
        try { await flights.issueTickets(order); } catch (error) { console.error(`[FlightCron] Retry ticketing ${order.ref}:`, error.message); }
    }
    return due.length;
}

async function sendReminders(now = new Date()) {
    let sent = 0;
    const checkIn = await FlightOrder.find({
        status: 'ticketed', 'reminders.checkIn': { $exists: false },
        firstDepartureAt: { $gt: new Date(now.getTime() + 3 * 3600000), $lte: new Date(now.getTime() + 24 * 3600000) }
    }).limit(100);
    for (const order of checkIn) {
        const claimed = await FlightOrder.updateOne({ _id: order._id, 'reminders.checkIn': { $exists: false } }, { $set: { 'reminders.checkIn': now } });
        if (!claimed.modifiedCount) continue;
        await flights.notify(order, 'Check-in is open', `Check in for ${flights.routeText(order)} now and get your boarding pass in the Airgo app.`);
        sent += 1;
    }
    const ride = await FlightOrder.find({
        status: 'ticketed', rideReminder: true, 'reminders.ride': { $exists: false },
        firstDepartureAt: { $gt: new Date(now.getTime() + 2 * 3600000), $lte: new Date(now.getTime() + 4.5 * 3600000) }
    }).limit(100);
    for (const order of ride) {
        const claimed = await FlightOrder.updateOne({ _id: order._id, 'reminders.ride': { $exists: false } }, { $set: { 'reminders.ride': now } });
        if (!claimed.modifiedCount) continue;
        const airport = order.offer.slices[0].from;
        await flights.notify(order, 'Time to head to the airport', `Book an Airgo ride to ${airport} now so you arrive in good time for your flight.`);
        sent += 1;
    }
    return sent;
}

async function checkPriceAlerts(now = new Date()) {
    const today = flights.todayLagos(now);
    const alerts = await FlightPriceAlert.find({ active: true }).sort({ lastCheckedAt: 1 }).limit(200);
    let notified = 0;
    for (const alert of alerts) {
        try {
            if (alert.slices[0].date < today) { alert.active = false; await alert.save(); continue; }
            const search = { slices: alert.slices.map(s => ({ from: s.from, to: s.to, date: s.date })), passengers: alert.passengers, cabin: alert.cabin };
            const result = await flights.searchFlights(search, { today, strip: false });
            const price = result.lowest || 0;
            const dropped = price && alert.lastPrice && price <= alert.lastPrice * 0.97;
            if (dropped && (!alert.lastNotifiedAt || now - alert.lastNotifiedAt > 12 * 3600000)) {
                const { sendPushNotification } = require('../utils/firebase');
                const route = `${search.slices[0].from} → ${search.slices[0].to}`;
                await sendPushNotification(alert.userId, `Price drop: ${route}`,
                    `Now from ₦${price.toLocaleString('en-NG')} (was ₦${alert.lastPrice.toLocaleString('en-NG')}). Prices can change any time.`,
                    { type: 'flight_price_alert', alertId: String(alert._id), targetApp: 'client', click_action: '/flights' }).catch(() => undefined);
                alert.lastNotifiedAt = now;
                notified += 1;
            }
            if (price) {
                alert.lastPrice = price;
                alert.lowestSeen = alert.lowestSeen ? Math.min(alert.lowestSeen, price) : price;
            }
            alert.lastCheckedAt = now;
            await alert.save();
        } catch (error) {
            console.error(`[FlightCron] Price alert ${alert._id}:`, error.message);
        }
    }
    return notified;
}

function startFlightCron() {
    cron.schedule('*/5 * * * *', () => { expireHolds().catch(error => console.error('[FlightCron] holds:', error.message)); });
    cron.schedule('*/15 * * * *', () => { sendReminders().catch(error => console.error('[FlightCron] reminders:', error.message)); });
    cron.schedule('20 */6 * * *', () => { checkPriceAlerts().catch(error => console.error('[FlightCron] alerts:', error.message)); });
    console.log('[FlightCron] Flight holds, reminders and price alerts scheduled.');
}

module.exports = { startFlightCron, expireHolds, sendReminders, checkPriceAlerts };
