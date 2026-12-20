# Architecture

One Node process and one Postgres database.

```
browser page ──┐
CLI replay ────┼──> runner ──> ledger (Postgres transactions)
HTTP API ──────┘      │
                      └──> provider adapter (test double today)
reconciler ──> ledger + provider lookup
evidence run ──> artifacts/evidence/latest.json ──> /api/proof ──> /proof
```

## Parts

- **Core** (`src/core`): money parsing and rounding, types, the statement folded from events, and export redaction. No I/O.
- **Ledger** (`src/ledger`): every state change. Each function runs one transaction that locks the job row, checks the balance and the idempotency key, writes the row and appends an event. Events cannot be updated or deleted; triggers enforce that.
- **Adapters** (`src/adapters`): the provider interface (`quote`, `dispatch`, `lookup`) and a test double. The registry maps provider names to adapters, so callers can never supply a URL.
- **Runner** (`src/runner.ts`): the life of one request. Reserve in a transaction, take the dispatch permit in a second transaction, call the provider outside any transaction, then settle, release or mark unknown.
- **Reconciler** (`src/worker/reconciler.ts`): asks the provider what happened to requests with an unknown outcome and settles or releases them. It never sends a request again.
- **API** (`src/api`): plain `node:http`. The sandbox uses a cookie session, a CSRF token, an origin check and an idempotency key claimed in the database. The workspace API uses bearer tokens stored as SHA-256 hashes. Unknown body fields are rejected.
- **Owner review** (`src/api/review.ts`, `src/fixtures/owner-review.ts`): the sandbox flow that keeps one job through a block, a limit request, a decision and a continuation. It calls the same ledger functions as the workspace API and derives its view from the statement, so the page cannot show a state the journal does not hold.
- **Web** (`web`): static HTML, one stylesheet and small scripts. See decision 0004.
- **Proof** (`src/proof.ts`, `scripts/evidence.ts`): the evidence run records tests and cases for a commit. The proof rules decide what may be shown.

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
