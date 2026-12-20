# Evaluating this repository

For someone reviewing the code without talking to its authors. It says what to run, what each result means, and what the repository does not claim.

## In ten minutes

Needs Node.js 24 or newer and, for the browser tests, an installed Google Chrome. macOS on Apple silicon or Linux x64.

```bash
npm ci
```

```bash
npm run check
```

That runs the linter, a scan of every tracked file for credentials and private paths, the type check and the whole test suite against a real Postgres that the script starts and deletes. Zero skipped tests is the expected result on a machine with Chrome.

```bash
npm run replay -- --cap 0.50
```

One sandbox job at a $0.50 limit: two requests settle and the third is blocked before it is sent.

```bash
npm run coverage
```

The same suite with line, branch and function coverage per file.

## Where the important rules live

| Rule | Code | Test |
| ---- | ---- | ---- |
| A request reserves its full maximum or is blocked, under a row lock | `requestOperation` in `src/ledger/ledger.ts` | `tests/budget.test.ts`, `tests/concurrency.test.ts` |
| A request is dispatched at most once | `beginDispatch` in `src/ledger/ledger.ts` | `tests/recovery.test.ts` |
| A lost reply is never resent | `src/runner.ts`, `src/worker/reconciler.ts` | `tests/reconciler.test.ts` |
| Only an owner raises a limit | `decideAmendment` | `tests/approval.test.ts`, `tests/three-cent-approval.test.ts` |
| Events cannot be edited or deleted | Triggers in `migrations/001_init.sql` | `tests/budget.test.ts` |
| Exports never carry prompts, keys or provider free text | `src/core/export.ts` | `tests/api-v1.test.ts` |
| Real spending needs a complete opt-in | `src/config.ts` | `tests/live-adapter.test.ts` |
| The public pages cannot reach a live provider | `src/api/sandbox.ts`, `src/policies.ts` | `tests/live-adapter.test.ts` |
| The proof page cannot show a pass it has not earned | `src/proof.ts` | `tests/proof.test.ts` |

Design reasoning is in [decisions](decisions). The threat model lists each control with the test that shows it, and what is not defended.

## What the results are, and are not

- Every test result is a **local integration test**: real Postgres, real HTTP on loopback, a real browser, and stand-ins for providers. None is a hosted test.
- The live provider adapter is tested against a stand-in that answers like the provider's API. **No request has been sent to the real API.**
- The amounts on the sandbox pages are **invented for the example**. They are not tariffs and not savings.
- There are **no users, no customers and no usage data**, and no file here reports any.
- **No external tool has scored this repository.** Any score would be recorded with its date, the tool's name and the commit, and only after it was observed.

## Known weak points

Stated so a reviewer does not have to find them: the full list is in [limitations.md](limitations.md). The ones most likely to matter are that nothing has run on a host, CI has never executed, no license has been chosen, the commit history uses a placeholder author, rate limits are per process, and live charges are computed rather than read from an invoice.
