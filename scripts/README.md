# Operational scripts

These files are manual diagnostics, maintenance jobs, data migrations, and
integration checks. They are not loaded by the HTTP server.

Run a script from the repository root so .env and relative resources resolve
consistently:

    node scripts/<script-name>.js

## Safety

- check-*, check_*, list-*, and query-* inspect data.
- test-* exercise external integrations and may create temporary records.
- fix-*, sync-*, and migrate-* update existing records.
- clear_*, delete_*, reset-*, and wipe_* are destructive. Review their target
  database and filters before running them.
- `archive/search_temp_*` contains old developer search helpers with local paths.
  They are retained for history but are not portable. `archive/db_stats.txt` is a
  captured diagnostic output, not an executable script.

The current scripts predate the modular backend and vary in quality. Prefer
MONGO_URI from .env; do not add credentials or production connection strings
directly to scripts.

## Common commands

    npm run db:reset
    npm run db:seed-cars                 # idempotently create/update demo hire cars
    npm run db:migrate-memberships          # dry run
    npm run db:migrate-memberships -- --apply
    npm run scripts:check-db
    npm run scripts:check-users

## Simulate a ride request

This creates a real pending ride request through the HTTP API. Pass a client
login, plus an optional driver login to put that driver online at the same
simulated coordinate so the request is guaranteed to be inside the 5 km feed:

    npm run simulate:ride -- \
      --client-email client@example.com \
      --client-password 'client-password' \
      --driver-email driver@example.com \
      --driver-password 'driver-password'

Run `npm run simulate:ride -- --help` for coordinates, addresses, fare, token,
and environment-variable options. Credentials are never stored by the script.
