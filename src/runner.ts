import { type ProviderAdapter, ProviderTimeout } from './adapters/provider.ts';
import type { Actor, Operation, OperationRequest } from './core/types.ts';
import type { Db } from './ledger/db.ts';
import { beginDispatch, confirmNoCharge, markUnknown, requestOperation, settle } from './ledger/ledger.ts';

export type RunOutcome = 'settled' | 'denied' | 'released' | 'unknown' | 'frozen' | 'not_dispatched';

export interface RunResult {
  outcome: RunOutcome;
  reason: string | null;
  operation: Operation;
  /** Balance right after the reserve-or-deny decision. */
  availableAfterDecisionMicros: bigint;
}

/**
 * Runs one paid request end to end. The provider call sits between two short transactions, never inside one.
 * A lost reply leaves the hold in place and is not retried here.
 */
export async function runOperation(
  db: Db,
  actor: Actor,
  jobId: string,
  request: OperationRequest,
  adapter: ProviderAdapter,
  clock: () => Date = () => new Date(),
): Promise<RunResult> {
  const decision = await requestOperation(db, actor, jobId, request, clock());
  const base = { availableAfterDecisionMicros: decision.availableMicros };
  if (decision.outcome === 'denied') {
    return { ...base, outcome: 'denied', reason: decision.operation.reason, operation: decision.operation };
  }

  const permit = await beginDispatch(db, actor, decision.operation.id, clock());
  if (!permit.go) {
    const outcome = permit.operation.state === 'released' ? 'released' : 'not_dispatched';
    return { ...base, outcome, reason: permit.reason, operation: permit.operation };
  }

  try {
    const result = await adapter.dispatch({
      idempotencyKey: decision.operation.id,
      operationId: decision.operation.id,
      tool: request.tool,
      maxMicros: decision.operation.reservedMicros,
    });
    if (result.kind === 'no_charge') {
      const operation = await confirmNoCharge(db, actor, decision.operation.id, result.reason, clock());
      return { ...base, outcome: 'released', reason: result.reason, operation };
    }
    const settled = await settle(db, actor, decision.operation.id, result, clock());
    return { ...base, outcome: settled.overcharged ? 'frozen' : 'settled', reason: settled.operation.reason, operation: settled.operation };
  } catch (error) {
    if (!(error instanceof ProviderTimeout)) throw error;
    const operation = await markUnknown(db, actor, decision.operation.id, 'provider_timeout', clock());
    return { ...base, outcome: 'unknown', reason: 'provider_timeout', operation };
  }
}

/** Resolves an unknown outcome from the provider's own record. It never sends the request again. */
export async function reconcile(
  db: Db,
  actor: Actor,
  operation: Operation,
  adapter: ProviderAdapter,
  clock: () => Date = () => new Date(),
): Promise<Operation> {
  const record = await adapter.lookup(operation.id);
  if (!record) return operation;
  if (record.kind === 'no_charge') return confirmNoCharge(db, actor, operation.id, record.reason, clock());
  return (await settle(db, actor, operation.id, record, clock())).operation;
}
