# Data kept and deleted

What the service stores for a workspace, what deleting a workspace removes, and what stays afterwards. The times given for Cloudflare are the platform's, taken from its documentation. This project has not measured them.

## What a workspace holds

- Its name and the time it was opened.
- Two members, `owner` and `operator`, and a hash of each token. The tokens themselves are never stored.
- Each job: client reference, policy, limit, deadline, status.
- Each request: label, provider name, tool name, quoted maximum, charge, provider request id, state.
- Each limit request and its decision.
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
- Request log lines. Each request writes one line with the route, status, duration, workspace id and job id. It never holds a body, a token or a label. On Cloudflare these lines sit in the platform's log store until the platform expires them. This project has not set or checked that period.
- Recovery points of the database. Cloudflare keeps point-in-time recovery for a Durable Object's SQLite storage for 30 days, according to its documentation. A deleted workspace could be restored from there by whoever operates the deployment, for that long. This project has never used the feature and takes no other backup.
- On a self-hosted Node server: whatever backups the operator takes of the database file.

## Other records

- Sign-up records. Each accepted sign-up stores a keyed hash of the address it came from and the time. The address itself is not stored. IPv6 addresses are cut to their /64 first. Rows are removed 24 hours after they are written.
- Example sessions and the index of their runs are removed when the session expires, after two hours.
- The ledger rows of example runs are kept. They hold random ids and the fixed scenario. Nothing removes them yet.
- A workspace that is opened and never used is kept. Nothing removes it unless its owner deletes it.

## Not decided

These need the owner's decision before a public beta. Until then the behavior is as written above.

- Whether deletion should stay immediate, or keep the ledger for a set time first.
- How long request logs are kept on the platform.
- Whether unused workspaces and old example runs should be removed on a schedule, and after how long.
- Whether a whole-workspace export should exist before deletion. Today each job's statement can be fetched one at a time, and `GET /v1/jobs` lists the 100 newest jobs only.
