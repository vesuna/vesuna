# Threat model

Scope: the service as built, on Node and in the local Workers runtime. Nothing is deployed, so no control here has been exercised on a host. It is a list of what the design defends against, how, which test shows it, and what is not defended. It is not an audit.

## Assets

- The job limit and the ledger balance.
- The event journal.
- Job data of one workspace or one example session.
- The honesty of exports and of the proof page.

## Threats and controls

| Threat | Control | Shown by |
| ------ | ------- | -------- |
| Two requests spend the same remaining balance | One transaction at a time on a single-writer database. In the Durable Object, also one event at a time and a database only the object can reach | C07 with 100 trials on Node, the engine checks in `tests/engine.test.ts`, and `npm run cf:check` with 100 trials inside a Durable Object (local runtime) |
| A retried request is charged or sent twice | Unique key per job with a payload fingerprint, dispatch permit granted once | C08, C09, C10 |
| A lost reply leads to a blind resend | Outcome stays unknown and the amount stays on hold until the provider confirms | C11, C12, C13 |
| A request with no price ceiling is sent | Unbounded or expired quotes are refused before dispatch | C14 |
| A bill above the reservation is hidden | Recorded in full, job frozen, incident written | C15 |
| An operator raises their own limit | Only an owner approves, bound to job, amount, policy version and expiry | C16, C17, C18 |
| One workspace reads another's job | Every query is scoped by workspace, and a foreign job answers like a missing one | C19 |
| A local-only job falls back to a hosted provider | Policy check blocks it, with no request made | C20 |
| A secret or prompt leaves in an export or log | Reason allowlist, fixed export fields, logs without bodies, tokens, cookies or query strings | C21 |
| A CSV cell runs as a spreadsheet formula | Leading apostrophe on formula-like text | C21 |
| A canceled job is still dispatched | Job state checked again when the dispatch permit is taken | C22 |
| A visitor to the example pages acts as an owner outside them | No token is issued and no role is read from a request. The owner in the review is a member of a disposable workspace that holds one job, reachable only through that visitor's session. The ledger checks the role on every decision | Owner-review API tests |
| A higher limit is used to reach a provider the policy excludes | Routes are filtered by the job's approved providers and tools, and the ledger refuses such a request whatever the balance | Owner-review API tests |
| The proof page shows a pass it has not earned | Commit and tree checked on each request, one row per case, case results worked out again from test rows, nested tests recorded | C23 |
| Another site starts example runs for a visitor | SameSite=Strict cookie, CSRF header, origin check | Example API tests |
| A page loads or sends something to another origin | Content-Security-Policy with same-origin sources only, no inline script | Static and browser tests |
| Server text is injected into the page as markup | DOM built with `textContent` | Code review, decision 0004 |
| A path reaches a file outside `web/` | Assets come from a fixed table of names | Static tests |
| A large or malformed request stops the server | 16 KB body cap, own-field shape check, request timeouts, a 400 for a request target that is not a URL | API tests |
| A limit change goes past the policy ceiling | The policy maximum is checked on amendments as well as on creation | API tests |
| A provider echoes content into its request id | The id is exported only when it is a plain identifier | C21 |
| Real spending is switched on by accident | Live calls need a provider name, a fixed acknowledgment string, a key, dated prices and a cap. A partial set stops the server | Live adapter tests |
| A stray variable redirects the provider key | The API address is fixed in code and passed to the client explicitly | Code review, decision 0005 |
| The provider key appears in a log, an error or an export | Configuration errors name the variable only. The request log and statements never hold it | Live adapter tests |
| A visitor to the public example pages triggers a real charge | Example routes build their own test doubles and simulated-price policies do not approve the live provider | Live adapter tests |
| Many jobs together spend more than was approved | Provider-wide cap checked before every live dispatch, counting confirmed charges and open holds | Live adapter tests |
| A live request is billed twice after a lost reply | The client never retries and the reconciler never resends. The hold stays until an owner closes it | Live adapter tests |
| An operator closes a lost request in their own favor | Manual resolution is owner-only and the event carries the owner's id | Live adapter tests |
| A client forges its address to dodge rate limits | On Node, only the entry written by a trusted proxy is used, counted from the right. On Cloudflare, the `CF-Connecting-IP` header, which the platform sets and overwrites | Admin tests for Node. The Cloudflare header has not been observed on a deployment |
| A signature made for another site, or an old one, is replayed to sign in | The signed text names this site's host, carries a random nonce the server issued and stored, and expires after ten minutes. The nonce is removed at the first attempt, right or wrong | `tests/api-wallet.test.ts` |
| Another site uses a visitor's wallet session | The cookie is `SameSite=Strict` and `HttpOnly`, and every request under it, reads included, needs a CSRF header derived from the cookie. A foreign `Origin` is refused | `tests/api-wallet.test.ts` |
| A wallet reaches a workspace it does not own | A link is written only with the workspace's owner token and the wallet session in one request, or when the wallet's own session opens the workspace | `tests/api-wallet.test.ts` |
| Parallel example runs exceed the session quota | Quota counted and key claimed in one transaction, which runs alone | Example API tests |

## Not defended

- Spending outside this service. A direct call with a separate provider key is invisible to the ledger.
- A dishonest provider. The ledger trusts the provider's confirmed charge and its record of a request.
- Database administrators. Someone who can write to the SQLite file, or who holds the Cloudflare account, can drop the triggers that protect the journal.
- The Cloudflare account. Whoever controls it can deploy other code in front of the same database, read it and change it. Account access and its sign-in protection are outside this repository.
- Distributed abuse. Rate limits are counters in memory. On Node they reset when the process restarts. On Cloudflare they reset whenever the platform evicts or restarts the Durable Object, which the service does not control.
- Load. One Durable Object holds the whole service, so every request waits in one queue in one region. A flood of slow requests delays everyone. In the local Workers runtime the queue served about 200 to 300 requests a second and waits passed 5 seconds with 1,000 agents; on an isolated Worker 500 agents ran clean and 1,000 agents had 13% to 28% of their requests refused as overloaded, with no job above its limit. The public Worker has not been load tested.
- A linked wallet. Whoever controls a linked account's key is an owner of the workspace: they can replace both tokens and delete it. A wallet tricked into signing the sign-in text on a look-alike site that relays it within ten minutes would also sign that site in; the text names the real host so the person can see it, and nothing more protects them. Contract accounts cannot sign in. Sign-in has been exercised with a stand-in wallet in one browser, and the owner reports one sign-in with the MetaMask extension in Chrome on a desktop. No other wallet and no phone wallet has been tried.
- Token lifecycle. Workspace tokens have no expiry. Anyone who can run commands on the server can issue one.
- Transport. The Node server speaks HTTP on loopback, and TLS and the `Secure` cookie flag are deployment settings there. On Cloudflare the platform terminates TLS and the cookie is always marked `Secure`. Neither has been exercised on a host.
- Amounts beyond the exact range. Durable Object storage returns integers as JavaScript numbers. A single amount is capped at 10^15 microdollars and a larger one is refused when written, but the sum the provider spend cap reads across all jobs is only assumed to stay under 2^53 microdollars.
- A wrong price table. Live charges are computed from prices a person entered. Nothing checks them against the provider.
- A dishonest or mistaken owner resolution. The amount an owner enters for a lost request is recorded as given.
- The provider account itself. A leaked key can be used outside this service, where neither the job limit nor the provider cap applies.
