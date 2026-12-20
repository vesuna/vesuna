# Changelog

Nothing has been released. Entries describe local work in the order it was done.

## Unreleased

### Added

- The MIT license, chosen by the owner.
- First CI run on Linux: every step passed, including the container image build.
- CI actions updated to their current major versions.
- The evidence run prints why a test failed. The reason goes to the log and is kept out of the evidence file.
- CI actions are pinned to commit hashes, and the dependency updater keeps them current.
- An opt-in live provider adapter for the Claude Messages API: a ceiling quoted from counted input and the output cap, one dispatch with no retry, a charge computed from reported usage, a provider-wide spend cap, and a `live` job mode with its own statement notice. Tested against a local stand-in only. No real call has been made.
- `POST /v1/jobs/{id}/operations/{operationId}/resolution`: a workspace owner closes a lost request by hand.
- An admin command to apply migrations, create a workspace and issue a token.
- `TRUSTED_PROXY_HOPS` for rate limits behind a reverse proxy, and `BUILD_ID` for images without a Git checkout. With `PUBLIC_ORIGIN` set, state-changing sandbox calls are accepted from that origin only.
- A container image definition, a staging compose file, an example environment file and documents for configuration, deployment and the live provider. The image has not been built and nothing is deployed.
- CI builds the container image without pushing it. A coverage script, dependency update configuration and issue and pull request templates.
- Link-preview tags on every page with a 1200 by 630 image, and the ink mark with the name at the top of the on-screen and printed statement. `PUBLIC_ORIGIN` makes the preview addresses absolute.
- The name Vesuna on every page, with the Trine mark and a tab icon served from the app. Technical identifiers are unchanged.
- Owner-review sandbox at `/review`: one job that is blocked three cents short, a limit request, a simulated owner decision and a continuation with a fresh quote, all under one job ID. Covers approval, refusal, a lapsed request, a stale approval, a simulated price change and stopping the job.
- Route choice on the same job, from labeled fixtures: routes are filtered by the job's data policy, the chosen output and the balance, and the page says when no route is eligible.
- Acceptance cases C25 to C34 for the owner-review flow, so the proof page reports it. The page's approval flow is now checked at all five widths.
- Limit requests and their decisions on the statement and in both exports.
- A same-job HTTP test of the workspace API: block, owner approval, and a fresh operation, with dispatch counts 1, 1, 0, 1.
- New headline and call to action on the comparison page. The button names the $0.50 example only while the amount is the example amount.
- Release documents: architecture, threat model, limitations, rollback, release checklist, security and contributing notes.
- A repository scan for secrets, private paths and banned characters, run as part of `npm run check`.
- Per-case evidence: `npm run evidence` records every test and every acceptance case for one commit. `/api/proof` and `/proof` report that record and refuse to show a pass when it is stale, incomplete, duplicated or failing.
- CI workflow that lints, type-checks, replays the scenario, runs the suite and keeps the evidence file.
- The signed-out sandbox page, a status page and a proof page, served by the API process.
- `GET /api/sandbox/scenario`.
- HTTP API: anonymous sandbox with sessions, CSRF and idempotency; workspace API with tokens, policies, approvals and reconciliation; redacted JSON and CSV statements.
- Reconciler that settles or releases unknown outcomes from the provider's record.
- Ledger, money rules, provider test doubles and the command-line replay.

### Fixed

Found by a review from a clean clone, each now covered by a test:

- A limit change could go above the policy maximum once an owner approved it. The ceiling is now checked on amendments.
- A request line that was not a valid URL stopped the server. It now gets a 400.
- The evidence run did not see a failing test inside `describe()`. Nested tests are now recorded one by one.
- The proof route trusted the case rows in the evidence file. It now works them out again from the test rows and rejects a file that disagrees.
- The proof route compared against the build read at startup while pages were read from disk per request. It now reads the commit and tree state on each request, and the evidence run checks the tree again when it ends.
- One hundred unresolvable holds kept the reconciler from reaching later ones. It now pages through all of them.
- A reservation that was never dispatched stayed on hold forever. The reconciler releases it once it is stale.
- Parallel sandbox runs could exceed the session quota.
- Asking for the sandbox session again replaced the CSRF token and broke other tabs.
- Body fields named like built-in object properties slipped past the unknown-field check.
- `deadline` accepted any text a date parser would take.
- A provider request id was exported as received. It is now withheld unless it is a plain identifier.
- The disposable database used a fixed password. It is now random per run.

Found during the owner-review work:

- A test that purged expired sandbox sessions used a clock far enough ahead to remove sessions other test files were using.

Found during the browser work:

- The run comparison no longer makes the page scroll sideways at 320 pixels wide. Found by the browser test for that width.
- A statement with no blocked request no longer prints an empty value as text. Found in the first full-page capture, now guarded by a test.
