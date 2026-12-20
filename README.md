# Job budget

Working title. A cost controller for one client job.

An agency quotes a fixed fee for a report. Producing it takes several paid requests: model calls and data lookups. Job budget gives the job one spending limit and checks every request against it before the request is sent. Each request either reserves its full quoted maximum or is blocked. Confirmed charges, amounts on hold, released amounts and blocked requests are kept apart in the statement.

## Status

Local sandbox only. What exists today:

- A Postgres ledger with reservations, exactly-once settlement, owner-only limit changes and an append-only event journal.
- An HTTP API: an anonymous sandbox that replays one scenario, and a token-protected workspace API for jobs, operations, limit approvals and statements.
- Statements as JSON and CSV, with provider failure text withheld and spreadsheet formulas made inert.
- A reconciler that resolves lost replies from the provider's record without sending a request again.
- A command-line replay of the same scenario.
- Automated tests against a real database, including concurrency and HTTP tests.

What does not exist yet: a web page, any real provider integration, a way to issue tokens outside tests, and the proof page. Every provider is an in-process test double with simulated prices. No request leaves your machine, and nothing here charges anyone.

## Quick start

Requires Node.js 24 or newer. No database install is needed. The scripts start a disposable local Postgres, apply migrations, and delete it afterwards.

```bash
npm ci
npm run replay -- --cap 0.50
npm run replay -- --cap 0.53
```

With a $0.50 limit the third request is blocked before dispatch: it could cost up to $0.10 and $0.07 is left. With $0.53 the same request goes through. Add `--json` for machine-readable output with amounts in integer microdollars. A sample of each is in [docs/examples](docs/examples).

These amounts are a sandbox illustration with simulated prices. They are not real tariffs and not a measurement of savings.

## Run the API

```bash
npm run dev
```

It serves `http://127.0.0.1:8787` on a disposable database. Routes, request shapes and limits are in [docs/api.md](docs/api.md).

## Checks

```bash
npm run check
```

Runs lint, the type check and the full test suite on a fresh disposable database. Test names that start with a case ID such as `C07` map to the project's acceptance cases.

To keep a database running for manual work:

```bash
npm run db
```

It prints a `DATABASE_URL` and stays up until you press Ctrl+C.

## How the limit works

```
available = approved limit - confirmed charges - open reservations
```

1. A request arrives with a client key and a quoted maximum cost. A request with no upper bound is refused.
2. In one database transaction the job row is locked, the key is checked, and the request either reserves its full maximum or is denied. The same key with the same payload returns the stored decision. The same key with a different payload is a conflict.
3. Right before the provider is contacted, the job and quote are checked again. Dispatch is granted at most once per operation.
4. A confirmed bill settles the reservation once and releases the unused part. A confirmed no-charge failure releases all of it.
5. If the reply is lost, the amount stays on hold until the provider confirms what happened. The request is not sent again automatically.
6. A bill above the reservation is recorded in full, and the job is frozen for review.
7. Anyone on the job can ask for a higher limit. Only a workspace owner can approve it, and the approval is tied to the job, the amount, the policy version and an expiry.

A blocked request has no cost in the ledger. Its quoted maximum is a ceiling on one request, so it is never added to a total and never described as money saved.

More detail: [scope](docs/scope.md), [API](docs/api.md), [design decisions](docs/decisions), [requirements for a live adapter](docs/live-adapter-requirements.md), [release manifest](release-manifest.json).

## Layout

| Path            | Contents                                                                                |
| --------------- | --------------------------------------------------------------------------------------- |
| `src/core`      | Money rules, types and the statement derived from events. No database or provider code. |
| `src/ledger`    | Postgres transactions: reserve, dispatch permit, settle, release, amend.                |
| `src/adapters`  | Provider interface and the in-process test double.                                      |
| `src/fixtures`  | The market brief sandbox scenario.                                                      |
| `src/runner.ts` | Runs one request: decide, dispatch outside any transaction, settle.                     |
| `src/cli.ts`    | The replay command.                                                                     |
| `migrations`    | SQL schema.                                                                             |
| `tests`         | Automated tests.                                                                        |

## License

No license has been chosen yet. Until one is added, all rights are reserved.
