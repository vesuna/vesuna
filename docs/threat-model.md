# Threat model

Scope: the local sandbox as built. It is a list of what the design defends against, how, which test shows it, and what is not defended. It is not an audit.

## Assets

- The job limit and the ledger balance.
- The event journal.
- Job data of one workspace or one sandbox session.
- The honesty of exports and of the proof page.

## Threats and controls

| Threat | Control | Shown by |
| ------ | ------- | -------- |
| Two requests spend the same remaining balance | Job row lock inside the reserving transaction | C07, 100 trials |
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
| A sandbox visitor acts as an owner outside the sandbox | No token is issued and no role is read from a request. The owner in the review is a member of a disposable workspace that holds one job, reachable only through that visitor's session. The ledger checks the role on every decision | Owner-review API tests |
| A higher limit is used to reach a provider the policy excludes | Routes are filtered by the job's approved providers and tools, and the ledger refuses such a request whatever the balance | Owner-review API tests |
| The proof page shows a pass it has not earned | Commit and tree checked on each request, one row per case, case results worked out again from test rows, nested tests recorded | C23 |
| Another site starts sandbox runs for a visitor | SameSite=Strict cookie, CSRF header, origin check | Sandbox API tests |
| A page loads or sends something to another origin | Content-Security-Policy with same-origin sources only, no inline script | Static and browser tests |
| Server text is injected into the page as markup | DOM built with `textContent` | Code review, decision 0004 |
| A path reaches a file outside `web/` | Assets come from a fixed table of names | Static tests |
| A large or malformed request stops the server | 16 KB body cap, own-field shape check, request timeouts, a 400 for a request target that is not a URL | API tests |
| A limit change goes past the policy ceiling | The policy maximum is checked on amendments as well as on creation | API tests |
| A provider echoes content into its request id | The id is exported only when it is a plain identifier | C21 |
| Parallel sandbox runs exceed the session quota | Quota counted and key claimed under a lock on the session row | Sandbox API tests |

## Not defended

- Spending outside this service. A direct call with a separate provider key is invisible to the ledger.
- A dishonest provider. The ledger trusts the provider's confirmed charge and its record of a request.
- Database administrators. Someone with direct database rights can drop the triggers that protect the journal.
- Distributed abuse. Rate limits are per process, in memory, keyed by socket address, and reset on restart. They are not correct behind a proxy.
- Token lifecycle. Workspace tokens have no expiry and can be issued only from code.
- Transport. The server speaks HTTP on loopback. TLS and the `Secure` cookie flag are deployment concerns that have not been exercised.
- Holds whose provider has no record of a dispatched request stay on hold until an operator acts. There is no route for that yet.
