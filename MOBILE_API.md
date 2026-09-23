# Client mobile API

Base path: `/api`. These endpoints are owned by `modules/client`, except property catalogue reads (`/hotels`) supplied by `modules/property-management`. Public URLs did not change during modularization. JSON requests and responses use the backend's existing conventions.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/home` | Featured approved stays and popular cities |
| GET | `/destinations/suggest?q=Abu` | City and stay suggestions |
| GET | `/destinations/popular` | Popular cities with stay counts and starting rates |
| GET | `/stays/search?destination=Abuja&checkIn=2026-12-01&checkOut=2026-12-04&rooms=1&type=Hotels&refundable=true&sort=price` | Date-aware stays, filters, prices, count |
| GET | `/hotels/:id?checkIn=2026-12-01&checkOut=2026-12-04&rooms=1` | Approved hotel details, photos, approved rooms, availability and room totals |
| POST | `/bookings/quote` | Server price and availability for `{roomId, checkIn, checkOut, rooms}` |
| POST | `/phone/send-code` | Start SMS verification for `{phone}` |
| POST | `/phone/verify-code` | Verify `{phone, code}` and return `verificationToken` |
| POST | `/bookings` | Create a pending booking; supply `phoneVerificationToken` to receive a scoped `bookingToken` |
| POST | `/payments/initialize` | Initialize Paystack Checkout for `{bookingId, method}` |
| GET | `/payments/:reference/status` | Verify Paystack payment and update the booking |
| GET | `/bookings/:id/cancellation-quote` | Server refund eligibility and amount |
| POST | `/bookings/:id/cancel` | Cancel a paid eligible booking and initiate a 70% Paystack refund |
| GET | `/bookings/:id/refund-status` | Current refund state |

The checkout order is: search, hotel details, quote, send and verify phone code, create booking, initialize Paystack, open the returned `authorizationUrl`, and poll payment status before showing confirmation. Send the `bookingToken` as a bearer token on payment and cancellation calls, or use the existing login token. The booking token grants access only to its booking.

Paystack returns amounts in kobo. The quote returns naira values. The backend currently charges an 11% processing fee on one discounted nightly rate for up to three nights, or two rates for longer stays. The mobile app's demonstration 1.5% fee and fixed room totals must be replaced with the quote response before it is connected.

Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_VERIFY_SERVICE_SID` to enable SMS verification. The phone routes return 503 until configured. Set `PAYSTACK_SECRET_KEY` and configure Paystack's webhook URL as `/api/payments/webhook` to enable payments and refund updates. Paystack Checkout controls which payment channels are available for the account; the `OPay` selection opens the account's configured checkout channels.

Refunds are asynchronous. A successful cancellation response means Paystack accepted the refund request; check `refundStatus` for `processed` before telling the customer it has completed. A refund request that times out remains locked for reconciliation to avoid duplicate refunds.
