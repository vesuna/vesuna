# Limitations

What this build does not do, stated plainly. The status page serves a shorter version of this list.

## Not built

- No live provider integration. Every provider is an in-process test double with fixed, simulated prices.
- No hosted deployment. Nothing has run outside a developer machine.
- No customers, no pilot, no measured saving.
- No external review score of any kind.
- No sign-up, no login and no way to issue a workspace token outside the test suite.
- No local-only processing. A job with a local-only policy is blocked, because no local runner exists.
- No license. All rights are reserved until the owner chooses one.

## Boundary of the limit

- The limit covers requests routed through this service. A call made with a separate provider key is outside it.
- A ceiling needs a bounded maximum price from the provider. A request with only an estimate is refused.
- A blocked request has no cost. Its quoted maximum is a ceiling on one request and is never counted as money saved.

## Known gaps in what is built

- `POST /v1/jobs` is not idempotent. A retried call creates a second job.
- There is no HTTP route to cancel a job or to resolve a hold the provider has no record of.
- Rate limits live in memory per process, use the socket address, and reset on restart.
- Workspace tokens do not expire.
- The sandbox replays one scenario. The visitor chooses only the limit.
- The page names STIX Two Text and Inter but ships no font files, so most machines show Georgia and the system sans.
- The disposable database supports macOS on Apple silicon and Linux x64. Only macOS has been run. The CI workflow has never executed.
- The evidence file records pass, fail and skip per test. It does not record the trial count of the race test or a per-case log link.
- Evidence is kept for the latest run only. There is no history of earlier runs.
- The browser tests need an installed Google Chrome.
- Print output has been checked through print-media emulation, not on paper or in a saved PDF.
- No screen reader has been used on the page. Roles, names, focus order and the live region were checked through the accessibility tree and keyboard tests.
