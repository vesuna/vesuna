# Architecture

One request handler and one SQLite database. The same code runs in two places.

```
browser page ──┐
CLI replay ────┼──> runner ──> ledger (SQLite, one transaction at a time)
HTTP API ──────┘      │
                      └──> provider adapter (test double, or the live adapter when enabled)
reconciler ──> ledger + provider lookup
evidence run ──> artifacts/evidence/latest.json ──> /api/proof ──> /proof
```

## Where it runs

| | Cloudflare (the intended hosted deployment) | Node (local development, tests, optional self-hosting) |
| --- | --- | --- |
| Entry | `src/cloudflare/worker.ts`: a Worker forwards every request to one Durable Object, class `Ledger` | `src/api/main.ts`: one `node:http` server |
| Database | The Durable Object's own SQLite storage, through `src/cloudflare/storage.ts` | Node's built-in `node:sqlite`, through `src/ledger/node-db.ts`. A file, or `:memory:` |
| Request handler | The same handler, called through `src/cloudflare/bridge.ts` | `createApp` in `src/api/app.ts` |
| Pages and assets | The Workers asset store. Every request reaches the Worker first, so the application adds its security headers | Read from `web/` per request |
| Housekeeping | On a request, at most every 30 seconds, plus an alarm every 15 minutes while an example session is left | A timer every 30 seconds |
| Client address | The `CF-Connecting-IP` header, set by the platform | The socket, or `X-Forwarded-For` with `TRUSTED_PROXY_HOPS` |
| State | Deployed once, serving the signed-out example pages, at `https://vesuna.app`. One hosted check of the example job passed on 2026-12-22 | Run locally |

Why this shape was chosen is in [decision 0006](decisions/0006-sqlite-and-durable-object.md).

## Parts

- **Core** (`src/core`): money parsing and rounding, types, the statement folded from events, and export redaction. No I/O.
- **Ledger** (`src/ledger`): every state change. Each function runs one transaction that reads the job, checks the balance and the idempotency key, writes the row and appends an event. `src/ledger/db.ts` runs one statement or one transaction at a time, on an engine with a single writer, so nothing can change a job between a decision's read and its write. There are no row locks. Events cannot be updated or deleted. Triggers in `src/ledger/schema.ts` enforce that.
- **Adapters** (`src/adapters`): the provider interface (`quote`, `dispatch`, `lookup`), a test double, and one live adapter for the Claude Messages API. The registry maps provider names to adapters, so callers can never supply a URL. A wrapper adds a provider-wide spend cap in front of the live adapter.
- **Configuration** (`src/config.ts`): reads the live provider opt-in from the environment and refuses a partial one. See [configuration.md](configuration.md).
- **Modes**: a job is `simulated` or `live`, fixed by its policy at creation. The public pages create simulated jobs only, on their own test doubles, and never look at the live registry entry.
- **Runner** (`src/runner.ts`): the life of one request. Reserve in a transaction, take the dispatch permit in a second transaction, call the provider outside any transaction, then settle, release or mark unknown.
- **Reconciler** (`src/worker/reconciler.ts`): asks the provider what happened to requests with an unknown outcome and settles or releases them. It never sends a request again.
- **Cloudflare** (`src/cloudflare`): the Worker, the Durable Object that holds the whole service, the storage driver and the adapter that calls the request handler with a web request.
- **API** (`src/api`): one request handler with no framework, written against `node:http`. The example routes use a cookie session, a CSRF token, an origin check and an idempotency key claimed in the database. The workspace API uses bearer tokens stored as SHA-256 hashes. Unknown body fields are rejected.
- **Owner review** (`src/api/review.ts`, `src/fixtures/owner-review.ts`): the example flow that keeps one job through a block, a limit request, a decision and a continuation. It calls the same ledger functions as the workspace API and derives its view from the statement, so the page cannot show a state the journal does not hold.
- **Web** (`web`): static HTML, one stylesheet and small scripts. See decision 0004.
- **Proof** (`src/proof.ts`, `scripts/evidence.ts`): the evidence run records tests and cases for a commit. The proof rules decide what may be shown.

## Layers and what may depend on what

```
core  <──  ledger  <──  runner  <──  api, cli, admin, worker  <──  cloudflare
             ^            ^
          adapters ───────┘
```

| Layer | Knows about | Does not know about |
| ----- | ----------- | ------------------- |
| `core` | Money, types, the statement | Any database, provider or request |
| `ledger` | `core` and SQL in SQLite's dialect, through the small driver interface in `src/ledger/db.ts` | Which engine is underneath, HTTP, providers |
| `ledger/node-db.ts` | `node:sqlite` | Cloudflare |
| `adapters` | The provider interface | The ledger's tables, apart from the spend cap's one read |
| `runner` | Ledger and adapters | HTTP |
| `api`, `cli`, `admin`, `worker` | Everything above | Cloudflare |
| `cloudflare` | The handler, the ledger and the Workers runtime | `node:sqlite`, the file system |

`core` imports nothing from the other layers. `ledger` knows SQLite and `core`. Adapters know only the provider interface. The HTTP layer is the only place that reads a request, and the ledger is the only place that changes a balance.

## How two requests cannot spend the same balance

`createDb` in `src/ledger/db.ts` is a queue. A statement or a transaction starts only when the one before it has finished. Both engines have a single writer, so inside a transaction the balance that was read is still the balance when the hold is written.

In the Durable Object there is a second layer. The object handles one event at a time, and only it can reach its database, so no other code can write between two of its statements.

The provider is called outside any transaction, so a slow provider does not hold the queue.

What this costs:

- One Durable Object holds the whole service. That is one region and one queue of requests, and it is the capacity limit. Splitting by workspace is future work.
- Rate limits and counters are in the object's memory and reset when the platform evicts or restarts it.
- Durable Object storage returns integers as JavaScript numbers. Amounts are capped at 10^15 microdollars (one billion dollars), which is inside the exact range, and a larger value is refused when it is written. The sum across all jobs that the provider spend cap reads is assumed to stay under 2^53 microdollars.

## The balance rule

```
available = limit - confirmed - held
```

A request reserves its full quoted maximum or is denied. Nothing else changes `held`. Settlement moves the confirmed amount from `held` to `confirmed` once and releases the rest.

## States of an operation

```
denied
reserved ──> dispatching ──> settled
    │             ├────────> released   (provider confirmed no charge)
    │             └────────> unknown ──> settled | released   (after the provider confirms)
    └──> released   (job canceled before dispatch)
```

## Decisions

Recorded in [docs/decisions](decisions).
