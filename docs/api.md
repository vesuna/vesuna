# HTTP API

Local sandbox. Every provider behind this API is an in-process test double with simulated prices. Nothing here contacts an external service or charges anyone.

Start it with `npm run dev`. It listens on `http://127.0.0.1:8787` and uses a disposable database that is deleted on exit.

## Conventions

- Amounts are integer microdollars sent as decimal strings. One US dollar is `"1000000"`. The only currency is USD.
- Request bodies are JSON objects of at most 16 KB. A field that is not listed for a route is rejected with `field_unknown`.
- Errors look like `{"error": {"code": "...", "message": "..."}}`.
- Every response has an `x-request-id` header. API responses are sent with `cache-control: no-store`. Pages and assets are sent with `no-cache`, so a browser revalidates them.
- A blocked request is a normal answer, not an error. It returns status 200 with `"decision": "blocked"`.

| Status | Meaning |
|---|---|
| 400 | Malformed or invalid input |
| 401 | Missing or invalid token, or missing or expired sandbox session |
| 403 | Not allowed for this role, bad CSRF token, or origin not allowed |
| 404 | No such route, or no such job in your workspace or session |
| 409 | Idempotency key reused with a different request, stale policy version, or a run still in progress |
| 413, 415 | Body too large, or not `application/json` |
| 422 | Unknown scenario, policy, provider or tool, or a limit above the allowed maximum |
| 429 | Rate limit or sandbox quota reached. Rate limits include `retry-after` |

## Anonymous sandbox

No sign-in. A visitor gets a short-lived session and can replay one fixed scenario with a limit of their choice.

### GET /api/sandbox/session

Creates a session, or renews the CSRF token of the current one. Sets the `jb_sandbox` cookie (`HttpOnly`, `SameSite=Strict`, path `/api/sandbox`). Sessions last two hours.

```json
{ "mode": "sandbox", "csrfToken": "...", "expiresAt": "2026-01-15T14:00:00.000Z" }
```

The token is tied to the session cookie. Asking again with the same cookie returns the same token.

### POST /api/sandbox/jobs

Headers: the session cookie, `X-CSRF-Token` with the token from the session response, and `Idempotency-Key` (8 to 128 letters, digits, hyphens or underscores). If an `Origin` header is present it must match the server's own origin.

Body: `{ "scenarioId": "market-brief", "limitMicros": "500000" }`. The limit may be from `"0"` to `"10000000"`. A zero limit is accepted and blocks the first request.

Returns 201 with the result of a fresh job: `mode`, `notice`, `jobId`, `createdAt` (UTC), `build`, `schemaVersion`, `scenario`, `currency`, `limitMicros`, `decision`, `operations`, `totals` and `statementUrl`.

- `decision.status` is `completed`, `blocked` or `incomplete`. A blocked decision names the step, the amount it needed, the amount available and the shortfall.
- Each operation lists its quoted maximum, state, confirmed and released amounts, and `dispatches`: the number of calls that reached the test adapter for it. A blocked operation has zero.
- `minimumLimitToCompleteMicros` appears only when the run did not complete. It can be computed because sandbox charges are fixed.

Sending the same key and body again returns the stored result with status 200 and `idempotent-replayed: true`. The same key with a different body is a 409. Each new key creates a separate job, so changing the limit never rewrites an earlier result.

### GET /api/sandbox/jobs/{id}/statement

Query: `format=json` (default) or `format=csv`. Only the session that created the run can read it. Any other session gets the same 404 as for a run that does not exist. Responses are `private, no-store`.

The CSV repeats the mode on every row, so a filtered or cropped sheet still says it is a sandbox statement.

## Workspace API

Bearer token in the `Authorization` header. A token belongs to one member of one workspace. Tokens are stored as hashes and cannot be read back. There is no public way to obtain one yet: they are issued in code for tests.

### POST /v1/jobs

Body: `policyId`, `clientRef`, `limitMicros`, and optionally `clientFeeMicros` and `deadline` (a full ISO 8601 instant with a zone, such as `2027-01-31T17:00:00Z`). The policy fixes the approved providers, allowed tools, data class and maximum limit. A caller cannot widen it, and a later limit change cannot go above the policy maximum either.

Returns 201 with `jobId`, `mode`, `policyId`, `policyVersion`, `status`, `currency` and `budget`.

### POST /v1/jobs/{id}/operations

Header: `Idempotency-Key`. Body: `provider`, `tool`, `label`.

The provider is a registered name. There is no field for a URL, and an unregistered name is refused. The server asks the provider for a bounded quote, reserves the full maximum or blocks the request, dispatches it, and settles the bill. Credentials would stay on the server. The current doubles have none.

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

Query: `format=json` or `format=csv`. Itemized by operation with a reconciliation status (`reconciled`, `pending`, `released_no_charge`, `not_applicable`), totals, limit history, incidents and an `omissions` list.

`marginAfterApiChargesMicros` is the agreed fee minus reconciled model and tool costs. It is null while the fee is unknown, a charge is pending or an incident is open. It is not net profit.

## Status and proof

- `GET /status` reports the mode, build, schema version, database health, registered providers, tested live integrations (none) and known limitations.
- `GET /status` with an `Accept` header that includes `text/html` returns the status page instead. The page loads the same JSON.
- `GET /api/proof` reports the recorded checks for the build being served: `status` is `pending` (no evidence file), `passed`, `failed`, `incomplete`, `stale` (recorded for another commit) or `invalid` (unreadable, or a case listed twice). `problems` lists every reason the record is not a pass. Totals are recounted from the rows on each request and a duplicated or missing case counts as not run.
- `GET /api/sandbox/scenario` lists the steps the sandbox scenario will try and the highest limit the sandbox accepts.

## Pages

`GET /`, `GET /proof` and `GET /status` (for browsers) return HTML. `GET /assets/{file}` serves a fixed list of five files. Pages carry a Content-Security-Policy that allows only same-origin scripts, styles and requests.

## What leaves the service

Statements and API responses contain only fields this service produced, plus the operation label. Not included: prompts, model outputs, client documents, credentials, full provider responses, and free-text failure detail from a provider. A provider failure message is replaced by the code `provider_reported_failure`.

In CSV, any text cell that a spreadsheet would treat as a formula gets a leading apostrophe.

The request log records the route template, status, duration and identifiers. It does not record bodies, tokens, cookies or query strings.

## Data kept

- Sandbox sessions and the index of their runs are deleted after the session expires. Once that happens the statements cannot be fetched.
- The ledger rows of a sandbox run stay. They hold random identifiers and the fixed scenario, and no visitor input other than the chosen limit.
- Ledger events cannot be edited or deleted.

## Limits of this stage

- Rate limits are held in memory per process and reset on restart.
- Job creation is not idempotent. A retried `POST /v1/jobs` creates a second job.
- A sandbox run that fails midway frees its key, and the retry starts a new job.
