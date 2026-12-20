import type pg from 'pg';
import type { Registry } from '../adapters/registry.ts';
import { getOperation, listAwaitingOutcome, markUnknown, systemActor } from '../ledger/ledger.ts';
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
 */
export async function reconcileOnce(
  db: pg.Pool,
  registry: Registry,
  options: { now?: Date; staleAfterMs?: number; workspaceId?: string } = {},
): Promise<ReconcileReport> {
  const now = options.now ?? new Date();
  const staleBefore = new Date(now.getTime() - (options.staleAfterMs ?? 120_000));
  const report: ReconcileReport = { checked: 0, settled: 0, released: 0, stillUnknown: 0 };

  for (const item of await listAwaitingOutcome(db, staleBefore, options.workspaceId ?? null)) {
    const actor = systemActor(item.workspaceId);
    report.checked += 1;
    // A dispatch left in flight by a dead process is in the same position as a lost reply.
    if (item.state === 'dispatching') await markUnknown(db, actor, item.operationId, 'worker_interrupted', now);
    const adapter = registry.get(item.provider)?.adapter;
    const before = await getOperation(db, actor, item.jobId, item.operationId);
    const after = adapter && before.state === 'unknown' ? await reconcile(db, actor, before, adapter, () => now) : before;
    if (after.state === 'settled') report.settled += 1;
    else if (after.state === 'released') report.released += 1;
    else report.stillUnknown += 1;
  }
  return report;
}
