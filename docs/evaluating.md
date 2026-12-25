# Evaluating this repository

For someone reviewing the code without talking to its authors. It says what to run, what each result means, and what the repository does not claim.

## In ten minutes

Needs Node.js 24 or newer and, for the browser tests, an installed Google Chrome. No database has to be installed or started: the code uses Node's built-in SQLite.

```bash
npm ci
```

```bash
npm run check
```

That runs the linter, a scan of every tracked file for credentials and private paths, the type check and the whole test suite. Each test file opens its own in-memory SQLite database with the current schema. Zero skipped tests is the expected result on a machine with Chrome.

```bash
npm run replay -- --cap 0.50
```

One simulated job at a $0.50 limit: two requests settle and the third is blocked before it is sent.

```bash
npm run coverage
```

The same suite with line, branch and function coverage per file.

```bash
npm run cf:check
```

The Cloudflare build in the local Workers runtime. It needs no account and deploys nothing. It runs six engine checks inside a Durable Object, then starts the real Worker and runs `scripts/example-check.ts` against it: status, a session, the four example budgets ($0.50 blocked with $0.07 left, $0.53 completed with $0.00 left, $0.44 blocked with $0.01 left, $0.60 completed with $0.07 left), one job for one idempotency key sent twice at once, and a stranger refused the statement.

## Where the important rules live

| Rule | Code | Test |
| ---- | ---- | ---- |
| A request reserves its full maximum or is blocked | `requestOperation` in `src/ledger/ledger.ts` | `tests/budget.test.ts` |
| Two requests cannot spend the same balance: one transaction at a time on a single-writer database | `createDb` in `src/ledger/db.ts`, `lockJob` in `src/ledger/ledger.ts`, the Durable Object in `src/cloudflare/worker.ts` | `tests/concurrency.test.ts`, `tests/engine.test.ts`, `npm run cf:check` |
| A request is dispatched at most once | `beginDispatch` in `src/ledger/ledger.ts` | `tests/recovery.test.ts` |
| A lost reply is never resent | `src/runner.ts`, `src/worker/reconciler.ts` | `tests/reconciler.test.ts` |
| Only an owner raises a limit | `decideAmendment` | `tests/approval.test.ts`, `tests/three-cent-approval.test.ts` |
| Events cannot be edited, and go only with their whole workspace | Triggers in `src/ledger/schema.ts` | `tests/budget.test.ts`, `tests/engine.test.ts`, `tests/api-workspace-lifecycle.test.ts`, `npm run cf:check` |
| A frozen job is reopened only by its owner, once, with every charge kept | `resumeJob` in `src/ledger/ledger.ts` | `tests/frozen-recovery.test.ts`, `tests/api-workspace-lifecycle.test.ts`, `npm run cf:check` |
| Both database engines behave the same for the ledger | The six checks in `tests/engine/conformance.ts` | `tests/engine.test.ts` on Node, `tests/cloudflare/conformance-worker.ts` inside a Durable Object |
| Exports never carry prompts, keys or provider free text | `src/core/export.ts` | `tests/api-v1.test.ts` |
| Real spending needs a complete opt-in | `src/config.ts` | `tests/live-adapter.test.ts` |
| The public pages cannot reach a live provider | `src/api/example.ts`, `src/policies.ts` | `tests/live-adapter.test.ts` |
| The proof page cannot show a pass it has not earned | `src/proof.ts` | `tests/proof.test.ts` |

Design reasoning is in [decisions](decisions). The threat model lists each control with the test that shows it, and what is not defended.

## What the results are, and are not

- Every result of `npm run check` is a **local integration test**: Node's built-in SQLite in memory, real HTTP on loopback, a real browser, and stand-ins for providers. None is a hosted test. The last local run passed 196 of 196 tests with 0 skipped.
- `npm run cf:check` is a **local runtime test**: the Worker and the Durable Object run in the Workers runtime on the developer machine. The last local run passed 8 of 8 engine checks inside a Durable Object, including 100 race trials with 0 violations, and every example check over HTTP. It is not a test on Cloudflare's network. The deployed Worker at vesuna.app has passed the two check scripts over HTTP and nothing more: no load, eviction or rollback test.
- The evidence run (34 acceptance cases) has not been repeated since the move from Postgres to SQLite. Until it is, there is no evidence result for this version.
- The live provider adapter is tested against a stand-in that answers like the provider's API. **No request has been sent to the real API.**
- The amounts on the example pages are **invented for the example**. They are not tariffs and not savings.
- There are **no users, no customers and no usage data**, and no file here reports any.
- **No external scan or review result is claimed for this version.** Any result would be recorded with its date, the tool's name and the commit, and only after it was observed on this version.

## Known weak points

Stated so a reviewer does not have to find them: the full list is in [limitations.md](limitations.md). The ones most likely to matter are that the hosted service has passed, signed out on its example pages, one hosted check and nothing more, the history was written by one author and pushed by a bot in one day, rate limits are kept in memory, the whole hosted service sits in one Durable Object, and live charges are computed rather than read from an invoice.
