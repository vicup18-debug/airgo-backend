# Flights

Flight search and booking for the customer app and airgo.ng.

## How it fits together

- `services/flights/index.js`: search, prices (Airgo's service fee is added to every fare), booking, payment through Paystack, ticketing, cancellation and refunds, check-in, and customer requests.
- `services/flights/testSupplier.js`: the built-in **test supplier**. It invents a realistic, repeatable timetable and fares for Nigerian domestic and international routes. It never issues real tickets.
- `services/flights/catalog.js`: airports and airlines, used for airport search and to tell domestic trips from international ones.
- `models/flightOrder.js`, `models/flightSettings.js`, `models/flightPriceAlert.js`: the data.
- `modules/flights/routes/flights.js` serves `/api/flights` (search is public; bookings need a signed-in customer). `modules/flights/routes/admin.js` serves `/api/admin/flights` (superadmin only).
- `cron/flightCron.js` releases unpaid holds, retries stuck tickets, sends check-in and ride reminders, and sends price-drop alerts.
- The Paystack webhook in `server.js` confirms flight payments (`metadata.purpose = 'flight-order'`) and refund updates.

## Safety while on the test supplier

While `FLIGHT_SUPPLIER` is `test` (the default), booking only works when `PAYSTACK_SECRET_KEY` is a **test** key (`sk_test_…`). With a live key, customers can search and compare fares, but booking shows "Flight booking opens soon". That way nobody pays real money for a test ticket.

To try a test booking end to end, use Paystack test keys. A traveller with the surname `FAILTICKET` makes the test airline refuse the ticket, so you can see the automatic refund.

## Connecting a real supplier

1. Add `services/flights/<name>Supplier.js` with the same functions as the test supplier: `search`, `getOffer`, `lowestFares` (optional), `seatMaps`, `bagOptions`, `createOrder`, `issueTickets`, `cancelOrder` and `checkIn`. They return the same shapes, so the apps and admin pages don't change.
2. Register it in `SUPPLIERS` in `services/flights/index.js`.
3. Set `FLIGHT_SUPPLIER=<name>` plus the supplier's keys on Render. Never put keys in the code.
4. Keep the supplier's prepaid wallet funded: Airgo collects from the customer through Paystack, then the supplier debits its wallet when it issues the ticket.

## Money

- Prices shown to customers include taxes and Airgo's flat **service fee**: one fee per ticketed traveller (infants on a lap pay none). The admin sets the fee for domestic and international trips under Admin → Flights.
- **Trip protection** stays off until there is an insurance partner. To switch it on, the admin also has to add the insurer's terms link.
- On cancellation, the customer gets back the fare minus the airline's fee for their fare type. Seats, bags, protection and Airgo's fee are not refunded. If the airline can't issue the ticket, the full payment is refunded automatically.
