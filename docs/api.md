# HTTP API

Two things are served here. The example routes replay a fixed scenario on in-process test doubles with simulated prices. The workspace routes keep real budgets: on a caller-reported job your own code calls the provider with its own key, asks this API before each request and reports the charge afterwards. This service never contacts a provider for such a job and never holds money or keys.

Start it with `npm run dev`. It listens on `http://127.0.0.1:8787` and keeps its database in memory, so everything is gone when the process exits. The same routes are served by the Cloudflare Worker, which is tested in the local Workers runtime (`npm run cf:check`) and serves https://vesuna.app.

## Conventions

- Amounts are integer microdollars sent as decimal strings. One US dollar is `"1000000"`. The only currency is USD.
- Request bodies are JSON objects of at most 16 KB. A field that is not listed for a route is rejected with `field_unknown`.
- Errors look like `{"error": {"code": "...", "message": "..."}}`.
- Every response has an `x-request-id` header. API responses are sent with `cache-control: no-store`. Pages and assets are sent with `no-cache`, so a browser revalidates them.
- A blocked request is a normal answer, not an error. It returns status 200 with `"decision": "blocked"`.

| Status | Meaning |
|---|---|
| 400 | Malformed or invalid input |
| 401 | Missing or invalid token, or missing or expired example session |
| 403 | Not allowed for this role, bad CSRF token, or origin not allowed |
| 404 | No such route, or no such job in your workspace or session |
| 409 | Idempotency key reused with a different request, stale policy version, or a run still in progress |
| 413, 415 | Body too large, or not `application/json` |
| 422 | Unknown scenario, policy, provider or tool, or a limit above the allowed maximum |
| 429 | Rate limit (`rate_limited`) or example quota (`example_quota_reached`) reached. Rate limits include `retry-after` |
| 503 | `overloaded`: on the Cloudflare deployment the platform could not hand the request to the ledger in time, so it was not processed. Includes `retry-after`. Wait and send the same request again, with the same `Idempotency-Key` where the route takes one. Under heavy load the body of this answer has been seen to arrive cut short, so recognise it by the status and the header |

## Official record

### GET /.well-known/vesuna.json

No sign-in. Returns the website, the X account, the repository and `token`, which is `null` or one object with `ticker`, `ca` (a lowercase contract address on Robinhood Chain, chain ID 4663), `chart` and `added`. `contracts` lists the same address or is empty. The page at `/links` shows this record. The file is part of the deployment, so it changes only with a release: `node scripts/fill-after-launch.ts <address> --ticker <TICKER>` writes it after reading the contract's symbol on chain, and `--clear` empties it. The API does not use a token.

## Anonymous example routes

No sign-in. A visitor gets a short-lived session and can replay one fixed scenario with a limit of their choice. Prices are simulated and the two providers, `example-model` and `example-data`, are in-process test doubles.

These routes had another prefix before the rename recorded in [CHANGELOG.md](../CHANGELOG.md). A request to a former path, with any method, is answered with 308 and a `Location` header giving the same path and query under `/api/example/`. The former paths are not listed by `GET /api`. The session cookie is scoped to `/api/example`, so a client should call the current paths directly.

### GET /api/example/session

Creates a session, or renews the CSRF token of the current one. Sets the `jb_example` cookie (`HttpOnly`, `SameSite=Strict`, path `/api/example`). Sessions last two hours.

```json
{ "mode": "simulated", "csrfToken": "...", "expiresAt": "2026-01-15T14:00:00.000Z" }
```

The token is tied to the session cookie. Asking again with the same cookie returns the same token.

### POST /api/example/jobs

Headers: the session cookie, `X-CSRF-Token` with the token from the session response, and `Idempotency-Key` (8 to 128 letters, digits, hyphens or underscores). If an `Origin` header is present it must match the server's own origin.

Body: `{ "scenarioId": "market-brief", "limitMicros": "500000" }`. The limit may be from `"0"` to `"10000000"`; a higher one is refused with 422 `limit_above_example_maximum`. A zero limit is accepted and blocks the first request. A session that has used all of its runs gets 429 `example_quota_reached`.

Returns 201 with the result of a fresh job: `mode`, `notice`, `jobId`, `createdAt` (UTC), `build`, `schemaVersion`, `scenario`, `currency`, `limitMicros`, `decision`, `operations`, `totals` and `statementUrl`.

- `decision.status` is `completed`, `blocked` or `incomplete`. A blocked decision names the step, the amount it needed, the amount available and the shortfall.
- Each operation lists its quoted maximum, state, confirmed and released amounts, and `dispatches`: the number of calls that reached the test adapter for it. A blocked operation has zero.
- `minimumLimitToCompleteMicros` appears only when the run did not complete. It can be computed because simulated charges are fixed.

Sending the same key and body again returns the stored result with status 200 and `idempotent-replayed: true`. The same key with a different body is a 409. Each new key creates a separate job, so changing the limit never rewrites an earlier result.

### GET /api/example/jobs/{id}

The answer the run gave when it was made, plus its `kind` (`replay` or `owner_review`). Only the session that created the run can read it. Any other session gets a 404, and a request with no session gets a 401. For an owner-review job this is the first view; the current one is on the review route.

### GET /api/example/jobs/{id}/statement

Query: `format=json` (default) or `format=csv`. Only the session that created the run can read it. Any other session gets the same 404 as for a run that does not exist. Responses are `private, no-store`.

The CSV repeats the mode on every row, so a filtered or cropped sheet still says whether the statement is simulated or live.

The same route serves the statement of an owner-review job.

## Owner-review example

One job that is blocked on its third call and then waits for a decision. It is separate from the replay above: a replay runs a fresh job per limit and never changes a limit, while an owner-review job keeps its ID from the first call to the statement. All routes use the example session cookie, and every POST needs the CSRF token. A job belongs to the session that started it; any other session gets a 404.

The visitor never receives a token and cannot name a role. The server acts as the operator on the request, continuation and stop routes and as the owner on the decision route, inside a disposable workspace that holds this one job. The ledger checks the owner role itself. A `role` or `actor` field in a body is an unknown field.

Every route below returns the same view of the job: `stage` (`operator_choice`, `owner_review`, `complete` or `stopped`), `limitMicros`, `policyVersion`, `limitHistory`, `totals`, `operations` with the calls seen per request, `lastBlocked`, `routes`, `proposal`, `pendingRequest`, `requests` and `statementUrl`.

### GET /api/example/review-options

The fixture dataset, questions and outputs the page offers, and the starting limit. No model reads the question and the dataset has no rows.

### POST /api/example/reviews

Header: `Idempotency-Key`. Body: `scenarioId` (`owner-review`), `questionId`, `outputId`. Creates the job at the starting limit, runs the model step and the data lookup, and asks for the third call on the preferred route. That request is refused and recorded. Returns 201, or 200 with `idempotent-replayed: true` for a repeated key.

### GET /api/example/reviews/{id}

The current view.

### POST /api/example/reviews/{id}/limit-requests

Body: `limitMicros`. The amount must equal `proposal.limitMicros` from the view, which is the current limit plus what the preferred route is short. Any other amount is a 409 `proposal_changed`. Asking changes no limit and sends nothing. Asking again for the same amount returns the same pending request. A request lapses after ten minutes.

### POST /api/example/reviews/{id}/decisions

Body: `requestId`, `decision` (`approve` or `reject`), `expectedPolicyVersion`. Approving raises the limit once and sends nothing. A repeat, a refusal or a lapsed request returns `"applied": false` and leaves the limit alone. A policy version that is no longer current is a 409 `policy_version_stale`.

### POST /api/example/reviews/{id}/continuations

Header: `Idempotency-Key`. Body: `routeId`, optional `price` (`listed` or `raised`). Gets a fresh quote and puts one new request to the ledger, which sends it only if the whole quoted maximum fits. The model step and the lookup are never repeated. A key that was used before returns the job as it is and sends nothing, so a request that was refused stays refused. `raised` switches on a simulated price change for the rest of the job. Refused with 409 while a limit request is pending, after the follow-up was sent, or after the job was stopped, and with 422 for a route the data policy excludes or that cannot produce the chosen output. A higher limit never changes either 422.

### POST /api/example/reviews/{id}/stop

Body: `{}`. Cancels the job. Nothing more can be sent.

### Routes in the view

Each route has a fixture model name, a provider, a quoted maximum, a constraint and a `status`: `eligible`, `needs_limit` (with `shortfallMicros`), `output_not_supported` or `policy_excluded`. `recommended` marks the eligible route with the lowest quoted maximum. `noEligibleRoute` is true when nothing fits. The recommendation is a price rule. No quality measurement stands behind it.

## Workspace API

Bearer token in the `Authorization` header. A token belongs to one member of one workspace. Tokens are stored as hashes and cannot be read back.

On a server started with `SELF_SERVE=on`, anyone can open a workspace over HTTP. Otherwise an operator creates workspaces and tokens with the admin command, `node src/admin.ts`, and `POST /v1/workspaces` answers 404.

### POST /v1/workspaces

No token. Body: `name` (2 to 80 characters). Returns 201 with `workspaceId`, `name`, `createdAt` and `tokens.owner` and `tokens.operator`. Each token is shown in this one response and never again. There is no email and no password. The owner token can replace either token. If both are lost, the workspace can be reached only through a wallet its owner linked beforehand, see [Wallet sign-in](#wallet-sign-in). When the request carries a wallet session and its `X-CSRF-Token`, the new workspace is linked to that wallet and `walletLinked` is `true`.

One address may open 5 workspaces an hour (429 `rate_limited`, with `Retry-After`). The server accepts 500 new workspaces in any 24 hours (429 `signups_paused`); a workspace deleted in that time still counts. Both caps are stored in the database, so a restart does not reset them. An IPv6 address is counted by its /64. The address is stored only as a keyed hash, for 24 hours. There is no bot check. The caps can be changed, see [configuration.md](configuration.md).

### POST /v1/workspace/deletion

Owner only. Body: `confirmWorkspaceId`, which must be the id of the workspace the token belongs to (400 `confirmation_mismatch` otherwise). Final: the workspace, its jobs, requests, limit requests, journal rows and tokens are removed in one transaction.

Refused with 409 `holds_open` while any request still holds money. Settle or release each one first.

Returns 200 with `workspaceId`, `deletedAt`, `removed` (counts of `jobs`, `operations`, `limitRequests`, `events`, `tokens`) and a `retention` note. Both tokens stop working with this call, so repeating it answers 401. What stays afterwards is in [retention.md](retention.md).

### GET /v1/workspace

Returns `workspaceId`, `name`, `role` (`owner` or `operator`), `createdAt` and the number of `jobs`.

### POST /v1/tokens

Owner only. Body: `role` (`owner` or `operator`). Revokes every token of that role and returns a new one, once. Use it to replace a lost token or cut off a leaked one. Replacing the owner token ends the token that made the call.

### Wallet sign-in

Only on a server where workspace sign-up is open; elsewhere these routes answer 404. It is a second way for a person in a browser to act as the owner of a workspace. Code and agents keep using tokens.

An account proves itself by signing a text. The server never asks a wallet for a transaction, holds no funds and reads nothing from any chain. Only plain account signatures are accepted (EIP-191 `personal_sign`); a contract account cannot sign in.

| Route | Access | What it does |
| ----- | ------ | ------------ |
| `POST /v1/wallet/challenges` | Open, 20 a minute per address | Body: `address`. Returns `nonce`, `message` and `expiresAt`. The message follows the Sign-In with Ethereum layout, names this site and the account, and expires after ten minutes |
| `POST /v1/wallet/sessions` | Open, 20 a minute per address | Body: `nonce`, `signature` (65 bytes as hex). Removes the challenge whatever the outcome, so one works once. Sets the `vs_wallet` cookie (`HttpOnly`, `SameSite=Strict`, path `/v1`, 24 hours) and returns `address`, `csrfToken`, `expiresAt` and the linked `workspaces`. 401 `signature_invalid` otherwise |
| `GET /v1/wallet/session` | Open | `available` and `signedIn`, and with a session the `address`, `csrfToken` and `expiresAt`. This one route also answers on a server without wallet sign-in, with `available: false`, because every page asks it for the Sign in button in its header |
| `GET /v1/wallet/links` | Wallet session | The workspaces linked to the account |
| `POST /v1/wallet/links` | Wallet session and the owner token of the workspace, together | Links that workspace to the account. A wallet holds 50 links at most (409 `wallet_links_full`) |
| `POST /v1/wallet/links/{workspaceId}/removal` | Wallet session | Removes one link. No token changes |
| `POST /v1/wallet/sign-out` | Wallet session | Ends the session |

"Wallet session" means the cookie together with the `X-CSRF-Token` header, on reads as well as writes. A request with an `Origin` other than this site is refused (403 `origin_not_allowed`).

With a wallet session, any `/v1` route that takes an owner token also accepts, in place of the `Authorization` header, the header `X-Workspace-Id` naming a linked workspace. The request then acts as that workspace's owner. A workspace the wallet is not linked to answers 404 `workspace_not_linked`. A request that carries an `Authorization` header is judged by its token alone. To recover a workspace whose tokens are lost, sign in with the linked wallet and call `POST /v1/tokens`.

### GET /v1/jobs

The workspace's 100 newest jobs, each with `jobId`, `clientRef`, `policyId`, `mode`, `status`, `createdAt`, the number of `requests` and `blocked` requests, and `budget`.

### POST /v1/jobs

Body: `policyId`, `clientRef`, `limitMicros`, and optionally `clientFeeMicros` and `deadline` (a full ISO 8601 instant with a zone, such as `2027-01-31T17:00:00Z`). The policy fixes the approved providers, allowed tools, data class and maximum limit. A caller cannot widen it, and a later limit change cannot go above the policy maximum either.

Returns 201 with `jobId`, `mode`, `policyId`, `policyVersion`, `status`, `currency` and `budget`.

The `caller-reported` policy is the one for real work on a hosted server. It accepts one more field, `providers`: a comma-separated list of up to 20 provider names (lowercase letters, digits, dots, hyphens) that the job may spend with. Without it the job accepts any provider name. Its maximum limit is `"100000000000"` ($100,000).

`mode` is `simulated` or `live` and comes from the policy. The `market-brief` policy creates a simulated job that may use the test doubles `example-model` and `example-data`. A caller-reported job is `live`, because its charges are real. The `live-model-brief` policy names a real provider and can be used only on a server where that provider was enabled by configuration. Elsewhere the call returns 422 `policy_unavailable`. See [live-provider.md](live-provider.md).

### POST /v1/jobs/{id}/reservations

For a caller-reported job. Ask before each paid request.

Header: `Idempotency-Key`. Body: `label`, `provider` (a name such as `openai`), `maxMicros` (the most this request can cost), and optionally `tool` (a model or endpoint name, default `request`) and `expiresInSeconds` (10 to 86400, default 600).

Returns 201, or 200 when the key was already decided, with `operationId`, `decision`, `state`, `reason`, `maximumMicros`, `heldMicros`, `balance`, `destination`, `policyVersion` and `replayed`.

- `"decision": "allowed"`: the full maximum is on hold and the state is `dispatching`. Make the request, then report it.
- `"decision": "blocked"`: nothing is held. `reason` is `over_limit`, `provider_not_approved`, `job_frozen`, `job_canceled` or `deadline_passed`. Do not make the request.

A blocked decision is stored under its key like any other. After a frozen job is reopened or a limit is raised, ask again with a new key.

The same key with the same body returns the same operation and holds nothing twice. The same key with another body is 409 `key_reused`. Any other kind of job answers 409 `not_caller_reported`.

### POST /v1/jobs/{id}/operations/{operationId}/settlement

For a caller-reported job. Body: `chargedMicros` and optionally `providerRequestId` (a plain identifier). Records the charge once and frees the unused part of the hold. Repeating it with the same values changes nothing. Different values are 409 `settlement_mismatch`.

A charge above the hold is recorded in full, `overcharged` is true and the job is frozen: every later reservation is blocked with `job_frozen` until the owner reopens the job with `POST /v1/jobs/{id}/resume`. Requests already allowed can still be settled or released while the job is frozen.

The charge is what your code says it was. Nothing checks it against the provider.

### POST /v1/jobs/{id}/operations/{operationId}/release

For a caller-reported job. Body: `{}`. Use it when the request failed or was never sent and cost nothing. The whole hold goes back to the budget.

A hold that is neither settled nor released stays held. It never expires on its own, because a request that may have been sent may have been billed.

### POST /v1/jobs/{id}/cancel

Owner only. Body: `{}`. A canceled job blocks every new reservation with `job_canceled`. Holds already granted stay until they are reported.

### POST /v1/jobs/{id}/publication

Owner only. Makes the statement of one job public and answers `201` with `publicId`, `url` (`/api/statements/{publicId}`) and `publishedAt`. The public id is random and is not the job id. Calling it again answers `200` with the same id. The public copy shows the workspace name, the job id, every line with its label, provider, amounts and provider request id, and nothing that opens the workspace. Publish only a job whose labels you are willing to show.

### POST /v1/jobs/{id}/publication/withdrawal

Owner only. Takes the statement back. The old address answers `404` from then on, and a later publication gets a new id. Deleting the workspace also removes its public statements.

### POST /v1/jobs/{id}/resume

Owner only. Reopens a job frozen by a charge above its hold. Body: `acknowledgedIncidents`, the number of entries in `incidents` on the job's statement. An operator gets 403 `owner_required`.

The job reopens only when that number equals the overcharges on record. If another one was reported in the meantime the answer is 409 `incidents_changed` and the job stays frozen: read the statement again and send the new number.

Nothing is undone. Every charge stays recorded in full, each overcharge stays in `incidents`, and the journal gains a `job.resumed` entry with the owner's id. Reopening adds no budget. If the charges now exceed the limit, `availableMicros` is negative and every request is blocked with `over_limit` until a higher limit is approved.

Returns 200 with `jobId`, `status`, `applied`, `acknowledgedIncidents` and `budget`. Repeating the call with the same number returns `"applied": false` and changes nothing. A job that is not frozen answers 409 `not_frozen`, and a canceled one 409 `job_canceled`. To close a frozen job instead, cancel it.

### POST /v1/jobs/{id}/operations

For simulated and live-provider jobs, where this server makes the request. A caller-reported job answers 409 `caller_reported_job`.

Header: `Idempotency-Key`. Body: `provider`, `tool`, `label`.

The provider is a registered name. There is no field for a URL, and an unregistered name is refused. The server asks the provider for a bounded quote, reserves the full maximum or blocks the request, dispatches it, and settles the bill. Credentials stay on the server. The test doubles have none.

Returns 200 with `operationId`, `decision` (`allowed` or `blocked`), `outcome`, `state`, `reason`, `maximumMicros`, `confirmedMicros`, `heldMicros`, `releasedMicros`, `balance`, `destination` and `policyVersion`.

If the provider's reply is lost, the state is `unknown` and the amount stays on hold. Repeating the request with the same key returns that operation and does not send it again.

### POST /v1/jobs/{id}/operations/{operationId}/reconcile

Asks the provider what happened to an operation in `unknown` state and records the answer. It never resends the request, and it is safe to call any number of times. A background pass does the same every 30 seconds for every open operation. It also releases a reservation that was never dispatched once it is two minutes old, since nothing was sent for it.

### POST /v1/jobs/{id}/amendments

Body: `limitMicros`, optional `expiresInSeconds` (60 to 86400, default 3600). Any member can ask. Asking changes nothing.

A requested limit above the policy maximum is refused with 422 `limit_above_policy_maximum`.

### POST /v1/jobs/{id}/approvals

Body: `amendmentId`, `decision` (`approve` or `reject`), `expectedPolicyVersion`. Owner only. The approval is applied once. Repeating it, or approving after expiry, returns `"applied": false` and leaves the limit alone.

### GET /v1/jobs/{id}/statement

Query: `format=json` or `format=csv`. Itemized by operation with a reconciliation status (`reconciled`, `reported_by_caller`, `pending`, `released_no_charge`, `not_applicable`), totals, limit history, limit requests with their decisions, incidents and an `omissions` list. `incidentReviews` lists each time the owner reopened the job after reading its overcharges, and `incidentsAwaitingReview` counts the overcharges no review has covered yet. In the CSV each limit request is a `limit_request` row with the requested limit, and the last two columns give its ID and the limit it was asked from. A request that was never answered stays `pending` in the statement, because the journal does not record time passing.

### POST /v1/jobs/{id}/operations/{operationId}/resolution

Owner only. Closes an operation in `unknown` state when the provider cannot report on it. Body: `outcome` (`charged` or `no_charge`), `chargedMicros` (required for `charged`) and optionally `providerRequestId` (a plain identifier). An operator gets 403 `owner_required`. An operation in any other state gets 409 `not_unknown`. The settlement or release event carries the owner's id.

`marginAfterApiChargesMicros` is the agreed fee minus reconciled model and tool costs. It is null while the fee is unknown, a charge is pending or an overcharge awaits the owner's review. It is not net profit.

## Status and proof

- `GET /status` reports the mode (`simulated`, `simulated-and-live` when a live provider is enabled on the server, or `workspaces-and-examples` when workspace sign-up is open), whether workspace sign-up is open (`workspaces.signUp` is `open` or `admin-command`), build, schema version, database health, registered providers with their kind, tested live integrations (none) and known limitations. Enabling a provider does not add it to the tested list.
- `GET /status` with an `Accept` header that includes `text/html` returns the status page instead. The page loads the same JSON.
- `GET /api/proof` reports the recorded checks for the build being served: `status` is `pending` (no evidence file), `passed`, `failed`, `incomplete`, `stale` (recorded for another commit) or `invalid` (unreadable, or a case listed twice). `problems` lists every reason the record is not a pass. Totals are recounted from the rows on each request and a duplicated or missing case counts as not run.
- `GET /api/example/scenario` lists the steps the example scenario will try and the highest limit the example job accepts.
- `GET /api` lists every API route the server answers, with a short description and who may call it. Its `mode` is `simulated`, or `workspaces-and-examples` when workspace sign-up is open. The `/v1` routes need a workspace token, and the example pages issue none.
- `GET /api/example/ledger` returns totals read from the ledger tables at request time: jobs by mode, operations by state with quoted, confirmed and released amounts and dispatch counts, and the size of the event journal. `checks` counts denied operations that were dispatched and jobs committed above their limit. Both should be zero, and both are counted from the rows. The answer names no job, session or actor.
- `GET /v1` returns the same list as `GET /api`.
- `GET /api/usage` returns totals for caller-reported jobs in workspaces opened on the server, counted from the tables at request time: workspaces, jobs, the sum of job limits, requests allowed and blocked, the quoted amount of blocked requests, and the number and sum of reported charges. Workspaces whose names start with "Automated check" come from `scripts/workspace-check.ts` and are counted apart in `automatedCheck`. `other` is everything else, which includes the project team's own use. A workspace needs no identity, so these are not counts of people, and charges are whatever callers reported. The answer names no workspace or job. The additional `activity` breakdown counts distinct workspaces with reservations. Prefixes `Automated check` and `Vesuna team` identify self-labelled checks and team workspaces. The remaining group is unclassified. `reportedCost` requires a positive settlement. `costAndBlockOnSameJob` also requires an over-limit refusal on that job. `multipleJobsWithCost` requires positive settlements on two distinct jobs. These are cumulative counts over stored jobs, including experiments.
- `GET /api/statements` lists the statements their owners made public, newest first, up to 50. `GET /api/statements/{publicId}` returns one, read from the ledger at request time, in the shape of `GET /v1/jobs/{id}/statement` plus a `publication` object. Neither needs a token.
- `GET /api/proof` also carries `source`, with the repository, the commit page and the commit's checks page on GitHub, when the evidence names a full commit id.
- `GET /api/live-run` returns the record of one paid request to Replicate, made once on a local ledger on 2026-12-23: the provider's prediction ID, the statement with one settled line and one denied line, and what the record does not show. It was not made by the hosted example pages, and the amount has not been checked against an invoice. `/status` and `/api/proof` each carry a short pointer to it (`recordedLiveRuns`, `recordedLiveRun`), kept apart from the tested integrations and the recorded checks.

## Pages

`GET /`, `GET /dashboard` (the workspace dashboard; `GET /app` redirects to it), `GET /developers`, `GET /review`, `GET /proof` and `GET /status` (for browsers) return HTML. `GET /assets/{file}` serves a fixed list of files, including the captioned walkthrough, the link-preview image and the ink mark used on the statement. Each page carries Open Graph and card tags; set `PUBLIC_ORIGIN` to a bare origin such as `https://example.com` to make their addresses absolute, otherwise they are paths. Pages carry a Content-Security-Policy that allows only same-origin scripts, styles and requests.

## What leaves the service

Statements and API responses contain only fields this service produced, plus the operation label. Not included: prompts, model outputs, client documents, credentials, full provider responses, and free-text failure detail from a provider. A provider failure message is replaced by the code `provider_reported_failure`.

In CSV, any text cell that a spreadsheet would treat as a formula gets a leading apostrophe.

The request log records the route template, status, duration and identifiers. It does not record bodies, tokens, cookies or query strings.

## Data kept

- Example sessions and the index of their runs are deleted after the session expires. Once that happens the statements cannot be fetched.
- The ledger rows of an example run stay. They hold random identifiers and the fixed scenario, and no visitor input other than the chosen limit.
- Ledger events cannot be edited, and cannot be deleted one by one. They go only when their whole workspace is deleted.
- A wallet that signs in leaves its account address in the session record for 24 hours, and in a link record for as long as the link and its workspace exist. The session cookie is stored as a hash. No signature and no key is stored.
- A workspace keeps its name, its jobs' client references, and each request's label, provider name, tool name, amounts and the provider request id you send. Do not put client names or secrets in those fields. The owner can delete the workspace with `POST /v1/workspace/deletion`. What that removes and what stays is in [retention.md](retention.md).

## Limits of this stage

- Request rate limits are held in memory and reset on restart. The two sign-up caps are stored and outlast a restart. On Node behind a proxy they need `TRUSTED_PROXY_HOPS`. On Cloudflare they are keyed on the `CF-Connecting-IP` header and reset whenever the platform evicts or restarts the Durable Object.
- All requests go through one queue: the database runs one statement or one transaction at a time. On Cloudflare that queue is a single Durable Object in one region.
- Job creation is not idempotent. A retried `POST /v1/jobs` creates a second job.
- An example run that fails midway frees its key, and the retry starts a new job.
