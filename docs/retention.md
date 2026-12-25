# Data kept and deleted

What the service stores for a workspace, what deleting a workspace removes, and what stays afterwards. The times given for Cloudflare are the platform's, taken from its documentation on 2026-12-25. This project has not measured them.

## What a workspace holds

- Its name and the time it was opened.
- Two members, `owner` and `operator`, and a hash of each token. The tokens themselves are never stored.
- Each job: client reference, policy, limit, deadline, status.
- Each request: label, provider name, tool name, quoted maximum, charge, provider request id, state.
- Each limit request and its decision.
- The account address of every wallet its owner linked, and when. A link is removed by the wallet's owner or with the workspace.
- The journal: one row for every decision, with the member who made it.

Prompts, model outputs, provider keys and client documents are never sent to the service, so none are stored.

## Deleting a workspace

`POST /v1/workspace/deletion` with the owner token and the workspace id as confirmation. It is final. There is no undo, no grace period and no export step.

It runs as one database transaction. Either everything below goes or nothing does:

- the workspace row and its name
- both members and every token hash
- every job, request and limit request
- every journal row of those jobs

The call is refused with 409 `holds_open` while any request still holds money. Settle or release each one first. This keeps a deletion from hiding a request that may have been billed.

Journal rows cannot be deleted one at a time, by anyone. The database lets them go only together with their whole workspace, and only after the deletion is recorded.

## What stays after a deletion

- A deletion record: the workspace id, the time, the member that asked (`owner`), and three counts (jobs, requests, journal rows). It holds no name, label, amount or client reference. The id is never given to another workspace.
- Request log lines. Each request writes one line with the route, status, duration, workspace id and job id. It never holds a body, a token or a label. On Cloudflare these lines sit in Workers Logs, which keeps a line for at most 7 days according to the platform's documentation. The project does not copy them anywhere else, so after 7 days they are gone. The period is the platform's and is not a setting of this project.
- Recovery points of the database. Cloudflare keeps point-in-time recovery for a Durable Object's SQLite storage for 30 days, according to its documentation. A deleted workspace could be restored from there by whoever operates the deployment, for that long. A restore was rehearsed once on an isolated Worker and never on the public one; see [rollback.md](rollback.md). The project takes no other backup.
- On a self-hosted Node server: whatever backups the operator takes of the database file.

## Removed on a schedule

Two kinds of data are removed 30 days after they were created, without anyone asking:

- **Example runs.** Each run of the example job on the site is stored as a small ledger of its own, with random ids and the fixed scenario. 30 days after it ran, the whole run goes: its job, requests and journal rows.
- **Workspaces that never got a job.** A workspace opened through sign-up that still has no job 30 days after it was opened is removed with its two tokens. Opening a new one takes one request.

A workspace with at least one job is never removed on a schedule, however old or quiet it is. Only its owner can delete it. A workspace created with the admin command on a self-hosted server is never removed on a schedule either.

Each removal leaves the same deletion record as an owner's deletion: the id, the time and three counts, with `system:retention` as the member that asked. The journal rule is unchanged: rows go only together with their whole workspace.

The check runs about once an hour while the service is receiving requests, and at least once a day when it is not. It removes at most 50 at a time and continues right away while more are due. So data can outlive the 30 days by up to a day. The totals on `GET /api/example/ledger` count the example runs still stored, which means they cover the last 30 days.

The 30 days is a constant in `src/ledger/retention.ts`, not a setting.

## Other records

- Sign-up records. Each accepted sign-up stores a keyed hash of the address it came from and the time. The address itself is not stored. IPv6 addresses are cut to their /64 first. Rows are removed 24 hours after they are written.
- Example sessions and the index of their runs are removed when the session expires, after two hours. From then on nobody can open the run's statement, though its ledger rows stay until the 30 days are over.
- Wallet sign-in. A sign-in text is removed when it is used, or within a day of its ten minutes running out. A session holds the account address and a hash of its cookie and is removed within a day of its 24 hours running out. No signature is stored.
- Deletion records are kept without limit. They hold no content.

## Decided

- Deletion by the owner stays immediate. There is no grace period.
- Example runs and workspaces without a job are removed after 30 days, as above.
- Request logs are left to the platform's 7 days.

## Not decided

- Whether a whole-workspace export should exist before deletion. Today each job's statement can be fetched one at a time, and `GET /v1/jobs` lists the 100 newest jobs only.
- Whether a workspace that has jobs but has been quiet for a long time should ever be removed, and after what warning. Today it is kept for good.
