# Contributing

## Setup

Node.js 24 or newer. Google Chrome for the browser tests. No database has to be installed or started: the tests use Node's built-in SQLite in memory.

```bash
npm ci
npm run check
```

## Rules for a change

- Money is integer microdollars in `bigint`. No floats, no rounding of a limit, and provider estimates round up.
- Every balance decision happens inside one transaction, through `db.tx` in `src/ledger/db.ts`, which runs one transaction at a time. Inside it, use only the client the function is given. A provider is never called inside a transaction.
- SQL is written in SQLite's dialect and has to run on both engines: Node's built-in SQLite and a Durable Object's storage. A change to what the ledger needs from the engine comes with a check in `tests/engine/conformance.ts`.
- The schema is `src/ledger/schema.ts`. A schema change is a new entry at the end of the list. Entries are never edited once released.
- Amounts stay at or under 10^15 microdollars, because Durable Object storage returns integers as JavaScript numbers.
- A change to the ledger, the API or the page comes with a test. If the change covers an acceptance case, the test name starts with the case ID, for example `C07`.
- The browser never computes an official result. Figures on the page come from API responses.
- No external fonts, scripts, media or network calls from the page.
- Nothing in the repository may claim a live integration, a customer, a saving or an external score that has not been observed and recorded.
- No test may call a real provider or need a real credential. Live code paths are tested against a stand-in on loopback.
- A live provider feature that could change the price of a request (tools, caching, a faster tier, a fallback model) needs a matching change to the quote and its own test.
- Simulated output keeps its simulated label in the API, the page, exports and print.

## Before you commit

```bash
npm run check
```

It must pass with zero skipped tests on a machine that has Chrome. For a change under `src/ledger`, `src/cloudflare` or `src/api`, also run `npm run cf:check`, which runs the engine checks and the example job in the local Workers runtime. It needs no account and deploys nothing. `npm run coverage` runs the same suite and prints line, branch and function coverage per source file. One commit per genuine unit of work, with a message that says what changed.

## Changing the acceptance cases

`evidence/cases.json` is the list the proof page counts against. Adding, removing or rewording a case is a product decision and needs the owner's approval.
