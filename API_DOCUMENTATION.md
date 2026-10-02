# 📖 Airgo Platform - Complete API Documentation

This document provides a comprehensive reference for all backend and frontend APIs across the **Airgo** platform (Hotels, Shortlets, Car Rentals, Airport Shuttles, Ride Bidding, and Escrow Payouts).

---

## 🏛️ System Architecture Overview

- **Backend Runtime**: Node.js / Express (`backend/server.js`)
- **Default Port**: `5000` (Production: `https://airgo-backend.onrender.com` or custom backend URL)
- **Database**: MongoDB via Mongoose
- **Real-Time Communication**: Socket.io (WebSockets on Port 5000)
- **Payment Gateway & Payouts**: Paystack API & Webhooks
- **Push Notifications**: Firebase Cloud Messaging (FCM) Admin SDK
- **Transactional Emails**: Nodemailer (SMTP / Gmail) and Resend HTTPS API (Port 443)
- **Frontend App Router**: Next.js 15 (`app/` and `airgo-web/`)
- **Mobile Apps**: Expo / React Native

### Modular ownership

The backend is one deployable modular monolith with three product modules. Existing API URLs are unchanged.

| Module | Mobile app | API areas |
|---|---|---|
| `modules/client` | Customer app | `/api/home`, `/api/stays`, `/api/destinations`, `/api/locations`, `/api/bookings`, `/api/payments`, `/api/ride-requests`, `/api/chats`, `/api/coupons`, `/api/phone` |
| `modules/property-management` | Hotel and apartment management | `/api/hotels`, `/api/rooms`, `/api/partner` |
| `modules/car-management` | Car and driver management | `/api/cars`, `/api/driver` |

Cross-application routes for authentication, app memberships, users, affiliates, and newsletters live in `core`. Shared Mongoose models remain centralized because current booking and payment workflows cross module boundaries. See `docs/ARCHITECTURE.md` for dependency and placement rules.


### Authentication & Authorization Headers
Protected endpoints require an `Authorization` header with a JSON Web Token (JWT):
```http
Authorization: Bearer <jwt_token>
```
An email identifies one shared Airgo user. App access is represented by independent memberships:

- Client: `customer`
- Vehicle: `driver`, `dispatcher`, `fleet-manager`, `car-hire-partner`
- Property: `property-owner`, `property-manager`, `property-staff`

Vehicle and property memberships can be `pending`, `approved`, `rejected`, or `suspended` without affecting access to another app. Legacy `client`, `partner`, and `driver` response roles remain during migration.

---

## 📑 Table of Contents
1. [Core & Payment Webhooks](#1-core--payment-webhooks)
2. [Authentication & Profile Management (`/api/auth`)](#2-authentication--profile-management-apiauth)
3. [App Memberships (`/api/access`)](#3-app-memberships-apiaccess)
4. [User & Bank Account Operations (`/api/user`)](#4-user--bank-account-operations-apiuser)
5. [Ride Requests & Real-Time Driver Bidding (`/api/ride-requests`)](#5-ride-requests--real-time-driver-bidding-apiride-requests)
6. [Bookings & Escrow System (`/api/bookings`)](#6-bookings--escrow-system-apibookings)
7. [Vehicles & Shuttles (`/api/cars`)](#7-vehicles--shuttles-apicars)
8. [Hotels & Accommodations (`/api/hotels`)](#8-hotels--accommodations-apihotels)
9. [Room Inventory (`/api/rooms`)](#9-room-inventory-apirooms)
10. [Driver Telemetry & Location (`/api/driver`)](#10-driver-telemetry--location-apidriver)
11. [In-App Messaging & Chat (`/api/chats`)](#11-in-app-messaging--chat-apichats)
12. [Real-Time WebSocket Events (Socket.io)](#12-real-time-websocket-events-socketio)
13. [Affiliate System (`/api/affiliates`)](#13-affiliate-system-apiaffiliates)
14. [Coupons & Promotions (`/api/coupons`)](#14-coupons--promotions-apicoupons)
15. [Newsletter & Broadcasts (`/api/newsletter`)](#15-newsletter--broadcasts-apinewsletter)
16. [Next.js App Router Helper Routes](#16-nextjs-app-router-helper-routes)

---

## 1. Core & Payment Webhooks

### `GET /`
- **Description**: Backend health check.
- **Auth**: Public
- **Response**: String confirming service is running.

### `POST /api/payments/webhook`
- **Description**: Paystack Webhook listener. Uses raw request body HMAC-SHA512 verification against `process.env.PAYSTACK_SECRET_KEY`.
- **Auth**: Public (Signature checked via `x-paystack-signature` header)
- **Events Handled**:
  - `charge.success`: For completed rides, records the fare in the payout ledger and moves the booking to `Completed & Awaiting Disbursement`. Other booking types continue to move to `Paid - Escrow Secured`.
  - `transfer.success`: Updates `TripPayment` status to `success` / `released`, and sets booking to `Completed & Disbursed`.
  - `transfer.failed` / `transfer.reversed`: Flags `TripPayment` payout as failed for administrative investigation.

---

## 2. Authentication & Profile Management (`/api/auth`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `POST` | `/api/auth/register` | Public | Creates one shared identity plus its first app membership. If the email already exists, returns `ACCOUNT_EXISTS` and `LOGIN_AND_ENROLL`. |
| `POST` | `/api/auth/login` | Public | Authenticates shared credentials. Send `app: client`, `vehicle`, or `property` to resolve that app's role and issue an app-scoped JWT. |
| `POST` | `/api/auth/google` | Public | Google OAuth token sign-in/up via `google-auth-library`. |
| `POST` | `/api/auth/verify-email` | Public | Validates 24-hour verification token sent via email and marks account verified. |
| `POST` | `/api/auth/resend-verification` | Public | Resends account verification email link. |
| `POST` | `/api/auth/forgot-password` | Public | Sends a 1-hour secure password reset link to user's registered email. |
| `POST` | `/api/auth/reset-password` | Public | Validates reset token and sets the new hashed password. |
| `GET` | `/api/auth/profile/:id` | Authenticated | Fetches user profile data (passwords redacted). |
| `PUT` | `/api/auth/profile/:id` | Authenticated | Updates user profile details, contact numbers, bank info, and base64 profile image. |
| `DELETE` | `/api/auth/account` | Authenticated | User self-service account deletion (Google Play / App Store compliant). Soft-deletes user and anonymizes all PII. |
| `POST` | `/api/auth/resolve-bank-account` | Authenticated | Resolves Nigerian NUBAN account name and bank details via Paystack API. |
| `POST` | `/api/auth/support` | Public | Submits a contact/support inquiry, forwards notification email to Airgo support desk, and sends auto-acknowledgement. |
| `GET` | `/api/auth/partners` | Superadmin | Lists all registered partners and drivers with their KYC status. |
| `PUT` | `/api/auth/approve-partner/:id` | Superadmin | Approves a partner or driver application and sends an approval notification email. |
| `PUT` | `/api/auth/toggle-status/:id` | Superadmin | Deactivates or reactivates an account (kill switch). |
| `PUT` | `/api/auth/delete-partner/:id` | Superadmin | Soft-deletes a partner or driver (`isDeleted: true`). |
| `PUT` | `/api/auth/restore-partner/:id` | Superadmin | Restores a previously soft-deleted partner. |

---

## 3. App Memberships (`/api/access`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/access` | Authenticated | Lists all app memberships for the current identity. |
| `GET` | `/api/access/session/:app` | Authenticated | Validates current access and returns the effective role for an app. |
| `POST` | `/api/access/enroll` | Authenticated | Adds a vehicle or property application to an existing identity. Professional memberships start pending. |
| `GET` | `/api/access/applications` | Superadmin | Lists applications, including vehicle verification documents, registered cars, and car photos. |
| `PUT` | `/api/access/:membershipId/status` | Superadmin | Approves, rejects, or suspends one membership without disabling the user's other apps. |

Enrollment requires an authenticated token. Knowing an existing email address is never enough to attach a new role.

---

## 4. User & Bank Account Operations (`/api/user`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `PUT` | `/api/user/fcm-token` | Authenticated | Registers or updates device Firebase Cloud Messaging (FCM) token for push notifications. |
| `GET` | `/api/user/partner/stats/:userId` | Authenticated | Returns operational metrics for a partner: active listings, bookings received today, and 7-day revenue. |
| `GET` | `/api/user/superadmin/stats` | Superadmin | Returns system-wide business intelligence: total clients, partners, active bookings, total platform escrow volume, and growth percentage. |
| `GET` | `/api/user/banks` | Authenticated | Fetches list of all Paystack-supported Nigerian banks and bank codes. |
| `POST` | `/api/user/bank-setup` | Authenticated | Resolves partner account name, registers a Paystack Transfer Recipient Code (`RCP_xxx`), and stores it for automated payouts. |

---

## 5. Ride Requests & Real-Time Driver Bidding (`/api/ride-requests`)

The vehicle app routes the driver to `pickupCoords` before the trip starts, then routes from the driver’s current location to `dropoffCoords` after start. Both points are copied from a ride request into its booking. Legacy bookings without `dropoffCoords` cannot show post-start directions; create a new request with destination coordinates. The ride simulation script accepts `--to-lat` and `--to-lon` for this purpose.

Used for real-time ride hailing and package delivery dispatch where clients input pickup/drop-off points and nearby drivers bid fares. Delivery requests set `requestType: delivery` and include `deliveryDetails` with package size, fragile flag, description, recipient contact, and payer:

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `POST` | `/api/ride-requests` | Client / Auth | Initiates a ride request. Send `pickupCoords` and `dropoffCoords` as GeoJSON Points (`coordinates: [longitude, latitude]`) for driver navigation. Calculates **Haversine 5.0km distance** from pickup coordinates, alerts nearby active drivers via WebSocket room and background FCM push notifications. |
| `GET` | `/api/ride-requests/available` | Driver / Admin | Retrieves pending ride requests within a strict **5km radius** of the driver's current GPS location. |
| `GET` | `/api/ride-requests/user/:userId` | Client / Admin | Retrieves all active pending ride requests created by the passenger. |
| `GET` | `/api/ride-requests/:id` | Owner / Driver / Admin | Retrieves one request and its current driver offers for live polling. |
| `POST` | `/api/ride-requests/:id/driver-offers` | Driver / Admin | Driver submits a fare bid and vehicle details on a pending ride request. Wakes client device with push notification and updates WebSocket room. |
| `POST` | `/api/ride-requests/:id/accept` | Driver / Admin | Driver directly accepts the client's requested price. Creates an active `Accepted` booking; the driver can proceed immediately and payment is due after completion. |
| `PUT` | `/api/ride-requests/:id/select-driver` | Client / Admin | Passenger accepts a driver's bid or submits a counter-fare. Converts request into an active `Booking` and dispatches notifications. |
| `PUT` | `/api/ride-requests/:id/cancel` | Client / Admin | Passenger cancels the pending ride request, releases slots, and broadcasts `booking_claimed` to remove it from drivers' dashboards. |

---

## 6. Bookings & Escrow System (`/api/bookings`)

Handles both hotel reservations and vehicle / taxi bookings:

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/bookings` | Authenticated | Lists bookings. Clients see their own; Partners see theirs with sensitive contact info redacted; Drivers see assigned rides; Admins see all. Auto-cancels expired pending items. |
| `GET` | `/api/bookings/available-requests` | Driver / Admin | Lists unassigned car ride bookings currently awaiting driver pickup. |
| `GET` | `/api/bookings/partner/:partnerId` | Partner / Admin | Fetches all bookings belonging to a specific hotel or vehicle partner. |
| `GET` | `/api/bookings/user/:userId` | Client / Admin | Fetches all booking history for a specific passenger or hotel guest. |
| `GET` | `/api/bookings/user/:userId/active-lock`| Client / Admin | Lightweight check determining whether a passenger currently has an ongoing trip locking them from making duplicate requests. |
| `POST` | `/api/bookings` | Client / Auth | Creates a booking for hotel room or car rental. Checks inventory matrix availability, applies coupons, calculates commissions, and sends notifications. |
| `GET` | `/api/bookings/:id` | Authenticated | Retrieves complete details for a single booking. |
| `POST` | `/api/bookings/:id/claim` | Driver / Admin | Driver claims an unassigned vehicle booking. |
| `PUT` | `/api/bookings/:id/status` | Authenticated | Updates booking status. When moving to `Paid`, verifies Paystack transaction reference; when moving to `Paid Out`, triggers bank disbursement. |
| `PUT` | `/api/bookings/:id/arrived` | Driver / Admin | Records driver arrival for an accepted ride without requiring payment. |
| `PUT` | `/api/bookings/:id/start-trip` | Driver / Client / Admin | Starts an accepted ride without requiring payment, records the timestamp, and dispatches trip-start notifications. |
| `PUT` | `/api/bookings/:id/confirm-start-trip` | Client / Admin | Passenger confirms the vehicle departure. |
| `PUT` | `/api/bookings/:id/end-trip` | Driver / Client / Admin | Signals trip destination reached (`Completed` / `Trip Ended`). |
| `PUT` | `/api/bookings/:id/confirm-end-trip` | Driver / Admin | Driver confirms trip conclusion. |
| `PUT` | `/api/bookings/:id/client-confirm-payout` | Client / Admin | Passenger releases escrow funds. Creates a `TripPayment` record and activates a **1-hour disbursement timer**. |
| `POST` | `/api/bookings/:id/driver-offers` | Driver / Admin | Submits a counter-fare offer on an existing ride booking. |
| `PUT` | `/api/bookings/:id/select-driver` | Client / Admin | Passenger chooses which driver bid to accept or counters it. |
| `PUT` | `/api/bookings/:id` | Authenticated | Updates booking details, plate verification photos, counter prices, or date slots. |
| `GET` | `/api/bookings/:id/invoice` | Authenticated | Generates and streams a professional **PDF Invoice / Receipt** via PDFKit. Available once payment is confirmed. |
| `DELETE` | `/api/bookings/:id` | Authenticated | Cancels a booking, releases date/vehicle slots back to inventory, and alerts all parties. (Locked against paid reservations). |
| `POST` | `/api/bookings/:id/resend-email` | Authenticated | Re-sends booking receipts or pending escrow payment links. |
| `GET` | `/api/bookings/trip-payments/all` | Superadmin | Displays complete ledger of trip payments, escrow holds, and disbursement states. |
| `POST` | `/api/payments/initialize` | Client / Auth | Initializes Paystack checkout. Ride-hailing bookings are payable only after reaching `Completed` or `Trip Ended`; hotel/property bookings retain their prepayment flow. |
| `GET` | `/api/payments/:reference/status` | Client / Auth | Verifies payment and creates the pending driver payout ledger entry for a completed ride. |

---

## 7. Vehicles & Shuttles (`/api/cars`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/cars` | Public / Auth | Lists approved available vehicles and shuttles. Securely redacts partner `netPrice` for public and client queries. |
| `POST` | `/api/cars` | Partner / Admin | Adds a new vehicle or airport shuttle. Automatically computes platform retail pricing with 11% commission and handles driver assignment. |
| `GET` | `/api/cars/unapproved/all` | Superadmin | Lists vehicles pending superadmin moderation. |
| `PUT` | `/api/cars/:id/approve` | Superadmin | Approves a vehicle for public discovery and booking. |
| `PUT` | `/api/cars/:id` | Partner / Admin | Updates vehicle specs, location, capacity, retail prices, discounts, or assigned driver. |
| `DELETE` | `/api/cars/:id` | Partner / Admin | Removes a vehicle listing from the catalog. |
| `GET` | `/api/cars/driver/:driverId` | Authenticated | Fetches the vehicle assigned to a specific driver profile. |

---

## 8. Hotels & Accommodations (`/api/hotels`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/hotels` | Public | Lists all active, approved hotels and serviced apartments with available room inventory. |
| `POST` | `/api/hotels` | Partner / Admin | Creates a new hotel property. |
| `GET` | `/api/hotels/:id` | Public | Retrieves hotel property details alongside all associated approved room categories. |
| `DELETE` | `/api/hotels/:id` | Partner / Admin | Deletes a hotel property and cleans up its associated room inventory. |

---

## 9. Room Inventory (`/api/rooms`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/rooms` | Public | Global fetch of all approved, active room tiers for client search filters. |
| `GET` | `/api/rooms/all-admin` | Admin | Global fetch of all room tiers across all partners regardless of status. |
| `POST` | `/api/rooms` | Partner / Admin | Publishes a new room category. Automatically links or creates parent hotel entity. |
| `GET` | `/api/rooms/partner/:partnerId` | Partner / Admin | Fetches all inventory tiers belonging to a partner dashboard. |
| `GET` | `/api/rooms/:id` | Public | Retrieves details for a specific room category. |
| `PUT` | `/api/rooms/:id` | Partner / Admin | Modifies room pricing, images, amenities, descriptions, or allocation. |
| `GET` | `/api/rooms/unapproved/all` | Superadmin | Lists room tiers awaiting administrative review. |
| `PUT` | `/api/rooms/:id/approve` | Superadmin | Approves room category and activates parent property. |
| `DELETE` | `/api/rooms/:id` | Partner / Admin | Deletes a room tier. |

---

## 10. Driver Telemetry & Location (`/api/driver`)

`GET /api/driver/me` and `GET /api/driver/dashboard` return `registeredVehicle` (the make, colour, and plate supplied at driver enrollment) separately from `vehicle` (a car record actually assigned to that driver). An approved driver can have a registered vehicle but no assigned fleet car; a missing assignment does not erase their registration.

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `PUT` | `/api/driver/location` | Driver (JWT) | Updates driver live GPS coordinates (`longitude`, `latitude`) as GeoJSON `Point`. Powers proximity sniper matching. |
| `PUT` | `/api/driver/fcm-token` | Driver (JWT) | Registers driver FCM device token for instant ride push dispatch. |

---

## 11. In-App Messaging & Chat (`/api/chats`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/chats/booking/:bookingId` | Participants / Admin | Retrieves chronological chat messages for a specific booking. |
| `POST` | `/api/chats/message` | Participants / Admin | Sends a chat message. **Includes anti-circumvention filter** (blocks telephone number exchange) and forwards message via WebSockets & FCM push. |
| `GET` | `/api/chats/active` | Superadmin | Lists all active booking chat sessions with latest messages for administrative oversight. |

---

## 12. Real-Time WebSocket Events (Socket.io)

WebSocket server connects at `ws://<domain>` and supports the following room events:

| Event Name | Direction | Payload | Description |
|---|---|---|---|
| `join_booking` | Client ➔ Server | `{ bookingId }` | Joins a booking-specific room for real-time bid updates. |
| `leave_booking` | Client ➔ Server | `{ bookingId }` | Leaves a booking room. |
| `join_drivers` | Driver ➔ Server | `{ city }` | Joins general driver broadcast room and optional city room. |
| `join_partner` | Partner ➔ Server | `{ partnerId }` | Joins private partner notification room. |
| `join_driver` | Driver ➔ Server | `{ driverId }` | Marks driver online in DB and joins targeted dispatch channel. |
| `join_user` | Client ➔ Server | `{ userId }` | Joins passenger private alert channel. |
| `new_chat_message` | Client ➔ Server | Message Object | Relays chat message to room, routes push alerts to recipient. |
| `receive_chat_message` | Server ➔ Client | Message Object | Delivers chat message to participants in room. |
| `voip_signal` | Bidirectional | WebRTC Offer/Answer/ICE | Forwards VoIP signaling for in-app voice calls between passenger and driver. |
| `new_booking_request` | Server ➔ Drivers | RideRequest Object | Dispatched to nearby drivers within 5km. |
| `booking_updated` | Server ➔ Clients | Booking Object | Notifies client and partner of state transitions. |
| `booking_claimed` | Server ➔ Drivers | `{ bookingId }` | Clears claimed rides from competing drivers' screens. |
| `booking_cancelled` | Server ➔ Clients | `{ bookingId }` | Broadcasts cancellation. |

---

## 13. Affiliate System (`/api/affiliates`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/affiliates` | Superadmin | Lists all registered affiliate partners and their performance. |
| `POST` | `/api/affiliates/apply` | Public | Submits an affiliate application. Hashes password for portal access. |
| `POST` | `/api/affiliates/login` | Public | Affiliate authentication to access earnings and referral history. |
| `GET` | `/api/affiliates/by-email/:email` | Authenticated | Retrieves affiliate performance stats and referred bookings. |
| `PUT` | `/api/affiliates/:id/status` | Superadmin | Approves or rejects an affiliate application. |
| `PUT` | `/api/affiliates/:id/toggle-active` | Superadmin | Activates or deactivates an affiliate account. |
| `POST` | `/api/affiliates/:id/disburse` | Superadmin | Records payout disbursement and resets accrued commission. |
| `DELETE` | `/api/affiliates/:id` | Superadmin | Deletes an affiliate profile. |

---

## 14. Coupons & Promotions (`/api/coupons`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `POST` | `/api/coupons/validate` | Public | Validates a promotional discount code and verifies expiration. |
| `POST` | `/api/coupons` | Admin | Creates a new percentage or fixed discount coupon code. |
| `GET` | `/api/coupons` | Admin | Lists all configured coupon codes. |

---

## 15. Newsletter & Broadcasts (`/api/newsletter`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `POST` | `/api/newsletter/subscribe` | Public | Subscribes an email to Airgo VIP updates; sends branded welcome email with discount code. |
| `GET` | `/api/newsletter/subscribers` | Admin | Paginated search and list of all newsletter subscribers. |
| `DELETE` | `/api/newsletter/subscribers/:id` | Admin | Removes a subscriber. |
| `PATCH` | `/api/newsletter/subscribers/:id/toggle` | Admin | Toggles subscriber active/inactive status. |
| `GET` | `/api/newsletter/export` | Admin | Exports subscriber database as a downloadable CSV. |
| `GET` | `/api/newsletter/audience-counts` | Admin | Calculates audience breakdown counts: drivers, hotel owners, clients, VIP newsletter subscribers. |
| `POST` | `/api/newsletter/broadcast` | Admin | Dispatches segmented email marketing campaign with rate-limited background batching. |
| `GET` | `/api/newsletter/unsubscribe/:token` | Public | 1-click unsubscribe landing page compliant with CAN-SPAM / GDPR. |

---

## 16. Next.js App Router Helper Routes

Located in Next.js web frontend (`app/api` and `airgo-web/app/api`):

### `GET /api/firebase-config`
- **Description**: Safely returns public Firebase environment credentials (`apiKey`, `authDomain`, `projectId`, `messagingSenderId`, `appId`) to the web client for push registration.
- **Auth**: Public

### `GET /api/location`
- **Description**: Proxy to OpenStreetMap Nominatim API with custom User-Agent headers.
- **Auth**: Public
- **Query Parameters**:
  - `?type=search&q=<query>`: Forward geocoding (search Nigerian addresses).
  - `?type=reverse&lat=<lat>&lon=<lon>`: Reverse geocoding (coordinates to street address).
