# Rollback

Nothing is deployed, so there is nothing to roll back today. This page records how a rollback has to work once a hosted environment exists, so it can be tested before the first release rather than written during an incident.

## Code

Each release is one commit with its evidence file. To roll back, redeploy the previous released commit. Its proof page then reports stale until the evidence for that commit is restored alongside it, which is the correct behavior: the page never shows a newer commit's results for older code.

## Database

- Migrations are additive and numbered. `migrations/002_api.sql` adds tables and one nullable column and does not rewrite existing rows.
- `migrations/004_live_mode.sql` widens the allowed job modes from `sandbox` to `sandbox` and `live`. Older code keeps working against it as long as no live job exists; older code would label a live job's statement with no notice.
- The event journal is append-only. A rollback never deletes or edits events.
- Code from before a migration must keep working against the newer schema. A migration that would break the previous release needs its own two-step plan before it merges.
- There is no down migration. Restoring an earlier schema means restoring a backup, which loses every event after it. That is not acceptable for a ledger, so the rule above is the real protection.

## Open holds

A rollback does not release or settle anything. Requests in the `dispatching` or `unknown` state stay on hold and are resolved by the reconciler of whichever version is running.

## Not yet done

- No backup or restore has been set up or rehearsed.
- No rollback has been rehearsed against a hosted environment.
