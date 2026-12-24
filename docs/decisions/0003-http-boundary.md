# 0003: HTTP boundary

## Decision

One HTTP request handler with no web framework, in front of the existing ledger. It was written for a Node process, and since [0006](0006-sqlite-and-durable-object.md) the same handler also runs inside a Cloudflare Durable Object through a small adapter. Two surfaces: anonymous example routes bound to a cookie session, and a workspace API with bearer tokens.

## Rules

- The ledger decides. Handlers validate input, resolve the caller and shape the answer. They never compute a balance.
- Upstreams are named, never addressed. A request picks a provider from a registry in the code. No route accepts a URL.
- Jobs are created from named policies. The policy sets providers, tools, data class and the highest limit.
- Unknown request fields are rejected. A prompt or document cannot be stored by accident, because there is no field to put it in.
- A job outside the caller's workspace or session answers exactly like a job that does not exist.
- Example mutations need three things: a `SameSite=Strict` cookie, a CSRF token in a header, and a matching origin when the browser sends one.
- The idempotency key for an example run is claimed in the database before the run starts, so parallel requests with one key produce one job.
- For operations, a retry is matched on what the caller sent (provider, tool, label), not on the quote, because the server fetches the quote again each time.
- Free text that did not originate in this service is treated as unsafe to export. Provider failure messages and operator notes leave only as generic codes.

## Why no framework

The surface is eleven routes. Routing, body limits and headers fit in one small file that can be read in full, and there is one less dependency to audit.

## Known limits

- Rate limiting is in memory. More than one process would need a shared store.
- On Node the client address comes from the socket. Behind a proxy this must be replaced by a trusted forwarded address, configured explicitly with `TRUSTED_PROXY_HOPS`. On Cloudflare it comes from the `CF-Connecting-IP` header, which the platform sets (see [0006](0006-sqlite-and-durable-object.md)).
- Tokens have no expiry and no self-service issuance yet.
- The reconciler treats a provider with no record of a request as still unknown. Releasing such a hold needs a rule per provider about how long its records can lag.
