# Deployment

**Nothing has been deployed.** This page describes how a staging server is meant to be run, from files in this repository that have not yet been exercised: the container image has never been built, because the machine this was written on has no container runtime, and the compose file has never been started. Treat the first run as a test of this page.

## Shape

One Node process and one Postgres database, behind a reverse proxy that terminates TLS.

```
internet ──> TLS proxy ──> app container :8787 ──> Postgres
```

The process serves the pages and the API, applies migrations at start, and runs the reconciler and the sandbox cleanup every 30 seconds. It keeps rate-limit counters in memory, so run one instance.

## Staging with the compose file

Needs a host with Docker and a reverse proxy that forwards to `127.0.0.1:8787`.

```bash
cp .env.example .env.staging
```

Fill in `POSTGRES_PASSWORD`, `PUBLIC_ORIGIN` and `BUILD_ID` (the commit being deployed). Leave the live provider group empty for a sandbox-only server.

```bash
BUILD_ID=$(git rev-parse --short=12 HEAD) docker compose -f compose.staging.yml --env-file .env.staging up -d --build
```

Then check:

```bash
curl -s https://your-staging-host/status
```

It should return `"database":"ok"` and the build you stamped. The proxy must set `X-Forwarded-For`; with one proxy keep `TRUSTED_PROXY_HOPS=1`.

## A workspace and a token

The workspace API has no sign-up. An operator creates a workspace and issues tokens from inside the app container:

```bash
docker compose -f compose.staging.yml exec app node src/admin.ts workspace-create --id acme --name "Acme" --owner alice --operator bob
```

```bash
docker compose -f compose.staging.yml exec app node src/admin.ts token-issue --workspace acme --actor bob
```

The token is printed once. Only its hash is stored.

## Production settings

A production server needs everything staging needs, plus decisions that have not been made:

| Item | State |
| ---- | ----- |
| Hosting provider and region | Not chosen |
| Managed Postgres with backups and point-in-time recovery | Not chosen |
| TLS certificate and domain | No domain registered |
| Secret store for `ANTHROPIC_API_KEY` and the database password | Depends on hosting |
| Log collection and alerting | Not set up. The process writes one JSON line per request to standard output |
| Shared rate limits | Not built. One instance only |
| Backup and restore rehearsal | Not done. See [rollback.md](rollback.md) |

## Proof page on a hosted server

`/proof` shows a pass only when the evidence file matches the running build. The image does not contain an evidence file, so a hosted server reports the checks as pending until the evidence for its commit is mounted and `EVIDENCE_PATH` points at it. With a stamped `BUILD_ID` the server cannot check a working tree, so it compares the build name only.

## Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request: dependency audit, lint, repository scan, type check, the replay at two limits, the full suite with evidence, and a build of the container image without pushing it. It has never run, because the repository has not been pushed anywhere. There is no deploy workflow: deploying needs a host, and none is chosen.
