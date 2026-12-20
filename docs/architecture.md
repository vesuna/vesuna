# Architecture

One Node process and one Postgres database.

```
browser page ──┐
CLI replay ────┼──> runner ──> ledger (Postgres transactions)
HTTP API ──────┘      │
                      └──> provider adapter (test double, or the live adapter when enabled)
reconciler ──> ledger + provider lookup
evidence run ──> artifacts/evidence/latest.json ──> /api/proof ──> /proof
```

## Parts

- **Core** (`src/core`): money parsing and rounding, types, the statement folded from events, and export redaction. No I/O.
- **Ledger** (`src/ledger`): every state change. Each function runs one transaction that locks the job row, checks the balance and the idempotency key, writes the row and appends an event. Events cannot be updated or deleted; triggers enforce that.
- **Adapters** (`src/adapters`): the provider interface (`quote`, `dispatch`, `lookup`), a test double, and one live adapter for the Claude Messages API. The registry maps provider names to adapters, so callers can never supply a URL. A wrapper adds a provider-wide spend cap in front of the live adapter.
- **Configuration** (`src/config.ts`): reads the live provider opt-in from the environment and refuses a partial one. See [configuration.md](configuration.md).
- **Modes**: a job is `sandbox` or `live`, fixed by its policy at creation. The public pages create sandbox jobs only, on their own test doubles, and never look at the live registry entry.
- **Runner** (`src/runner.ts`): the life of one request. Reserve in a transaction, take the dispatch permit in a second transaction, call the provider outside any transaction, then settle, release or mark unknown.
- **Reconciler** (`src/worker/reconciler.ts`): asks the provider what happened to requests with an unknown outcome and settles or releases them. It never sends a request again.
- **API** (`src/api`): plain `node:http`. The sandbox uses a cookie session, a CSRF token, an origin check and an idempotency key claimed in the database. The workspace API uses bearer tokens stored as SHA-256 hashes. Unknown body fields are rejected.
- **Owner review** (`src/api/review.ts`, `src/fixtures/owner-review.ts`): the sandbox flow that keeps one job through a block, a limit request, a decision and a continuation. It calls the same ledger functions as the workspace API and derives its view from the statement, so the page cannot show a state the journal does not hold.
- **Web** (`web`): static HTML, one stylesheet and small scripts. See decision 0004.
- **Proof** (`src/proof.ts`, `scripts/evidence.ts`): the evidence run records tests and cases for a commit. The proof rules decide what may be shown.

## Layers and what may depend on what

```
core  <──  ledger  <──  runner  <──  api, cli, admin, worker
             ^            ^
          adapters ───────┘
```

`core` imports nothing from the other layers. `ledger` knows Postgres and `core`. Adapters know only the provider interface. The HTTP layer is the only place that reads a request, and the ledger is the only place that changes a balance.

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
