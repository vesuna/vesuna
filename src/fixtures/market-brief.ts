import { randomUUID } from 'node:crypto';
import { ProviderDouble } from '../adapters/double.ts';
import { CURRENCY } from '../core/money.ts';
import type { Statement } from '../core/statement.ts';
import type { Actor } from '../core/types.ts';
import type { Db } from '../ledger/db.ts';
import { createJob, createWorkspace, getStatement } from '../ledger/ledger.ts';
import { type RunOutcome, runOperation } from '../runner.ts';

export interface PlannedStep {
  key: string;
  label: string;
  provider: string;
  tool: string;
  maxMicros: bigint;
  /** What the test double bills. An invented figure, not a real tariff. */
  simulatedChargeMicros: bigint;
}

export const MARKET_BRIEF = {
  id: 'market-brief',
  name: 'Prepare a market brief',
  steps: [
    { key: 'model-summary', label: 'Model step', provider: 'example-model', tool: 'summarize', maxMicros: 200_000n, simulatedChargeMicros: 180_000n },
    { key: 'market-data', label: 'Market data', provider: 'example-data', tool: 'dataset-lookup', maxMicros: 250_000n, simulatedChargeMicros: 250_000n },
    { key: 'follow-up', label: 'Additional request', provider: 'example-model', tool: 'follow-up', maxMicros: 100_000n, simulatedChargeMicros: 100_000n },
  ] satisfies PlannedStep[],
};

/**
 * Smallest limit at which every step completes. It can be computed only because the simulated charges are fixed.
 * Each step must fit its full maximum on top of what earlier steps were actually billed.
 */
export function minimumLimitToComplete(): bigint {
  let billed = 0n;
  let needed = 0n;
  for (const step of MARKET_BRIEF.steps) {
    if (billed + step.maxMicros > needed) needed = billed + step.maxMicros;
    billed += step.simulatedChargeMicros;
  }
  return needed;
}

/** One set of doubles per call, so separate runs and separate servers never share a call log. */
export function exampleDoubles(): Map<string, ProviderDouble> {
  const doubles = new Map<string, ProviderDouble>();
  for (const step of MARKET_BRIEF.steps) {
    const mine = MARKET_BRIEF.steps.filter((s) => s.provider === step.provider);
    const prices = Object.fromEntries(mine.map((s) => [s.tool, s.simulatedChargeMicros]));
    const tariffs = Object.fromEntries(mine.map((s) => [s.tool, s.maxMicros]));
    if (!doubles.has(step.provider)) doubles.set(step.provider, new ProviderDouble(step.provider, prices, {}, tariffs));
  }
  return doubles;
}

export interface ReplayStep {
  key: string;
  label: string;
  provider: string;
  outcome: RunOutcome | 'not_attempted';
  reason: string | null;
  operationId: string | null;
  quotedMaxMicros: bigint;
  confirmedMicros: bigint | null;
  releasedMicros: bigint;
  /** Calls that actually reached the test double for this operation. */
  dispatches: number;
  availableAfterDecisionMicros: bigint | null;
}

export interface Replay {
  mode: 'simulated';
  scenario: string;
  workspaceId: string;
  jobId: string;
  startedAt: string;
  steps: ReplayStep[];
  statement: Statement;
  totalDispatches: number;
}

/**
 * Runs the scenario once against a fresh job with the given limit. Steps run in order and the job stops at the
 * first request the ledger does not complete, which leaves a partial result instead of skipping ahead.
 */
export async function replayMarketBrief(db: Db, limitMicros: bigint, now = new Date()): Promise<Replay> {
  const workspaceId = `example-${randomUUID()}`;
  const actor: Actor = { workspaceId, actorId: 'example-operator' };
  await createWorkspace(
    db,
    {
      id: workspaceId,
      name: 'Example replay',
      members: [
        { actorId: 'example-owner', role: 'owner' },
        { actorId: 'example-operator', role: 'operator' },
      ],
    },
    now,
  );

  const doubles = exampleDoubles();

  const job = await createJob(
    db,
    actor,
    {
      clientRef: 'example-client',
      currency: CURRENCY,
      limitMicros,
      approvedProviders: [...doubles.keys()],
      allowedTools: MARKET_BRIEF.steps.map((step) => step.tool),
      dataClass: 'public',
    },
    now,
  );

  const quoteExpiresAt = new Date(now.getTime() + 15 * 60_000);
  const steps: ReplayStep[] = [];
  let stopped = false;
  for (const step of MARKET_BRIEF.steps) {
    const double = doubles.get(step.provider)!;
    if (stopped) {
      steps.push({
        key: step.key,
        label: step.label,
        provider: step.provider,
        outcome: 'not_attempted',
        reason: 'earlier_step_stopped',
        operationId: null,
        quotedMaxMicros: step.maxMicros,
        confirmedMicros: null,
        releasedMicros: 0n,
        dispatches: 0,
        availableAfterDecisionMicros: null,
      });
      continue;
    }
    const result = await runOperation(
      db,
      actor,
      job.id,
      {
        clientKey: step.key,
        label: step.label,
        provider: step.provider,
        tool: step.tool,
        currency: CURRENCY,
        maxMicros: step.maxMicros,
        quoteExpiresAt,
      },
      double,
      () => now,
    );
    steps.push({
      key: step.key,
      label: step.label,
      provider: step.provider,
      outcome: result.outcome,
      reason: result.reason,
      operationId: result.operation.id,
      quotedMaxMicros: step.maxMicros,
      confirmedMicros: result.operation.confirmedMicros,
      releasedMicros: result.operation.releasedMicros,
      dispatches: double.callsFor(result.operation.id),
      availableAfterDecisionMicros: result.availableAfterDecisionMicros,
    });
    if (result.outcome !== 'settled') stopped = true;
  }

  return {
    mode: 'simulated',
    scenario: MARKET_BRIEF.id,
    workspaceId,
    jobId: job.id,
    startedAt: now.toISOString(),
    steps,
    statement: await getStatement(db, actor, job.id),
    totalDispatches: [...doubles.values()].reduce((sum, double) => sum + double.calls.length, 0),
  };
}
