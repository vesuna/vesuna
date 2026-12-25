# Release checklist

Three gates. A box is ticked only from an observed result, with the commit it was observed on.

## Local candidate

- [ ] `npm ci && npm run check` passes from a clean clone with zero skipped tests
- [ ] `npm run evidence` reports 34 of 34 cases for the candidate commit
- [ ] Evidence run repeated on the SQLite version. It has not been run since the move from Postgres
- [ ] `npm run cf:check` passes for the candidate commit: six engine checks inside a Durable Object and the example check against the locally served Worker
- [ ] `/proof` on the candidate commit shows the pass, and shows stale after any further commit
- [ ] The example job gives blocked, completed, blocked, completed at $0.50, $0.53, $0.44 and $0.60 at all five widths
- [ ] Web, command-line replay and statement export agree on every figure
- [ ] `npm run scan` finds no secret, private path or planning note in tracked files
- [ ] README, status page, limitations and changelog describe the same capabilities
- [ ] Someone who did not write the code has followed the README from a clean clone and their findings are resolved or listed

## Public example pages

Needs the owner's approval for each item marked (owner).

- [x] Product name chosen by the owner: Vesuna. Package name, cookie names and API fields keep their technical identifiers
- [ ] Trademark, domain and account availability for the name confirmed (owner)
- [x] License chosen by the owner: MIT. `LICENSE` added
- [x] `SECURITY.md` names the reporting channel: GitHub private vulnerability reporting
- [x] Private vulnerability reporting is switched on in the repository settings
- [x] Commit author identity decided by the owner: commits are made by the organization's bot
- [x] Repository pushed to GitHub and CI has passed there on Linux
- [x] Repository made public (owner)
- [x] Hosting chosen by the owner: Cloudflare, one Worker in front of one Durable Object
- [x] Cloudflare account and public address chosen (owner): `vesuna.app`
- [x] First Cloudflare deploy made on 2026-12-22, example pages only, no live provider variable and no secret
- [x] Hosted example check: `node scripts/example-check.ts https://vesuna.app` passed once on 2026-12-22 against build `e171b78926a8`
- [x] `BUILD_ID` and `PUBLIC_ORIGIN` set on the deploy, and `/status` on the host shows the deployed build
- [x] `www.vesuna.app` redirects to the public address
- [x] `HEAD` answered for pages and the status, and refused where a `GET` would open a session
- [ ] The `Secure` cookie and the client address from `CF-Connecting-IP` observed on the host
- [ ] Request rate limits moved out of the Durable Object's memory, or the reset on eviction accepted in writing. The sign-up caps are stored
- [ ] A bot check on sign-up, or open sign-up from scripts accepted in writing
- [ ] The single Durable Object (one region, one queue of requests) accepted in writing as the capacity limit, or the ledger split by workspace
- [ ] A way to create a workspace and issue a token on Cloudflare, or the hosted service accepted in writing as example pages only
- [x] Rollback rehearsed in the local Workers runtime (`node scripts/rollback-rehearsal.ts`)
- [ ] Backup, restore and the platform's rollback command rehearsed on an isolated Worker, as described in `docs/rollback.md`
- [ ] Load measured on an isolated Worker. Local runtime numbers are in `docs/deployment.md`
- [ ] Retention choices in `docs/retention.md` decided by the owner
- [ ] Data retention for example sessions stated on the site
- [ ] The hosted example pages pass the same four-amount check signed out, from a clean browser
- [ ] Container image built and started once on the SQLite version, if the Node deployment is going to be offered. It has not been built since the change
- [ ] Evidence for the hosted commit is published with the release

## Public promotion

- [ ] Repository scan by an external tool run on the published repository, result and date recorded as observed
- [ ] External repository scan repeated on the SQLite version. An earlier result applies to the Postgres version and is not carried over
- [ ] External check of the product link or post run, result recorded as observed
- [ ] Every sentence in every draft post matched to evidence in this repository
- [ ] No claim of live providers, customers, savings, privacy guarantees or uptime without a recorded result

## Paid pilot

- [x] A live provider adapter written against `docs/live-adapter-requirements.md`, tested on a local stand-in (see `docs/live-provider.md`)
- [ ] Provider data terms reviewed for the intended use (owner)
- [ ] First paid call made under a written spend approval, and its computed charge compared with the provider's usage record
- [ ] A team-funded live run reconciled against the provider's bill, with an approved spending cap
- [ ] Incident procedure written and rehearsed
- [ ] An independent operator has reproduced a job statement
