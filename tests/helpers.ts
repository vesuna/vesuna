import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { type Behavior, ProviderDouble } from '../src/adapters/double.ts';
import { CURRENCY } from '../src/core/money.ts';
import type { Actor, Job, OperationRequest } from '../src/core/types.ts';
import { connect } from '../src/ledger/db.ts';
import { type CreateJobInput, createJob, createWorkspace } from '../src/ledger/ledger.ts';

export const NOW = new Date('2026-01-15T12:00:00.000Z');
export const LATER = new Date('2026-01-15T13:00:00.000Z');
export const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

export function openDb(): pg.Pool {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set. Run the suite with "npm test".');
  return connect(url);
}

export interface World {
  owner: Actor;
  operator: Actor;
  job: Job;
  model: ProviderDouble;
}

/** A fresh workspace and job per test, so tests can share one database without seeing each other. */
export async function world(
  db: pg.Pool,
  limitMicros: bigint,
  options: { job?: Partial<CreateJobInput>; prices?: Record<string, bigint>; behaviors?: Record<string, Behavior> } = {},
): Promise<World> {
  const workspaceId = `test-${randomUUID()}`;
  await createWorkspace(
    db,
    {
      id: workspaceId,
      name: 'Test workspace',
      members: [
        { actorId: 'owner-1', role: 'owner' },
        { actorId: 'operator-1', role: 'operator' },
      ],
    },
    NOW,
  );
  const owner = { workspaceId, actorId: 'owner-1' };
  const operator = { workspaceId, actorId: 'operator-1' };
  const job = await createJob(
    db,
    operator,
    {
      clientRef: 'client-a',
      currency: CURRENCY,
      limitMicros,
      approvedProviders: ['model'],
      allowedTools: ['call'],
      dataClass: 'public',
      ...options.job,
    },
    NOW,
  );
  return { owner, operator, job, model: new ProviderDouble('model', options.prices ?? { call: 100_000n }, options.behaviors) };
}

export function request(key: string, maxMicros: bigint | null, overrides: Partial<OperationRequest> = {}): OperationRequest {
  return { clientKey: key, label: `Request ${key}`, provider: 'model', tool: 'call', currency: CURRENCY, maxMicros, quoteExpiresAt: LATER, ...overrides };
}

export const clock =
  (date: Date = NOW) =>
  () =>
    date;

export async function counts(db: pg.Pool, jobId: string): Promise<{ operations: number; events: number }> {
  const result = await db.query(
    'SELECT (SELECT COUNT(*) FROM operations WHERE job_id = $1)::int AS operations, (SELECT COUNT(*) FROM events WHERE job_id = $1)::int AS events',
    [jobId],
  );
  return result.rows[0];
}
