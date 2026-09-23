# Airgo backend

Airgo is a travel and mobility platform powered by one modular Node.js backend and three mobile applications. A person creates one Airgo identity and can use that identity in several apps with independently managed roles and approvals.

## How Airgo works

| App | Who uses it | What it does |
| --- | --- | --- |
| Client app | Customers | Search and book rides, hotels, apartments, airport shuttles, and car hire; pay for bookings; chat; and manage trip or stay history. |
| Vehicle management app | Drivers, dispatchers, fleet managers, and car-hire partners | Manage vehicles, availability, dispatch, ride requests, active trips, earnings, wallets, and payouts. |
| Property management app | Hotel/apartment owners, managers, and staff | Manage properties, rooms or units, availability, reservations, business documents, earnings, and payouts. |

The backend is a modular monolith: it is deployed as one service and uses one database, while routes and business logic are grouped by the app that owns them. This keeps bookings, payments, customers, properties, and vehicles consistent without maintaining three separate authentication systems.

### One identity, multiple app memberships

Email addresses identify a person, not an app account. `User` stores shared identity and security information such as email, password, phone number, verification, lockout, and global account status. `AppMembership` grants that user a role in one of the apps.

For example, the same person can be:

```text
john@example.com
├── client / customer                approved
├── vehicle / driver                approved
└── property / property-owner       pending
```

Membership roles are:

- Client: `customer`
- Vehicle: `driver`, `dispatcher`, `fleet-manager`, `car-hire-partner`
- Property: `property-owner`, `property-manager`, `property-staff`

Vehicle and property memberships have independent `pending`, `approved`, `rejected`, or `suspended` statuses. Suspending a driver therefore does not stop that person from booking a hotel as a customer.

Role-specific information is stored separately in `DriverProfile`, `VehiclePartnerProfile`, and `PropertyPartnerProfile`. Legacy role fields remain temporarily for compatibility while existing records and app versions migrate.

### Registration, login, and enrollment

New users create a shared identity through `POST /api/auth/register`. The backend also creates their first app membership.

When an email already belongs to an Airgo user, registration returns `ACCOUNT_EXISTS` and `LOGIN_AND_ENROLL`. The app then authenticates the existing password and calls `POST /api/access/enroll`. It never creates a duplicate user or silently adds access based only on an email address.

```text
Existing customer becomes a driver
        ↓
Vehicle app authenticates the existing Airgo account
        ↓
Vehicle app submits a driver enrollment
        ↓
Membership status is pending
        ↓
An administrator approves the vehicle membership
        ↓
The customer can use both apps with the same email and password
```

Login accepts an app context (`client`, `vehicle`, or `property`). The issued JWT is app-scoped, and authorization middleware reloads the membership status from the database. Approval or suspension changes therefore take effect without changing the shared user identity.

### Booking and management flow

1. A customer searches for a stay or ride in the client app.
2. The client module creates the booking and coordinates payment and messaging.
3. The relevant property or vehicle module exposes the booking to an authorized partner, dispatcher, or driver.
4. The management app updates availability and the booking/trip lifecycle.
5. Payment, earnings, and payout records remain connected to the same booking.

## Project structure

```text
core/                         shared authentication, access, users and platform routes
modules/client/               customer discovery, booking, rides, payments and chat
modules/car-management/       drivers, dispatch, vehicles, earnings and payouts
modules/property-management/  hotels, apartments, rooms, reservations and partners
models/                       shared identity, membership and domain models
services/                     cross-cutting application services
middleware/                   JWT, membership and authorization checks
utils/                        reusable domain helpers
cron/                         scheduled payout processing
scripts/                      manual diagnostics, maintenance and migrations
docs/                         architecture and generated Swagger definition
test/                         Node test suites
server.js                     HTTP, Socket.IO and module registration
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for module ownership rules.

## Running locally

Requirements:

- Node.js 22 or newer
- MongoDB connection string
- Environment variables in `.env`

Install and start:

```bash
npm install
npm run dev
```

The API listens on `PORT` or port `5000` by default.

Useful URLs:

- Health check: `GET /`
- Swagger UI: `GET /api-docs`
- OpenAPI document: `GET /api-docs.json`

Run tests:

```bash
npm test
```

## Migrating existing accounts

The membership migration is idempotent and runs in dry-run mode by default:

```bash
npm run db:migrate-memberships
```

Review the reported counts, back up the target database, and then apply it deliberately:

```bash
npm run db:migrate-memberships -- --apply
```

It maps legacy accounts as follows:

| Legacy account | Membership |
| --- | --- |
| `client` | `client / customer` |
| `driver` | `vehicle / driver` |
| hotel or apartment partner | `property / property-owner` |
| car partner | `vehicle / car-hire-partner` |
| shuttle partner | `vehicle / dispatcher` |

The server can resolve legacy users before the migration is applied, allowing a gradual rollout. The migration does not remove legacy fields.

## API documentation

The live Swagger document is the source of truth for request and response schemas. Additional references are available in:

- [API_DOCUMENTATION.md](API_DOCUMENTATION.md)
- [MOBILE_API.md](MOBILE_API.md)
- [scripts/README.md](scripts/README.md)

Never place credentials, production connection strings, or user documents in the repository.
