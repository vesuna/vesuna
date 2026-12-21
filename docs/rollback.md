# Rollback

Nothing is deployed, so there is nothing to roll back today. This page records how a rollback has to work once a hosted environment exists, so it can be tested before the first release rather than written during an incident.

## Code

Each release is one commit with its evidence file. To roll back, redeploy the previous released commit. Its proof page then reports stale until the evidence for that commit is restored alongside it, which is the correct behavior: the page never shows a newer commit's results for older code.

### On Cloudflare

```bash
npx wrangler rollback
```

This returns the Worker's code to a previous version. With no argument it picks the one before the current version, and a version id can be given to pick another.

- It does not undo anything written to the Durable Object's database. Jobs, holds and journal rows written by the newer code stay exactly as they are, and the older code has to work with them.
- The older version comes back with the `BUILD_ID` it was deployed with, so `/status` and statements name the older build again.
- A version that changed the Durable Object classes in `wrangler.jsonc` may not be reachable by a rollback. No such change exists yet: the file declares one class, once.

This has not been rehearsed. No version has ever been deployed, so the command has never been run for this project.

### On Node

Stop the process, start the previous commit or image against the same `DATABASE_PATH` file, and check `/status`.

## Database

- There is one schema version, version 1, in `src/ledger/schema.ts`. It is applied when the Node server or the Durable Object starts, and recorded in the `schema_migrations` table. `/status` reports the version.
- The four numbered SQL files of the Postgres version were folded into that one schema. A database from the Postgres version cannot be opened by this code, and none existed outside a developer machine.
- A later change is a new entry at the end of the `MIGRATIONS` list in that file. Entries already released are never edited. A start applies only the entries a database has not recorded.
- New entries must be additive: new tables, new nullable columns, wider checks. Code from before an entry must keep working against the newer schema. An entry that would break the previous release needs its own two-step plan before it merges.
- The event journal is append-only. A rollback never deletes or edits events.
- There is no down migration. Restoring an earlier schema means restoring a backup, which loses every event after it. That is not acceptable for a ledger, so the additive rule above is the real protection.

## Open holds

A rollback does not release or settle anything. Requests in the `dispatching` or `unknown` state stay on hold and are resolved by the reconciler of whichever version is running.

Rate-limit counters and the records of the test doubles are in memory. A rollback restarts the process or the object, so they start empty.

## Not yet done

- No backup or restore has been set up or rehearsed, for the Durable Object's database or for a SQLite file on a volume.
- No rollback has been rehearsed against a hosted environment. `wrangler rollback` has never been run for this project.
- No second schema version has been written, so the path from version 1 to version 2 has not been exercised on either engine.
