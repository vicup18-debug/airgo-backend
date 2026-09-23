# Backend architecture

Airgo is one deployable modular monolith serving three mobile applications.
The public API paths are unchanged by this reorganization.

## Product modules

| Module | Application | Route ownership |
| --- | --- | --- |
| `modules/client` | Customer mobile app | Discovery, stays, bookings, payments, ride requests, chat, coupons, location, and phone verification |
| `modules/property-management` | Hotel and apartment management app | Properties, rooms/units, partner dashboard, availability, earnings, and payout profile |
| `modules/car-management` | Car and driver management app | Vehicles, driver dashboard, availability, trips, earnings, wallet, and payouts |

`core` contains cross-cutting platform routes used by more than one app:
authentication, app memberships, user/account operations, affiliates, and newsletters. It is a
shared foundation, not a fourth application module.

## Identity and access

`User` is the shared identity for a person and keeps a globally unique email.
App roles and approval state live in `AppMembership`, keyed by user, app, and
role. This lets one identity act as a customer, driver, dispatcher, vehicle
partner, or property partner without duplicating credentials. App-scoped JWTs
select the effective role for a request; authorization still reloads the
membership so approval and suspension changes are immediate.

Legacy `role`, `partnerType`, and `isApproved` fields are compatibility data
during the migration. New features must authorize through memberships instead
of changing a user's global role.

## Directory layout

    core/
      index.js
      routes/
    modules/
      client/
        index.js
        routes/
      property-management/
        index.js
        routes/
      car-management/
        index.js
        routes/
    models/
    middleware/
    services/
    utils/
    cron/
    scripts/
    docs/
    test/
    server.js

Each module owns route registration through its `index.js`. The server
configures infrastructure and registers modules; it no longer imports every
route handler individually.

Models remain in the shared `models/` directory because bookings, users,
payments, properties, and vehicles currently reference one another. Moving
models should happen only after explicit domain interfaces replace those
cross-domain dependencies.

## Compatibility rules

- Existing URLs under `/api` remain stable.
- Shared authentication continues to use bearer JWTs.
- Module code can use shared models, middleware, and utilities.
- New app-specific routes belong in the corresponding module.
- Cross-cutting routes belong in `core`, not duplicated across modules.
- Operational and diagnostic programs belong in `scripts/`; they must never
  be imported by the runtime server.

## API documentation

- Interactive Swagger UI: `GET /api-docs`
- OpenAPI JSON: `GET /api-docs.json`
- Human-readable reference: `API_DOCUMENTATION.md`
- Client booking guide: `MOBILE_API.md`
