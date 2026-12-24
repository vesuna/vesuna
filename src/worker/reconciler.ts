import type { Registry } from '../adapters/registry.ts';
import type { Db } from '../ledger/db.ts';
import { type AwaitingCursor, getOperation, listAwaitingOutcome, markUnknown, releaseUndispatched, systemActor } from '../ledger/ledger.ts';
import { reconcile } from '../runner.ts';

export interface ReconcileReport {
  checked: number;
  settled: number;
  released: number;
  stillUnknown: number;
}

/**
 * One pass over operations whose outcome is open. It only asks providers what happened. It never sends a request
 * again, and an operation the provider has no record of keeps its hold, because silence is not proof of no charge.
 * The one hold it frees on its own is a stale reservation that was never dispatched.
 */
export async function reconcileOnce(
  db: Db,
  registry: Registry,
  options: { now?: Date; staleAfterMs?: number; workspaceId?: string; pageSize?: number } = {},
): Promise<ReconcileReport> {
  const now = options.now ?? new Date();
  const staleBefore = new Date(now.getTime() - (options.staleAfterMs ?? 120_000));
  const report: ReconcileReport = { checked: 0, settled: 0, released: 0, stillUnknown: 0 };

  // Keyset paging over (updated_at, id): rows that stay unresolved are passed over, so they cannot starve later ones.
  let cursor: AwaitingCursor | null = null;
  // Marking a row unknown moves it later in the order, so it would come round again within the same pass.
  const seen = new Set<string>();
  for (;;) {
    const page = await listAwaitingOutcome(db, staleBefore, options.workspaceId ?? null, options.pageSize ?? 100, cursor);
    if (page.length === 0) break;
    cursor = { updatedAt: page.at(-1)!.updatedAt, operationId: page.at(-1)!.operationId };
    for (const item of page) {
      if (seen.has(item.operationId)) continue;
      seen.add(item.operationId);
      const actor = systemActor(item.workspaceId);
      report.checked += 1;
      if (item.state === 'reserved') {
        // No dispatch permit was ever granted, so the provider was never contacted and the hold can go back.
        const freed = await releaseUndispatched(db, actor, item.operationId, 'never_dispatched', now);
        if (freed.state === 'released') report.released += 1;
        else report.stillUnknown += 1;
        continue;
      }
      const adapter = registry.get(item.provider)?.adapter;
      // A dispatch left in flight by a dead process is in the same position as a lost reply. A provider this server
      // does not know is called by the workspace's own code, which reports the outcome itself, so its hold just waits.
      if (item.state === 'dispatching' && adapter) await markUnknown(db, actor, item.operationId, 'worker_interrupted', now);
      const before = await getOperation(db, actor, item.jobId, item.operationId);
      const after = adapter && before.state === 'unknown' ? await reconcile(db, actor, before, adapter, () => now) : before;
      if (after.state === 'settled') report.settled += 1;
      else if (after.state === 'released') report.released += 1;
      else report.stillUnknown += 1;
    }
  }
  return report;
}
