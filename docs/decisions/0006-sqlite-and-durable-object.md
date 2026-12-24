# 0006 SQLite and a Durable Object

Supersedes the storage part of [0001](0001-runtime-and-local-database.md).

## Context

The service ran as one Node process on Postgres, and the ledger relied on row locks: every balance decision locked the job row first. The owner wants the hosted service on Cloudflare only, and there is no Postgres there.

A Cloudflare Durable Object owns a private SQLite database and handles one event at a time. That gives the ledger a single writer without any lock.

## Decision

- SQLite is the only database engine. The schema is in `src/ledger/schema.ts`, in SQLite's dialect, as one version (schema version 1).
- On Cloudflare, a Worker forwards every request to one Durable Object (`src/cloudflare/worker.ts`, class `Ledger`). The object owns the database (`src/cloudflare/storage.ts`) and runs the same request handler as the Node server through a small adapter (`src/cloudflare/bridge.ts`).
- On Node, for local development, the tests and optional self-hosting, the same code uses Node's built-in `node:sqlite` (`src/ledger/node-db.ts`). `DATABASE_PATH` names a file, or `:memory:` for a database that lives with the process.
- `src/ledger/db.ts` puts every statement and every transaction through one queue (`createDb`), so only one runs at a time on either engine. This replaces the row lock. In the Durable Object the platform adds a second layer: the object handles one event at a time, and nothing else can reach its database.
- Pages and assets are uploaded with the Worker. Every request reaches the Worker first, so the application still adds its own security headers.
- The provider is still called outside any transaction, as in [0002](0002-ledger-invariants.md).

## What was given up

- Row locks and several connections. Two decisions on different jobs can no longer run side by side. Everything waits in one queue.
- Postgres on a separate host, with its own backups, point-in-time recovery and tooling.
- More than one region, and more than one instance. One object holds the whole service.
- The numbered SQL files in `migrations/`. The four earlier steps were folded into one SQLite schema. A database from the Postgres version cannot be carried over, and none existed outside a developer machine.

## Consequences

- One Durable Object is the capacity limit: one region and one queue of requests. Splitting the ledger by workspace is future work.
- Rate limits and counters live in the object's memory. They reset when the platform evicts or restarts the object.
- Durable Object storage returns integers as JavaScript numbers. Amounts are capped at 10^15 microdollars (one billion dollars), which is inside the exact range, and a larger value is refused when it is written. The sum across all jobs that the provider spend cap reads is assumed to stay under 2^53 microdollars.
- Dates are stored as ISO 8601 text in UTC, and lists as JSON text. `src/ledger/db.ts` turns them back into values by column name.
- Both engines report a duplicate key only as message text, so `src/ledger/db.ts` gives it a type (`UniqueViolation`).
- The npm packages `pg`, `@types/pg` and `embedded-postgres` were removed. `wrangler` was added as a pinned development dependency. The `npm run db` command and `scripts/with-db.ts` were removed, because no database server has to be started.
- The container image is now one container with the SQLite file on a volume. `compose.staging.yml` is no longer part of the deployment.
- On Cloudflare the session cookie is always marked `Secure`, and the client address comes from the `CF-Connecting-IP` header, which the platform sets.

## How it is checked

- `tests/engine/conformance.ts` holds six engine checks: a failed transaction leaves nothing behind, two workers racing for the last of a budget get one hold and one dispatch in every trial, journal rows can be neither changed nor deleted, deleting a session removes its runs, a duplicate key is reported as a duplicate, and the largest amount, a date and a list come back exactly.
- `tests/engine.test.ts` runs them on Node's SQLite as part of `npm run check`. `tests/concurrency.test.ts` runs the race for acceptance case C07.
- `tests/cloudflare/conformance-worker.ts` runs the same six inside a Durable Object. `npm run cf:check` starts the local Workers runtime, runs them there, then starts the real Worker and checks the example job over HTTP with `scripts/example-check.ts`.

These results are local. `npm run check` passed with 177 of 177 tests and 0 skipped. `npm run cf:check` passed: 6 of 6 engine checks inside a Durable Object, including 100 race trials with 0 violations, and every example check over HTTP. Since this was written the Worker was deployed to vesuna.app, where the two check scripts pass over HTTP; no load, eviction or rollback test has run there.
