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

- Link previews have only been checked locally: the tags and the image are served, but no platform has fetched them because nothing is hosted. Without `PUBLIC_ORIGIN` the tags hold paths, which most platforms will not resolve. The preview image shows the mark and the name only.
- The name Vesuna is the owner's choice for this build. No trademark search, domain registration or account registration stands behind it, and an unrelated npm package already uses the name. The package here stays `job-budget` and is not published.
- `POST /v1/jobs` is not idempotent. A retried call creates a second job.
- There is no HTTP route to cancel a job or to resolve a hold the provider has no record of. A reservation that was never dispatched is released automatically after two minutes; a dispatched request with no provider record stays on hold.
- The test doubles keep their records in memory. After a restart they have no record of earlier requests, so any outcome that was still unknown stays on hold.
- The operation label is chosen by the caller and appears in statements as written. A caller who puts a prompt or a secret in a label will see it in the export.
- The local-only case is shown by zero calls to the provider adapters and a visible reason. The code has no telemetry or other outbound channel, and no test watches the network to prove that.
- A malformed request, an oversized body and a slow client are handled. A deliberate flood is not.
- Rate limits live in memory per process, use the socket address, and reset on restart.
- Workspace tokens do not expire.
- The comparison page replays one scenario. The visitor chooses only the limit.
- The owner review on `/review` is a simulation. One visitor plays the operator and the owner of a disposable job. It shows what each decision does to the ledger; it does not show two people, sign-in, or a notification reaching an owner.
- Routes on `/review` are fixtures. The model names are invented, no model runs, the dataset has no rows and the question is never answered. The recommendation is the lowest quoted maximum among routes that fit, and no quality comparison between routes exists.
- The price change on `/review` is switched on by the visitor. It stands in for a provider changing its quote; no provider is involved.
- Cases C25 to C34 were written alongside the owner-review code, from the owner's brief for that flow. C01 to C24 came from the original acceptance list.
- The `/review` page remembers its job per browser tab. A new tab starts without it, although the session can still reach the job.
- A limit request that lapses unanswered is shown as lapsed on `/review` but stays `pending` in the exported statement until someone tries to decide it.
- The page names STIX Two Text and Inter but ships no font files, so most machines show Georgia and the system sans.
- The disposable database supports macOS on Apple silicon and Linux x64. Only macOS has been run. The CI workflow has never executed.
- The evidence file records pass, fail and skip per test. It does not record the trial count of the race test or a per-case log link.
- Evidence is kept for the latest run only. There is no history of earlier runs.
- The browser tests need an installed Google Chrome.
- Print output has been checked through print-media emulation, not on paper or in a saved PDF.
- No screen reader has been used on the page. Roles, names, focus order and the live region were checked through the accessibility tree and keyboard tests.
