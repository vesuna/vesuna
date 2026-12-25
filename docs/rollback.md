# Rollback

How to return the hosted service to an earlier release, what that does to stored data, and what has been rehearsed. The rehearsals so far ran in the local Workers runtime. The platform's rollback command has not been run for this project.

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

`wrangler.staging.jsonc` describes a separate Worker, `vesuna-staging`, with its own Durable Object database and no custom domain. It has passed a dry run and has never been deployed. Deploying it needs the owner's approval, because it creates a public Worker on the account.

With approval, the rehearsal is:

1. Deploy the released commit: `npx wrangler deploy -c wrangler.staging.jsonc --var BUILD_ID:<id> --var PUBLIC_ORIGIN:https://<staging address>`, built from a checkout of that commit.
2. Run `node scripts/workspace-check.ts https://<staging address>` and keep one frozen job and one open hold.
3. Deploy the candidate commit the same way. Check `/status`, reopen the frozen job, settle the hold.
4. `npx wrangler rollback -c wrangler.staging.jsonc`. Check `/status` names the released build, then repeat the reads.
5. Deploy the candidate again and run both check scripts.
6. For load, deploy with the caps raised (see [configuration.md](configuration.md)) and run `node scripts/load-check.ts https://<staging address> --isolated-host <staging host>`. The script refuses the public address.
7. Delete the staging Worker when done.

## Not yet done

- `wrangler rollback` has never been run for this project, on the public Worker or any other.
- No backup or restore has been set up or rehearsed, for the Durable Object's database or for a SQLite file on a volume. The platform's point-in-time recovery has not been tried.
- No load, eviction or rollback has been observed on Cloudflare's network.
