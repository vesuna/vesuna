# Limitations

What this build does not do, stated plainly. The status page serves a shorter version of this list.

## Not built

- No live call has been made. A live adapter exists and is tested against a local stand-in only. No real key has been used and no charge has been compared with an invoice. By default every provider is an in-process test double with fixed, simulated prices.
- The hosted deployment is new and thinly tested. The Worker and the Durable Object were deployed to Cloudflare once, on 2026-12-22, serving the signed-out example pages at `https://vesuna.app`. One hosted check passed (`scripts/example-check.ts`: status, a session, the four example budgets, one job for one key sent twice, a stranger refused the statement). Nothing else has been observed on the host: no browser test, no load, no eviction, no rollback. Load and rollback have been rehearsed in the local Workers runtime only, see [rollback.md](rollback.md).
- The container image is one container with a SQLite file on a volume. It has only ever been built in CI, and it has not been built since the move to SQLite. The staging compose file was deleted.
- Workspaces on the hosted server are caller-reported only. Your code calls the provider and reports the charge. The server does not call a provider for you, does not see your provider key, and does not check a reported charge against anything.
- Open sign-up has no bot check. It is held back by two stored caps: 5 workspaces an hour from one address (one /64 for IPv6) and 500 a day in total. Someone with many addresses can still use up the daily cap, which pauses sign-up for everyone until the next day.
- A workspace can be deleted by its owner, at once and for good. It cannot be exported as a whole. One that never got a job is removed after 30 days, and so is each example run. See [retention.md](retention.md).
- One token can create jobs and requests without a cap on how many rows it stores. Only the per-minute request limit slows it.
- No customers, no pilot, no measured saving.
- No external review result is claimed for this version.
- No email, no password and no login. A workspace is an owner token and an operator token. The owner token can replace either one. If both are lost, the workspace cannot be reached and nobody can restore it.
- No local-only processing. A job with a local-only policy is blocked, because no local runner exists.

## Boundary of the limit

- The limit covers requests routed through this service. A call made with a separate provider key is outside it.
- On a caller-reported job the limit is a decision, not a barrier. It holds only if your code asks before each request and does not send a blocked one.
- A hold on a caller-reported job that is never settled or released stays held and keeps that part of the budget unavailable.
- A ceiling needs a bounded maximum price from the provider. A request with only an estimate is refused.
- A blocked request has no cost. Its quoted maximum is a ceiling on one request and is never counted as money saved.

## Limits of the hosted design

- One Durable Object holds the whole service. That is one region and one queue of requests, and it is the capacity limit. Load has been measured only in the local Workers runtime on a developer machine: about 300 requests a second with 200 agents and about 200 a second with 1,000 agents, where half the reservations waited more than 5 seconds. On an isolated Worker, from one client machine, 500 agents ran clean at about 200 requests a second, and with 1,000 agents Cloudflare refused 13% to 28% of the requests as overloaded. No job went above its limit in those runs, but refused settlements left holds open. In four later runs where the callers waited and repeated, nearly every refused request got through; three of the four still left a few holds open, because some busy answers arrived with the body cut short and the script did not repeat them. The numbers are in [rollback.md](rollback.md). The public Worker has not been load tested. Splitting by workspace is future work.
- Request rate limits and counters are in the object's memory. They reset when the platform evicts or restarts the object. The sign-up caps are stored in the database and do not.
- Durable Object storage returns integers as JavaScript numbers. Amounts are capped at 10^15 microdollars (one billion dollars), which is inside the exact range, and a larger value is refused when it is written. The sum across all jobs that the provider spend cap reads is assumed to stay under 2^53 microdollars.
- There are no row locks and no second connection. Every statement waits for the one before it.
- No backup of the Durable Object's database is set up, and no restore has been rehearsed. A rollback has been rehearsed in the local Workers runtime, not with the platform's command. See [rollback.md](rollback.md).
- Code rolled back to before job reopening still shows a reopened job as `frozen` on its statement, while the job list and every budget decision treat it as open.
- The evidence run (34 acceptance cases) has not been repeated since the move from Postgres to SQLite.

## Known gaps in what is built

- Link previews have only been checked locally: the tags and the image are served, but no platform has fetched them because nothing is hosted. Without `PUBLIC_ORIGIN` the tags hold paths, which most platforms will not resolve. The preview image shows the mark and the name only.
- The name Vesuna is the owner's choice for this build. No trademark search, domain registration or account registration stands behind it, and an unrelated npm package already uses the name. The package here stays `job-budget` and is not published.
- Wallet sign-in has been run with a stand-in wallet that signs with a published development key, in one desktop browser. On the public site the owner reports one sign-in with the MetaMask extension in Chrome on a desktop. No other wallet extension and no phone wallet has been tried, and the links that open a phone wallet's own browser are written from each wallet's documentation and are untested. Contract accounts (smart wallets) cannot sign in. Wallets that connect only through a relay service are not offered, because the pages load nothing from other sites.
- `POST /v1/jobs` is not idempotent. A retried call creates a second job.
- A workspace with no linked wallet has no recovery when both tokens are lost.
- A job frozen by an overcharge is reopened by its owner through the API only. The dashboard at `/dashboard` has no button for it, and none for deleting the workspace.
- A reservation that was never dispatched is released automatically after two minutes. A dispatched request with no provider record stays on hold until a workspace owner closes it by hand.
- Live charges are this service's arithmetic: reported token usage times a price table someone typed in. They are not read from an invoice, and they do not include tax.
- The live adapter discards the model's answer. It shows the cost control around a real call and nothing else.
- The provider spend cap counts only what this database recorded. Another deployment using the same key is outside it.
- A live job uses fixed prompts. There is no way to send your own text to the model.
- The test doubles keep their records in memory. After a restart, or after the platform evicts the Durable Object, they have no record of earlier requests, so any outcome that was still unknown stays on hold.
- The operation label is chosen by the caller and appears in statements as written. A caller who puts a prompt or a secret in a label will see it in the export.
- The local-only case is shown by zero calls to the provider adapters and a visible reason. The code has no telemetry or other outbound channel, and no test watches the network to prove that.
- A malformed request, an oversized body and a slow client are handled. A deliberate flood is not.
- Request rate limits live in memory and reset on restart. On Node behind a proxy every limit keyed on the address is correct only when `TRUSTED_PROXY_HOPS` matches the real number of proxies.
- Workspace tokens do not expire.
- The comparison page replays one scenario. The visitor chooses only the limit.
- The owner review on `/review` is a simulation. One visitor plays the operator and the owner of a disposable job. It shows what each decision does to the ledger; it does not show two people, sign-in, or a notification reaching an owner.
- Routes on `/review` are fixtures. The model names are invented, no model runs, the dataset has no rows and the question is never answered. The recommendation is the lowest quoted maximum among routes that fit, and no quality comparison between routes exists.
- The price change on `/review` is switched on by the visitor. It stands in for a provider changing its quote; no provider is involved.
- Cases C25 to C34 were written alongside the owner-review code, from the owner's brief for that flow. C01 to C24 came from the original acceptance list.
- The `/review` page remembers its job per browser tab. A new tab starts without it, although the session can still reach the job.
- A limit request that lapses unanswered is shown as lapsed on `/review` but stays `pending` in the exported statement until someone tries to decide it.
- The pages ship two font families as files, Inter and Newsreader, under their own licenses in `docs/licenses/`. No font is loaded from another site.
- The SQLite version has been run on macOS on Apple silicon only. Linux x64 ran the Postgres version in CI, and CI has not run since the change.
- The evidence file records pass, fail and skip per test. It does not record the trial count of the race test or a per-case log link.
- Evidence is kept for the latest run only. There is no history of earlier runs.
- The browser tests need an installed Google Chrome.
- Print output has been checked through print-media emulation, not on paper or in a saved PDF.
- No screen reader has been used on the page. Roles, names, focus order and the live region were checked through the accessibility tree and keyboard tests.
