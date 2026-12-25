# Deployment

**Deployed once, on 2026-12-22, serving the signed-out example pages, at `https://vesuna.app`.** The steps on this page were followed for that deploy. It is the only one so far, so treat the page as lightly tested. If the hostname already has a DNS record, the custom domain is refused until that record is deleted.

## Shape

One Worker in front of one Durable Object.

```
internet ──> Cloudflare ──> Worker ──> Durable Object "main" (request handler + SQLite database)
                              │
                              └── asset store (pages, scripts, images, the evidence file)
```

- The Worker (`src/cloudflare/worker.ts`) forwards every request to a single Durable Object of class `Ledger`.
- The object owns a SQLite database and runs the same request handler as the Node server, through the adapter in `src/cloudflare/bridge.ts`. The schema in `src/ledger/schema.ts` is applied when the object starts, before it takes a request.
- Pages and assets are uploaded with the Worker. `wrangler.jsonc` sends every request to the Worker first, so the application serves them itself and adds its security headers.
- The object handles one event at a time, and only it can reach its database. That is what keeps two requests from spending the same balance. See [decision 0006](decisions/0006-sqlite-and-durable-object.md).
- The reconciler and the example-session cleanup run when a request arrives, at most once every 30 seconds. An alarm wakes the object every 15 minutes while any example session is left, so expired sessions are removed even when nobody visits.
- The session cookie is always marked `Secure`. The client address used for rate limits comes from the `CF-Connecting-IP` header, which the platform sets.

Limits of this shape:

- One object holds the whole service. That means one region and one queue of requests, and it is the capacity limit. Splitting by workspace is future work.
- Rate-limit counters live in the object's memory. They reset when the platform evicts or restarts the object.
- The admin command works on a database file. It cannot reach the Durable Object's database, so on a Cloudflare deployment workspaces are opened over HTTP instead: set `SELF_SERVE=on` and call `POST /v1/workspaces`. With it off, the hosted service is the signed-out example pages only.

## Prerequisites

- Node.js 24 or newer and an installed Google Chrome (for the evidence run).
- A clean checkout of the commit to deploy, with `npm ci` done. `wrangler` is a pinned development dependency, so nothing is installed globally.
- A Cloudflare account, signed in with `npx wrangler login`. The owner chooses the account.
- The public address. `wrangler.jsonc` names no route or custom domain. Without one, the Worker is published on the account's `workers.dev` address. Serving a domain of your own is a change to that file that has not been made.

## Steps

Run them in this order and stop at the first failure.

1. The full local check:

```bash
npm run check
```

2. The evidence run for this commit. It needs Chrome. Commit first: a run on a tree with uncommitted changes is recorded as such, and the proof page will not show a pass for it:

```bash
npm run evidence
```

3. The Cloudflare build in the local Workers runtime. No account is used and nothing is deployed:

```bash
npm run cf:check
```

It runs the eight engine checks inside a Durable Object, then starts the real Worker and checks the example job and the workspace flow over HTTP.

4. Collect the files to upload:

```bash
npm run cf:build
```

It copies `web/` and, when one exists, `artifacts/evidence/latest.json` into `dist/cloudflare/assets`, and prints the build id. The id is the 12-character commit, or the commit followed by `-modified` when the tree has uncommitted changes. Do not deploy a `-modified` build.

5. Deploy, passing the printed id and the public address:

```bash
npx wrangler deploy --var BUILD_ID:<printed id> --var PUBLIC_ORIGIN:https://<domain>
```

6. Check the hosted example pages, signed out:

```bash
node scripts/example-check.ts https://<domain>
```

It reads `/status`, opens a session, and runs the four example budgets. The expected answers are: $0.50 blocked with $0.07 left, $0.53 completed with $0.00 left, $0.44 blocked with $0.01 left, and $0.60 completed with $0.07 left. It then sends one idempotency key twice at once and expects one job, and checks that a visitor without the session is refused the statement. Every run creates simulated jobs in the ledger it is pointed at.

Then open `https://<domain>/status` in a browser and confirm the build id is the one you deployed.

## What has been observed

Local results only, on a developer machine:

- `npm run check`: 196 of 196 tests passed, 0 skipped, on Node's built-in SQLite.
- `npm run cf:check`: 8 of 8 engine checks passed inside a Durable Object in the local Workers runtime, including 100 race trials with 0 violations, and every example and workspace check passed over HTTP against the locally served Worker.
- `node scripts/rollback-rehearsal.ts`: every check passed. See [rollback.md](rollback.md).
- `node scripts/load-check.ts` against the locally served Worker with raised caps: 8,198 requests from 200 agents at about 300 a second, and 41,327 requests from 1,000 agents at about 200 a second. In both runs no job went above its limit, every statement matched what the agents were told, and no request failed. With 1,000 agents half the reservations waited more than 5 seconds. These are numbers from one laptop and say nothing about the host.

Observed once on 2026-12-22: steps 5 and 6. The deploy attached `vesuna.app`, `/status` reported the simulated-prices mode with build `e171b78926a8`, and `scripts/example-check.ts` passed against the hosted address. That is one hosted test. It says nothing about load, eviction or rollback.

## Proof page on a hosted server

`/proof` shows a pass only when the evidence file matches the running build. `npm run cf:build` uploads the latest evidence file with the assets, and the Worker compares the commit recorded in it with `BUILD_ID`. If the file is for another commit the page says stale. If no file was uploaded it says pending. A Worker has no Git checkout, so it compares the build name only and cannot check a working tree.

The evidence file itself is still a local integration result. Serving it from a hosted address does not make it a hosted test.

## Live provider on Cloudflare

Off unless the whole opt-in is set. A partial opt-in makes the Durable Object refuse every request, which is the intended failure. The variables, and how the key would be stored as a secret, are in [configuration.md](configuration.md). Live mode has never been enabled anywhere. Read [live-provider.md](live-provider.md) first.

## Optional: one container on Node

The same code runs as a single Node process with the ledger in one SQLite file. This is for running the service yourself. It is not the intended hosted deployment.

- `DATABASE_PATH` names the file. The server refuses to start without it. The schema is applied at start.
- Put the file on a volume, so it outlives the container. Back up that volume: it is the whole ledger.
- Run one instance. One process owns the file, and rate-limit counters are in its memory.
- Put a reverse proxy that terminates TLS in front, and set `PUBLIC_ORIGIN`, `SECURE_COOKIES=1` and `TRUSTED_PROXY_HOPS` as described in [configuration.md](configuration.md).

The `Dockerfile` builds an image that sets `DATABASE_PATH` to a file on a volume and stamps `BUILD_ID` from a build argument. The image has only ever been built in CI, and it has not been built since the move to SQLite. `compose.staging.yml` was deleted, because there is no separate database container any more.

The workspace API has no sign-up. On Node, an operator creates a workspace and issues tokens with the admin command, run where `DATABASE_PATH` points at the same file the server uses:

```bash
node src/admin.ts workspace-create --id acme --name "Acme" --owner alice --operator bob
```

```bash
node src/admin.ts token-issue --workspace acme --actor bob
```

The token is printed once. Only its hash is stored. A full local run of these commands is in [examples/workspace-walkthrough.md](examples/workspace-walkthrough.md).

## Decisions not made

| Item | State |
| ---- | ----- |
| Cloudflare account and plan | Not chosen by the owner |
| Domain | No domain registered. No route in `wrangler.jsonc` |
| Secret for `ANTHROPIC_API_KEY` | Would be a Worker secret. Never set |
| Backups of the Durable Object's database | Not set up. See [rollback.md](rollback.md) |
| Log collection and alerting | Not set up. The handler writes one JSON line per request, and `wrangler.jsonc` turns on the platform's log collection. Nobody has looked at those logs, because nothing is deployed |
| Shared rate limits | Not built. Counters are in the object's memory |
| Workspaces and tokens on Cloudflare | Not built. The admin command needs a database file |
| Rollback rehearsal | Done in the local Workers runtime. Not done with the platform's command, which needs an isolated Worker the owner has not approved. See [rollback.md](rollback.md) |
| Bot check on sign-up | Not built. It would make sign-up need a browser, which is the owner's call |
| Retention | Owner deletion is immediate. Example runs and workspaces without a job go after 30 days. Details in [retention.md](retention.md) |

## Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request. Its first run, on the commit that added the license, passed on Linux. That run was on the Postgres version.

The workflow on this branch runs the dependency audit, lint, the repository scan, the type check, the replay at two limits, the full suite with evidence and `npm run cf:check`. A second job builds the container image without pushing it. This version of the workflow has not run in CI yet. There is no deploy workflow.
