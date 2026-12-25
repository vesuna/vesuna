import { ProviderDouble } from '../../src/adapters/double.ts';
import { CURRENCY, MAX_MICROS } from '../../src/core/money.ts';
import type { Actor } from '../../src/core/types.ts';
import { type Db, UniqueViolation } from '../../src/ledger/db.ts';
import {
  beginDispatch,
  createJob,
  createWorkspace,
  deleteWorkspace,
  getJob,
  getStatement,
  requestOperation,
  resumeJob,
  settle,
} from '../../src/ledger/ledger.ts';
import { runOperation } from '../../src/runner.ts';

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

const NOW = new Date('2026-01-15T12:00:00.000Z');
const LATER = new Date('2026-01-15T13:00:00.000Z');
const id = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;

async function workspace(db: Db): Promise<Actor> {
  const workspaceId = id('engine');
  await createWorkspace(db, { id: workspaceId, name: 'Engine check', members: [{ actorId: 'operator-1', role: 'operator' }] }, NOW);
  return { workspaceId, actorId: 'operator-1' };
}

const job = (db: Db, actor: Actor, limitMicros: bigint) =>
  createJob(
    db,
    actor,
    { clientRef: 'client-a', currency: CURRENCY, limitMicros, approvedProviders: ['model'], allowedTools: ['call'], dataClass: 'public' },
    NOW,
  );

async function rejects(run: () => Promise<unknown>, pattern: RegExp): Promise<boolean> {
  try {
    await run();
    return false;
  } catch (error) {
    return pattern.test(String(error instanceof Error ? error.message : error));
  }
}

/**
 * What the ledger needs from a database engine, checked the same way on every engine it runs on. The Node suite
 * runs this on the file database. A small Worker runs it inside a Durable Object, on the storage used in production.
 */
export async function conformance(db: Db, trials = 100): Promise<Check[]> {
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail = '') => checks.push({ name, ok, detail });

  // A transaction that fails leaves nothing behind.
  const rolled = id('rolled-back');
  await db
    .tx(async (client) => {
      await client.query('INSERT INTO workspaces (id, name, created_at) VALUES ($1, $2, $3)', [rolled, 'Rolled back', NOW]);
      throw new Error('stop');
    })
    .catch(() => {});
  const left = await db.query('SELECT 1 FROM workspaces WHERE id = $1', [rolled]);
  check('a failed transaction leaves no row behind', left.rowCount === 0, `rows left: ${left.rowCount}`);

  // Two workers race for the last of the budget: one hold, one dispatch, every time.
  let violations = 0;
  for (let trial = 0; trial < trials; trial += 1) {
    const actor = await workspace(db);
    const created = await job(db, actor, 100_000n);
    const model = new ProviderDouble('model', { call: 100_000n });
    const ask = (clientKey: string) => ({
      clientKey,
      label: `Request ${clientKey}`,
      provider: 'model',
      tool: 'call',
      currency: CURRENCY,
      maxMicros: 100_000n,
      quoteExpiresAt: LATER,
    });
    const clock = () => NOW;
    const results = await Promise.all([
      runOperation(db, actor, created.id, ask('worker-a'), model, clock),
      runOperation(db, actor, created.id, ask('worker-b'), model, clock),
    ]);
    const outcomes = results.map((result) => result.outcome).sort();
    const statement = await getStatement(db, actor, created.id);
    const ok =
      outcomes[0] === 'denied' &&
      outcomes[1] === 'settled' &&
      model.calls.length === 1 &&
      statement.confirmedMicros === 100_000n &&
      statement.availableMicros === 0n;
    if (!ok) violations += 1;
  }
  check('two workers racing for the last of a budget get one hold and one dispatch', violations === 0, `${trials} trials, ${violations} violations`);

  // The journal cannot be rewritten.
  const actor = await workspace(db);
  const journal = await job(db, actor, 100_000n);
  const noUpdate = await rejects(() => db.query("UPDATE events SET type = 'changed' WHERE job_id = $1", [journal.id]), /append-only/);
  const noDelete = await rejects(() => db.query('DELETE FROM events WHERE job_id = $1', [journal.id]), /append-only/);
  check('journal rows can be neither changed nor deleted', noUpdate && noDelete, `update refused: ${noUpdate}, delete refused: ${noDelete}`);

  // Deleting an example session removes the index of its runs.
  const session = id('session');
  await db.query('INSERT INTO sandbox_sessions (session_hash, csrf_hash, created_at, expires_at) VALUES ($1, $2, $3, $4)', [session, 'csrf', NOW, LATER]);
  await db.query('INSERT INTO sandbox_runs (session_hash, idempotency_key, fingerprint, created_at) VALUES ($1, $2, $3, $4)', [session, 'key-1', 'print', NOW]);
  await db.query('DELETE FROM sandbox_sessions WHERE session_hash = $1', [session]);
  const runs = await db.query('SELECT 1 FROM sandbox_runs WHERE session_hash = $1', [session]);
  check('deleting a session removes its runs', runs.rowCount === 0, `runs left: ${runs.rowCount}`);

  // A duplicate key is reported as a duplicate key, whatever the engine calls it.
  let typed = false;
  try {
    await createWorkspace(db, { id: actor.workspaceId, name: 'Again', members: [] }, NOW);
  } catch (error) {
    typed = error instanceof UniqueViolation;
  }
  check('a duplicate key is reported as a duplicate', typed);

  // The largest supported amount, a date and a list come back exactly as they went in.
  const exact = await createJob(
    db,
    actor,
    {
      clientRef: 'client-b',
      currency: CURRENCY,
      limitMicros: MAX_MICROS,
      approvedProviders: ['model', 'data'],
      allowedTools: ['call'],
      dataClass: 'public',
      deadline: LATER,
    },
    NOW,
  );
  const read = await getJob(db, actor, exact.id);
  const same =
    read.limitMicros === MAX_MICROS &&
    read.deadline instanceof Date &&
    read.deadline.getTime() === LATER.getTime() &&
    JSON.stringify(read.approvedProviders) === '["model","data"]';
  check('the largest amount, a date and a list are stored exactly', same, `limit ${read.limitMicros}, deadline ${String(read.deadline)}`);

  // A frozen job is reopened once however many owner calls arrive together, and its charge stays.
  const team = id('engine');
  await createWorkspace(db, { id: team, name: 'Engine check', members: [{ actorId: 'owner-1', role: 'owner' }] }, NOW);
  const owner = { workspaceId: team, actorId: 'owner-1' };
  const frozen = await job(db, owner, 500_000n);
  const ask = { clientKey: 'pricey', label: 'Pricey', provider: 'model', tool: 'call', currency: CURRENCY, maxMicros: 100_000n, quoteExpiresAt: LATER };
  const held = await requestOperation(db, owner, frozen.id, ask, NOW);
  await beginDispatch(db, owner, held.operation.id, NOW);
  await settle(db, owner, held.operation.id, { providerRequestId: 'bill-1', chargedMicros: 130_000n }, NOW);
  const wasFrozen = (await getJob(db, owner, frozen.id)).status === 'frozen';
  const resumes = await Promise.all(Array.from({ length: 10 }, () => resumeJob(db, owner, frozen.id, { acknowledgedIncidents: 1 }, NOW)));
  const reopened = await getStatement(db, owner, frozen.id);
  const once = resumes.filter((result) => result.applied).length;
  check(
    'a job frozen by an overcharge is reopened once and keeps the charge',
    wasFrozen && once === 1 && reopened.status === 'open' && reopened.confirmedMicros === 130_000n && reopened.incidents.length === 1,
    `frozen first: ${wasFrozen}, reopened ${once} time(s), confirmed ${reopened.confirmedMicros}`,
  );

  // Deleting a workspace takes its journal with it and leaves every other journal protected.
  const removed = await deleteWorkspace(db, owner, { confirmWorkspaceId: team }, NOW);
  const leftover = await db.query(
    `SELECT (SELECT COUNT(*) FROM events WHERE workspace_id = $1) + (SELECT COUNT(*) FROM operations WHERE workspace_id = $1)
          + (SELECT COUNT(*) FROM jobs WHERE workspace_id = $1) + (SELECT COUNT(*) FROM workspaces WHERE id = $1) AS n`,
    [team],
  );
  const stillProtected = await rejects(() => db.query('DELETE FROM events WHERE job_id = $1', [journal.id]), /append-only/);
  check(
    'a deleted workspace leaves no rows, and other journals still cannot be deleted',
    leftover.rows[0].n === 0 && removed.removed.events > 0 && stillProtected,
    `rows left: ${leftover.rows[0].n}, journal rows removed: ${removed.removed.events}, other journal protected: ${stillProtected}`,
  );

  return checks;
}
