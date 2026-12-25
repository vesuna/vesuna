# Rollback

How to return the hosted service to an earlier release, what that does to stored data, and what has been rehearsed. It has been rehearsed in the local Workers runtime and, once, on a separate Worker on Cloudflare. The platform's rollback command has never been run on the public Worker.

## Code

Each release is one commit with its evidence file. To roll back, put the previous released commit back. Its proof page then reports stale until the evidence for that commit is restored alongside it, which is the correct behavior: the page never shows a newer commit's results for older code.

### On Cloudflare

```bash
npx wrangler rollback
```

This returns the Worker's code to a previous version. With no argument it picks the one before the current version, and a version id can be given to pick another.

- It does not undo anything written to the Durable Object's database. Jobs, holds and journal rows written by the newer code stay exactly as they are, and the older code has to work with them.
- The older version comes back with the variables it was deployed with, so `/status` and statements name the older build again.
- A version that changed the Durable Object classes in `wrangler.jsonc` may not be reachable by a rollback. No such change exists: the file declares one class, once.

### On Node

Stop the process, start the previous commit or image against the same `DATABASE_PATH` file, and check `/status`.

## Database

- The schema is a list of versions in `src/ledger/schema.ts`. A start applies the versions a database has not recorded, in order, and records each in `schema_migrations`. `/status` reports the version the running code knows.
- Version 1 is the ledger. Version 2 adds three tables (`signups`, `settings`, `workspace_deletions`) and replaces the rule that stops journal deletes with one that still stops them, except for a workspace whose deletion is recorded. Version 2 can be run again if a start is interrupted halfway.
- Versions already released are never edited. A later change is a new entry at the end of the list.
- New entries must be additive: new tables, new nullable columns, wider checks. Code from before an entry must keep working against the newer schema. An entry that would break the previous release needs its own two-step plan before it merges.
- The journal is append-only. A rollback never deletes or edits journal rows.
- There is no down migration. Restoring an earlier schema means restoring a backup, which loses every row written after it. That is not acceptable for a ledger, so the additive rule above is the real protection.

## What older code does with newer data

Rolling back from a release with schema version 2 to release `7a3b9292db15` (schema version 1), as observed in the rehearsal:

- The older code starts on the version 2 database and reports schema version 1. The extra tables are ignored.
- Statements, balances, holds and settlements read and behave the same.
- A job that was frozen and then reopened by its owner stays open: the job list says `open` and new requests are allowed. The older statement still shows `frozen` for that job, because it does not know the journal entry for reopening. Amounts on the statement are right. Rolling forward shows `open` again.
- A deleted workspace stays deleted.
- The older code has no stored sign-up cap, no job reopening and no workspace deletion. Sign-up falls back to the in-memory cap.

## Open holds

A rollback does not release or settle anything. Requests in the `dispatching` or `unknown` state stay on hold and are resolved by whichever version is running.

Request rate limits and the records of the test doubles are in memory. A rollback restarts the process or the object, so they start empty. The sign-up caps are stored and carry over.

## Rehearsal in the local Workers runtime

```bash
node scripts/rollback-rehearsal.ts
```

It serves one Durable Object database four times in a row: the released commit, this tree, the released commit again, this tree again. Before each switch it writes data with the version that is running, and after each switch it checks that data with the other one. `--from <commit>` picks the released commit, which defaults to `7a3b9292db15`.

Observed on 2026-12-25 on a developer machine, all checks passed:

- Upgrade: schema version 1 became 2. A settled request, an open hold and a frozen job written by the released code read the same. The hold settled, and the owner reopened the frozen job.
- Rollback: the released code served the database this tree had written to, with the results listed in the section above. The whole workspace check of the released code passed against it.
- Roll forward: the reopened job read `open` with its overcharge recorded in full, and the workspace check of this tree passed.

What this does not show: the platform's `wrangler rollback` command, a real Durable Object on Cloudflare's network, eviction, or traffic arriving during the switch.

## Rehearsal on an isolated Worker

`wrangler.staging.jsonc` describes a separate Worker, `vesuna-staging`, with its own Durable Object database and no custom domain. Deploying it creates a public Worker on the account, so it needs the owner's approval each time, and it is deleted when the rehearsal ends.

The steps:

1. Deploy the released commit from a checkout of it: `npx wrangler deploy -c wrangler.staging.jsonc --var BUILD_ID:<id> --var PUBLIC_ORIGIN:https://<staging address>`. The first deploy prints the address. Note the version id it prints.
2. From that checkout: `node scripts/hosted-rehearsal.ts https://<staging address> seed --state <file outside the repository> --isolated-host <staging host>`. It leaves one open hold and one frozen job.
3. Deploy the candidate commit the same way, then run the same script with `upgraded` from the candidate checkout.
4. `npx wrangler rollback <version id from step 1> -c wrangler.staging.jsonc --name vesuna-staging -m "rehearsal" -y`, then run the script with `rolled-back` from the released checkout.
5. Deploy the candidate again with the caps raised (see [configuration.md](configuration.md)), then run the script with `forward` and `node scripts/example-check.ts`.
6. `node scripts/load-check.ts https://<staging address> --isolated-host <staging host>`. The script refuses the public address. Add `--retries 5` to repeat requests the service refuses as busy and count how many get through.
7. `npx wrangler delete -c wrangler.staging.jsonc --name vesuna-staging`, and delete the state file, which holds workspace tokens.

### Observed on 2026-12-25

Released build `7a3b9292db15` (schema version 1), candidate `5c67e086e250` (schema version 2). Every check of all four phases passed.

- Upgrade: schema version 1 became 2 on the first request after the deploy. Statements read the same, the old hold settled, the frozen job was reopened, a workspace was deleted.
- `wrangler rollback` took 4 seconds. `/status` was polled about every 1.5 seconds: it named the candidate until the command returned and the released build from the next answer on. No error answer came back during the switch.
- After the rollback the released code served the version 2 database with the results listed under "What older code does with newer data". Its own workspace check passed.
- Roll forward: the reopened job read `open` again and deletion was refused while holds were open.
- Load: 8,210 requests from 200 agents in 64.6 seconds, 127 a second. Reserve took 0.9 s at the median and 5.4 s at the 95th percentile, 13.4 s at worst. No job went above its limit, all 40 statements matched the agents' own totals, no request failed, and the ten workspaces were deleted afterwards (15,700 rows).

What differed from the local rehearsal:

- Throughput was lower: 127 requests a second against about 300 locally for the same run, from one client machine a long way from the object. The latency includes that distance.
- A hold left open for two minutes on a provider name the server knows was relabelled from `held` to `unknown` by housekeeping. The amount on hold did not change and the hold could still be settled. The local rehearsal finishes in seconds, so it never showed this. It happens under both versions and is not caused by a rollback.
- One `/status` poll out of 120 got no answer within 5 seconds, about 70 seconds after the rollback. The cause is not known.
- The object went to sleep between phases and woke on the next request. Each wake-up started on the stored database with no visible effect on the checks. Request rate limits are in memory and started empty each time.

What this still does not show: a rollback on the public Worker, traffic from many clients arriving during the switch, or a long soak.

### Schema version 3, observed on 2026-12-25

Released build `f131afb5a927` (schema version 2), candidate `64287e9bc378` (schema version 3, wallet sign-in). Every check of all four phases passed on an isolated Worker, which was deleted afterwards.

- Upgrade: schema version 2 became 3 on the first request after the deploy. Statements written by the released code read the same, the old hold settled, and `scripts/wallet-check.ts` passed, including the `Secure` cookie.
- Rollback with `wrangler rollback`: the released code served the version 3 database and reported schema version 2. The wallet routes answered 404, tokens kept working, and the released workspace check passed. It deleted a workspace that a wallet was linked to and left the link row behind, because it does not know the table.
- Roll forward: the wallet signed in again and listed no workspace, and the left-over link reached nothing (404). Housekeeping now removes such a link.

What this does not show: a real wallet, or the same change on the public Worker.

### Larger load runs, 2026-12-25

A second isolated Worker ran build `6958c67da1a6` with raised caps, on a paid account, and was deleted afterwards. Every run came from one client machine.

| Agents | Requests sent | Rate | Refused by the platform | Reserve p50 / p95 | Result |
| --- | --- | --- | --- | --- | --- |
| 500 | 20,499 | 206 a second | 0 | 2.5 s / 4.4 s | No job above its limit, 100 statements matched, 25 workspaces deleted |
| 1,000 | 35,766 | 293 a second | 8,011 | 3.0 s / 5.7 s | Failed |
| 1,000 | 38,425 | 280 a second | 5,037 | 3.8 s / 5.5 s | Failed |
| 1,000 | 34,821 | 316 a second | 9,832 | 3.1 s / 5.9 s | Failed |

With 1,000 agents the one Durable Object could not keep up. Cloudflare refused between 13% and 28% of the requests with "Durable Object is overloaded. Requests queued for too long.", and the Worker passed that on as 500 (most) or 503. The third run counted every problem by kind:

- No job went above its limit, and no statement showed a confirmed total different from what the agents were told. A refused settlement was never found applied.
- All 200 jobs ended with holds still open, because their settle or release was refused. A hold stays until someone settles or releases it, so the 50 workspaces could not be deleted (409) and went away with the Worker.
- 57 statements had one to three more lines than the agents counted, 63 lines in all. The script sends one ask in ten twice under one key and counts only the first answer. When the first copy is refused and the second is accepted, the hold exists and the script has not counted it. That fits these lines, but the run does not prove it is the only cause.

What this means for a caller: under overload an error answer to a reservation does not tell you whether a hold was made by a retry of the same key. Send the same idempotency key again, or read the statement. When these runs were made the Worker passed the overload on as a bare 500. Since then it answers 503 `overloaded` with `retry-after`. One more 1,000-agent run on an isolated Worker with build `be453f61e38f` showed it: 35,870 requests at 272 a second, 8,492 refused (24%), every one answered 503 with `retry-after: 2` and none 500. No job went above its limit and no confirmed total differed. Holds were again left open, because the script does not send a refused request again.

### Runs with repeats, 2026-12-25

A third isolated Worker ran build `23e82bff6c5a` with raised caps and was deleted afterwards. Each run had 1,000 agents from one client machine and `--retries 5`: a request answered as busy is sent again after the wait the answer names, up to five more times.

| Run | Requests sent | Rate | Refused at least once | Got through on a repeat | Ended on a refusal | Result |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 41,382 | 264 a second | 302 | 300 | 54 | Failed: 14 jobs with open holds, 13 workspaces not deleted |
| 2 | 42,042 | 350 a second | 802 | 795 | 54 | Failed: 26 jobs with open holds, 24 workspaces not deleted |
| 3 | 42,564 | 292 a second | 1,228 | 1,225 | 13, and 5 requests with no answer | Failed: 6 jobs with open holds, 6 workspaces not deleted |
| 4 | 41,158 | 304 a second | 120 | 120 | 0 | Clean: every statement matched, 50 workspaces deleted |

- In all four runs no job went above its limit and no confirmed total differed from what the agents were told.
- No request used up its five repeats. The requests that ended on a refusal in runs 1 to 3 were not repeated at all, or not again, because the script did not recognise the answer. Run 3 recorded why for its 13: the answer was 503 with `retry-after: 2`, but its body did not arrive whole ("Response body length does not match content-length header"). Runs 1 and 2 did not record the reason.
- A fifth run on build `e70c0b8ff8aa` recorded each cut answer in full: 41,159 requests, 139 busy answers, one of them cut, and the run was clean because the script now repeats on the header. The cut answer had the same headers as the whole ones (`content-length: 192`, `retry-after: 2`, no compression, `server: cloudflare`), and then the connection ended with none of the 192 bytes delivered. The same path served in the local Workers runtime sent 40,000 of these answers whole. So the Worker produced the answer and the body was lost after it, on Cloudflare's side of the connection or on the network between. Which of the two cannot be told from the client, and the Worker's log, sampled under this load, did not hold that request.
- For run 4 the script was changed to treat a 503 with a `retry-after` header as the busy answer whatever the body. That run was clean, but it also had the fewest refusals, so it does not show how the change holds up under the refusal counts of run 3.
- Far fewer requests were refused than in the runs without repeats above (under 3% against 13% to 28%). The runs were hours apart on a new Worker, so this is not evidence that repeating lowers refusals.

What this means for a caller: go by the status and the `retry-after` header, not the body, and repeat the same request with the same idempotency key.

The limit sits somewhere between 500 and 1,000 agents of this kind from one machine when callers do not repeat. Nothing between those two sizes was run.

## Database recovery

Cloudflare keeps 30 days of history for a Durable Object's SQLite storage and can restore the same object in place to an earlier point. There is no dashboard button or `wrangler` command for it. The call has to come from inside the object, so the Worker has a recovery path for the operator:

- It exists only while the secret `RECOVERY_KEY` is set to at least 32 characters. Without it, `/_recovery/...` answers 404. The public Worker has no such secret.
- `GET /_recovery/bookmark` returns a bookmark for now. `GET /_recovery/bookmark?at=<time>` returns one for a past time.
- `POST /_recovery/restore` with `{"bookmark": "..."}` restores to that bookmark, restarts the object and returns `undoBookmark`, which leads back to the moment before the restore.
- All three need `Authorization: Bearer <RECOVERY_KEY>`.

A restore is a rewind of the whole ledger. Every job, charge, sign-up and deletion after the chosen point is gone from the running database: money that was reported as spent is no longer recorded, and a deleted workspace is back with working tokens. It is for a damaged database, not for undoing one customer's action.

### Steps

1. Before a risky change such as a release with a schema entry: set the secret (`npx wrangler secret put RECOVERY_KEY`), take a bookmark and store it with the release notes.
2. To restore: stop sending traffic if possible, `POST /_recovery/restore` with the bookmark, keep the `undoBookmark` from the answer, wait for `/status` to report `database: ok`.
3. Check known rows: a statement whose total you recorded, the journal count on `/api/example/ledger`.
4. Remove the secret (`npx wrangler secret delete RECOVERY_KEY`) so the path is closed again.

`node scripts/recovery-rehearsal.ts <address> --isolated-host <host>` runs these steps against an isolated deployment. Local development keeps no history, so this cannot be rehearsed locally.

### Observed on 2026-12-25, on the isolated Worker

- Restore to a bookmark taken by hand: worked. A charge made after the bookmark was gone, a workspace deleted after it was back with a working token, a workspace opened after it was gone, and new work was accepted. From the call to three healthy answers took 2.6 to 6.1 seconds, and no error answer was seen in between.
- Undo: restoring to the returned `undoBookmark` brought back the state from just before the restore.
- Restore by clock time: **landed earlier than asked, twice out of two tries.** Asked for a time 20 seconds after known writes, it returned the state from about 25 seconds earlier than that. Asked for a time 60 seconds after a workspace was opened, it returned a state without that workspace. The platform's documentation says a time is resolved "approximately". Bookmarks for nearby times repeated in steps, which suggests coarse points, but the rule was not worked out.
- A time before the object existed, or a made-up bookmark, is refused with 422 and nothing changes.

So the dependable procedure is a bookmark taken by hand before the change. A restore by time is a last resort, and what it returned has to be checked row by row before traffic comes back.

## Not yet done

- `wrangler rollback` has never been run on the public Worker.
- No restore has been run on the public Worker, and no bookmark of it has been taken.
- There is no copy of the database outside Cloudflare. The platform's history is the only backup, and it ends 30 days back.
- The restore-by-time behavior above is not understood. It was seen on an object minutes old that had just been restored and restarted several times.
- No backup has been set up for a SQLite file on a self-hosted volume.
