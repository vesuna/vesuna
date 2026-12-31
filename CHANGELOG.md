# Changelog

[Subscribe to releases](https://vesuna.app/releases.xml)

## 2026-12-31

The [agent spend simulator](https://vesuna.app/simulator) runs two workers against one job budget. Compare a $0.50 market brief with a $0.53 run, or give two workers just enough for a single request. Replay the ledger decisions and download the statement without signing in. Prices and provider responses are simulated.

## 2026-12-28

- [Runnable examples for three agent frameworks](https://github.com/vesuna/vesuna/commit/10fe5ad676ad07a90985e637737c2a4fac6e59da). Run a task budget locally or with the hosted API using LangChain, OpenAI Agents SDK or Vercel AI SDK.

- [Vesuna tool adapters 0.1.1](https://github.com/vesuna/vesuna/releases/tag/sdk-v0.1.1). The hosted example shows how a retry reuses the first result and how Vesuna blocks a call that exceeds the remaining budget.

- [Vesuna tool adapters 0.1.0](https://github.com/vesuna/vesuna/releases/tag/sdk-v0.1.0). Install a standalone npm adapter to check a task budget before a tool runs. Each package includes TypeScript declarations and a withBudget wrapper.

## Unreleased

### Added

- The dashboard menu has an icon beside each entry.
- A signed-in wallet or an open workspace now has its own dashboard at `/dashboard` (the old `/app` redirects there): a side menu, an overview with totals and the latest jobs, and one pane each for jobs, a new job, access and code. The site header and footer show only while signed out. The footer columns line up.
- On the other pages a signed-in wallet now gets a Your account button in the header, in place of its short address. It leads to the dashboard. The dashboard has the shoreline picture behind it.
- Dropdowns on the review page and in the workspace console are drawn in the site's own style, with keyboard support. The shoreline picture is larger, so it stays sharp on phones.
- Public statements. The owner of a workspace can publish the statement of one job with `POST /v1/jobs/{id}/publication` and take it back with `POST /v1/jobs/{id}/publication/withdrawal`. `GET /api/statements/{publicId}` serves it without a token and `GET /api/statements` lists them. The publication is two journal record types, so there is no schema change.
- `GET /api/usage`: totals for caller-reported jobs in workspaces on the server, with the project's own automated check counted apart. `GET /v1` returns the route list. `GET /api/proof` links the commit and its checks page.
- The proof page links the public statement of one paid request the project team ran on vesuna.app on 2026-12-25: one Replicate image at $0.003 under a $0.005 limit, and a second request blocked.
- `scripts/paid-run.ts`: one paid Replicate request budgeted by a running server and published as a public statement. It spends real money and runs once.
- A Sign in button in the header of every page. It opens the wallet picker and then the workspace console; a signed-in wallet shows as its short address. On a phone it sits inside the menu.
- Wallet sign-in for the workspace console, on servers where sign-up is open. An account signs a text that names the site and expires in ten minutes; nothing is sent to a chain and no transaction is requested. The session can open the workspaces linked to that account as owner, so a lost owner token can be replaced with `POST /v1/tokens`. A workspace opened while signed in is linked at once, and an existing one is linked with its owner token. The console shows a picker with MetaMask, Rabby, Coinbase Wallet, Trust Wallet, OKX Wallet, Phantom and Rainbow, and marks the ones found in the browser. Tested over HTTP and with a stand-in wallet in one browser. The owner reports one sign-in with the MetaMask extension in Chrome on a desktop; no other real wallet has been tried. Agents and scripts keep using tokens.
- Scheduled removal after 30 days for two kinds of data: each example run, and a signed-up workspace that never got a job. A workspace with a job is never removed this way. Each removal leaves a deletion record with `system:retention` as the member that asked, and does not count toward the daily sign-up cap. The Durable Object now always keeps one wake-up booked, a day ahead when nothing short-lived is waiting. `docs/retention.md` has the details.
- A recovery path for the operator of a Cloudflare deployment: `GET /_recovery/bookmark` and `POST /_recovery/restore`, which restore the Durable Object's database to an earlier point. It exists only while the `RECOVERY_KEY` secret is set, and answers 404 otherwise. `scripts/recovery-rehearsal.ts` runs a restore against an isolated deployment.
- An official links page at `/links` and the same record as JSON at `/.well-known/vesuna.json`: the website, the X account, the repository and, when one is listed, a single token contract address. No token is listed. `scripts/fill-after-launch.ts` writes the address after checking the contract's symbol on Robinhood Chain; that check has not been run against a real contract. The product does not use a token.
- On Cloudflare, a request the platform refuses because the Durable Object is overloaded is answered 503 `overloaded` with `retry-after`, in place of a bare 500. Unit tested, and seen once in a 1,000-agent run on an isolated Worker.
- `scripts/load-check.ts --retries N` sends a request again after a busy answer (503 with code `overloaded`), waiting as the answer says, and reports how many refused requests got through. It recognises the busy answer by the status and the `retry-after` header, because the body was seen to arrive cut short under load, and it prints the first lines of any other server error. Tried on one laptop against a stand-in that refuses 30% of requests, and in four 1,000-agent runs on an isolated Worker, recorded in `docs/rollback.md`: one clean, three with a few requests left unrepeated before that change. A fifth run found the cut answers arrive with whole headers and no body. A twin request whose copy was refused is no longer reported as two operations under one key.
- `scripts/load-check.ts` counts every problem by kind, so many refused requests cannot hide a job above its limit. `docs/rollback.md` records load runs with 500 and 1,000 agents on an isolated Worker: the smaller ran clean, the larger was partly refused by the platform as overloaded.
- `scripts/hosted-rehearsal.ts`, the rollback rehearsal in four phases for an isolated deployment. `docs/rollback.md` records one run of it and of the recovery rehearsal on Cloudflare, including a restore by clock time that landed earlier than asked.

- A way out for a job frozen by a charge above its hold. `POST /v1/jobs/{id}/resume`, owner only, reopens it. The owner sends the number of overcharges on the statement, and the job reopens only if that is all of them, so one reported in the meantime is never accepted unread. Every charge stays recorded in full, the journal gains a `job.resumed` entry with the owner's id, and a repeated call changes nothing. The statement gains `incidentReviews` and `incidentsAwaitingReview`.
- Workspace deletion. `POST /v1/workspace/deletion`, owner only, removes the workspace with its jobs, requests, journal rows and tokens in one transaction, and is refused while any request still holds money. A record with the id, the time and row counts stays. `docs/retention.md` says what is kept and for how long.
- Stored sign-up caps. The per-address and daily caps are kept in the database and outlast a restart or an eviction. An IPv6 address is counted by its /64. A workspace deleted within the day still counts toward the daily cap. Only a keyed hash of the address is stored, for 24 hours.
- `SIGNUPS_PER_HOUR_PER_ADDRESS`, `SIGNUPS_PER_DAY` and `V1_REQUESTS_PER_MINUTE` change the caps without a code change.
- `scripts/load-check.ts`, a load check for an isolated server that refuses the public address, and `scripts/rollback-rehearsal.ts`, which serves one database with the released commit and this tree in turn in the local Workers runtime. `wrangler.staging.jsonc` describes an isolated Worker for the same rehearsals; it has never been deployed.

### Changed

- A request to `/v1` without a token now says where to get one. The home page says that the agent asks before each paid step, in place of saying that the service stops the step.
- Schema version 3, additive: tables `wallet_challenges`, `wallet_sessions` and `wallet_links`. No earlier table changes, and none refers to the new ones.
- New dependencies `@noble/curves` and `@noble/hashes` (MIT), used to trace a signature to its account.
- Schema version 2, additive: tables `signups`, `settings` and `workspace_deletions`, and the rule against deleting journal rows now lets them go together with a workspace whose deletion is recorded. Release `7a3b9292db15` runs against a version 2 database; `docs/rollback.md` lists what it shows differently.
- `scripts/workspace-check.ts` also freezes and reopens a job, and deletes the two workspaces it opens.
- `marginAfterApiChargesMicros` is available again once the owner has reviewed every overcharge. Before, one overcharge left it null for good.

### Changed

- Breaking for API callers: the example routes and the names around them were renamed. The words "sandbox" and "demo" no longer appear in any route, response, page or document. No database migration is needed, and jobs stored before the change keep loading.
  - Routes: `/api/sandbox/...` is now `/api/example/...`. A request to a former path, with any method, is answered with 308 and a `Location` header giving the same path and query under `/api/example/`. The former paths are not in the `GET /api` index.
  - Cookie: `jb_sandbox` with `Path=/api/sandbox` is now `jb_example` with `Path=/api/example`. A session opened before the change does not carry over, so a client opens a new one.
  - Job mode: `sandbox` is now `simulated` in every JSON and CSV answer. `/status` and the startup log report `simulated` or `simulated-and-live` in place of `sandbox` or `sandbox-and-live`. With `SELF_SERVE=on`, `/status` and `GET /api` both report `workspaces-and-examples` (the index said `workspaces-and-sandbox`).
  - Providers: `sandbox-model` and `sandbox-data` are now `example-model` and `example-data`. The former names still resolve to the same test doubles for jobs that already name them, and are not listed by `/status`.
  - Policy: `sandbox-market-brief` is now `market-brief`. The former id is still accepted by `POST /v1/jobs` and resolves for stored jobs; answers give the current id.
  - Error codes: `sandbox_quota_reached` is now `example_quota_reached`, and `limit_above_sandbox_maximum` is now `limit_above_example_maximum`.
  - Example jobs: actor ids `sandbox-operator` and `sandbox-owner`, client reference `sandbox-client` and the workspace id prefix `sandbox-` now start with `example-`. The route fixture provider `sandbox-partner` is `example-partner`.
  - Release manifest and `/status` capabilities: `webSandbox` and `ownerReviewSandbox` are now `budgetRunPage` and `ownerReviewPage`.
  - Pages: the anchors `#demo` and `#sandbox` are now `#try` and `#runner`, and `/assets/sandbox.js` is now `/assets/budget.js`.
  - Source: `src/api/sandbox.ts`, `tests/api-sandbox.test.ts` and `scripts/sandbox-check.ts` are now `src/api/example.ts`, `tests/api-example.test.ts` and `scripts/example-check.ts`. The limits `sandboxRequestsPerMinute`, `sandboxRunsPerSession` and `sandboxMaxLimitMicros` start with `example`.
  - The replay command prints `EXAMPLE · Simulated prices · No external charges` as its first line.
  - Unchanged on purpose: the tables `sandbox_sessions` and `sandbox_runs` and the stored value `sandbox` in `jobs.mode` keep their names in the database.

### Added

- Open workspaces. With `SELF_SERVE=on`, `POST /v1/workspaces` creates a workspace and returns an owner token and an operator token once. `GET /v1/workspace`, `GET /v1/jobs` and `POST /v1/tokens` (owner replaces a role's tokens) complete it.
- Caller-reported jobs, the `caller-reported` policy: the caller's code asks `POST /v1/jobs/{id}/reservations` before each paid request, calls the provider itself, then reports to `.../settlement` or `.../release`. `POST /v1/jobs/{id}/cancel` stops a job. The statement of such a job says the charges were reported by the caller.
- A workspace console at `/app`.
- `scripts/workspace-check.ts`, a check of the whole workspace flow against a running server. `npm run cf:check` runs it in the local Workers runtime.

### Changed

- The reconciler no longer marks a stale dispatch as unknown when the provider is not one this server calls. Such a hold belongs to a caller-reported job and waits for the caller's report.

### Changed

- The database is now SQLite everywhere. Postgres is gone. The hosted deployment is meant to be a Cloudflare Worker in front of one Durable Object, which owns the database and runs the same request handler. Locally, in the tests and for self-hosting, the same code uses Node's built-in SQLite. Nothing has been deployed.
- The ledger no longer takes row locks. The database runs one statement or one transaction at a time on an engine with a single writer, which gives every balance decision the same guarantee. The reasoning is in decision 0006.
- The server reads `DATABASE_PATH` (a file, or `:memory:`) in place of `DATABASE_URL`. `npm run dev`, `npm run preview` and `npm run replay` keep their database in memory.
- The four SQL files in `migrations/` became one schema, version 1, in `src/ledger/schema.ts`.
- The container image is one container with the SQLite file on a volume. It has not been built since this change.
- Amounts are refused when written if they are above 10^15 microdollars, because Durable Object storage returns integers as JavaScript numbers.

### Removed

- `npm run db` and `scripts/with-db.ts`. No database server has to be started any more.
- The staging compose file.
- The npm packages `pg`, `@types/pg` and `embedded-postgres`. `wrangler` was added as a pinned development dependency.

### Added

- Read-only routes for anyone checking the sandbox from outside: `GET /api` lists the API routes, `GET /api/sandbox/ledger` returns totals counted from the ledger tables, `GET /api/sandbox/jobs/{id}` reads one run back for its own session, and `GET /api/live-run` returns the record of the one paid Replicate request made on a local ledger. The hosted check now reads the ledger totals too.
- Six engine checks that run the same way on both database engines: a failed transaction leaves nothing behind, two workers racing for the last of a budget, an append-only journal, a deleted session takes its runs with it, a typed duplicate key, and exact storage of the largest amount, a date and a list.
- `npm run cf:check`: runs those checks inside a Durable Object in the local Workers runtime, then starts the real Worker and checks the sandbox over HTTP. `npm run cf:build` collects the files a deploy uploads and prints the build id.
- `scripts/sandbox-check.ts`: a signed-out check of any running sandbox, local or hosted, at the four example budgets.
- Local results for this change: `npm run check` passed 150 of 150 tests with 0 skipped, and `npm run cf:check` passed 6 of 6 engine checks, including 100 race trials with 0 violations, and every sandbox check. The evidence run has not been repeated yet, and nothing has run on Cloudflare's network.
- Documents for the Cloudflare deployment, its configuration and its rollback. The deploy steps are written and have never been run.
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
