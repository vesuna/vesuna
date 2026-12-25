import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { issueToken } from '../src/api/auth.ts';
import { CURRENCY } from '../src/core/money.ts';
import { replayMarketBrief } from '../src/fixtures/market-brief.ts';
import { createJob, createWorkspace, requestOperation } from '../src/ledger/ledger.ts';
import { purgeRetained, RETENTION_ACTOR, RETENTION_DAYS, retentionDue, retentionSchedule } from '../src/ledger/retention.ts';
import { openDb, request } from './helpers.ts';
import { startApp } from './http-helpers.ts';

const NOW = new Date('2026-06-01T12:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60_000);
const MEMBERS = [
  { actorId: 'owner', role: 'owner' as const },
  { actorId: 'operator', role: 'operator' as const },
];

function fresh() {
  const db = openDb();
  after(() => db.end());
  const count = async (table: string, workspaceId: string) =>
    Number((await db.query(`SELECT COUNT(*) AS n FROM ${table} WHERE ${table === 'workspaces' ? 'id' : 'workspace_id'} = $1`, [workspaceId])).rows[0].n);
  const signedUp = async (id: string, openedAt: Date) => {
    await createWorkspace(db, { id, name: 'Signed up', members: MEMBERS }, openedAt);
    return issueToken(db, { workspaceId: id, actorId: 'owner' }, openedAt);
  };
  const job = (workspaceId: string, at: Date) =>
    createJob(
      db,
      { workspaceId, actorId: 'operator' },
      { clientRef: 'c', currency: CURRENCY, limitMicros: 500_000n, approvedProviders: ['model'], allowedTools: ['call'], dataClass: 'public' },
      at,
    );
  return { db, count, signedUp, job };
}

test('an example run older than the retention time goes whole and leaves a record with counts', async () => {
  const { db, count } = fresh();
  const old = await replayMarketBrief(db, 500_000n, daysAgo(RETENTION_DAYS + 1));
  const recent = await replayMarketBrief(db, 500_000n, daysAgo(RETENTION_DAYS - 1));
  const journal = await count('events', old.workspaceId);
  assert.ok(journal > 0);

  assert.deepEqual(await retentionDue(db, NOW), { exampleRuns: 1, unusedWorkspaces: 0 });
  assert.deepEqual(await purgeRetained(db, NOW), { exampleRuns: 1, unusedWorkspaces: 0, more: false });

  for (const table of ['workspaces', 'members', 'jobs', 'operations', 'events']) assert.equal(await count(table, old.workspaceId), 0, table);
  const record = (await db.query('SELECT * FROM workspace_deletions WHERE workspace_id = $1', [old.workspaceId])).rows[0];
  assert.equal(record.deleted_by, RETENTION_ACTOR);
  assert.equal(record.jobs, 1);
  assert.equal(record.events, journal);
  assert.equal(new Date(record.deleted_at).toISOString(), NOW.toISOString());

  assert.equal(await count('workspaces', recent.workspaceId), 1);
  assert.ok((await count('events', recent.workspaceId)) > 0);
  assert.deepEqual(await purgeRetained(db, NOW), { exampleRuns: 0, unusedWorkspaces: 0, more: false });
});

test('an example run from a former build, named sandbox-, is treated the same', async () => {
  const { db, count } = fresh();
  await createWorkspace(db, { id: 'sandbox-0f0f', name: 'Example replay', members: MEMBERS }, daysAgo(40));
  assert.equal((await purgeRetained(db, NOW)).exampleRuns, 1);
  assert.equal(await count('workspaces', 'sandbox-0f0f'), 0);
});

test('a signed-up workspace that never got a job goes after the retention time, and its token stops working', async () => {
  const { db, count, signedUp } = fresh();
  await signedUp('ws-old-empty', daysAgo(RETENTION_DAYS + 1));
  await signedUp('ws-new-empty', daysAgo(RETENTION_DAYS - 1));
  assert.deepEqual(await retentionDue(db, NOW), { exampleRuns: 0, unusedWorkspaces: 1 });
  assert.deepEqual(await purgeRetained(db, NOW), { exampleRuns: 0, unusedWorkspaces: 1, more: false });
  assert.equal(await count('workspaces', 'ws-old-empty'), 0);
  assert.equal(await count('api_tokens', 'ws-old-empty'), 0);
  assert.equal(await count('workspaces', 'ws-new-empty'), 1);
  assert.equal(await count('api_tokens', 'ws-new-empty'), 1);
  const record = (await db.query('SELECT * FROM workspace_deletions WHERE workspace_id = $1', ['ws-old-empty'])).rows[0];
  assert.deepEqual([record.deleted_by, record.jobs, record.operations, record.events], [RETENTION_ACTOR, 0, 0, 0]);
});

test('a workspace with a job is never removed, however old, and its journal cannot be deleted', async () => {
  const { db, count, signedUp, job } = fresh();
  await signedUp('ws-used', daysAgo(400));
  const made = await job('ws-used', daysAgo(399));
  await requestOperation(db, { workspaceId: 'ws-used', actorId: 'operator' }, made.id, request('first', 100_000n), daysAgo(399));
  const journal = await count('events', 'ws-used');
  assert.deepEqual(await purgeRetained(db, NOW), { exampleRuns: 0, unusedWorkspaces: 0, more: false });
  assert.equal(await count('workspaces', 'ws-used'), 1);
  assert.equal(await count('events', 'ws-used'), journal);
  await assert.rejects(db.query('DELETE FROM events WHERE workspace_id = $1', ['ws-used']), /append-only/);
});

test('workspaces the example pages and sign-up did not create are left alone', async () => {
  const { db, count, job } = fresh();
  // Created with the admin command on a self-hosted server: any id, no jobs yet.
  await createWorkspace(db, { id: 'acme', name: 'Operator made', members: MEMBERS }, daysAgo(90));
  // Named like an example run, but it has a token, so somebody is using it.
  await createWorkspace(db, { id: 'example-team', name: 'Operator made', members: MEMBERS }, daysAgo(90));
  await issueToken(db, { workspaceId: 'example-team', actorId: 'owner' }, daysAgo(90));
  // Named like an example run, with a live job.
  await createWorkspace(db, { id: 'example-live', name: 'Operator made', members: MEMBERS }, daysAgo(90));
  const live = await job('example-live', daysAgo(90));
  await db.query("UPDATE jobs SET mode = 'live' WHERE id = $1", [live.id]);

  assert.deepEqual(await retentionDue(db, NOW), { exampleRuns: 0, unusedWorkspaces: 0 });
  assert.deepEqual(await purgeRetained(db, NOW), { exampleRuns: 0, unusedWorkspaces: 0, more: false });
  for (const id of ['acme', 'example-team', 'example-live']) assert.equal(await count('workspaces', id), 1, id);
});

test('a pass stops at its size limit, says so, and the next pass takes the rest', async () => {
  const { db } = fresh();
  for (let i = 0; i < 5; i += 1) await replayMarketBrief(db, 500_000n, daysAgo(60 - i));
  for (let i = 0; i < 3; i += 1) await createWorkspace(db, { id: `ws-idle-${i}`, name: 'Signed up', members: MEMBERS }, daysAgo(50));
  assert.deepEqual(await retentionDue(db, NOW), { exampleRuns: 5, unusedWorkspaces: 3 });
  assert.deepEqual(await purgeRetained(db, NOW, 4), { exampleRuns: 4, unusedWorkspaces: 0, more: true });
  assert.deepEqual(await purgeRetained(db, NOW, 4), { exampleRuns: 1, unusedWorkspaces: 3, more: true });
  assert.deepEqual(await purgeRetained(db, NOW, 4), { exampleRuns: 0, unusedWorkspaces: 0, more: false });
  assert.equal(Number((await db.query('SELECT COUNT(*) AS n FROM workspace_deletions')).rows[0].n), 8);
});

test('the schedule runs once an hour, continues at once while a pass is full, and logs only what it removed', async () => {
  const { db } = fresh();
  for (let i = 0; i < 60; i += 1) await createWorkspace(db, { id: `ws-idle-${i}`, name: 'Signed up', members: MEMBERS }, daysAgo(50));
  const logged: Record<string, unknown>[] = [];
  const run = retentionSchedule(db, (entry) => logged.push(entry));
  const left = async () => (await retentionDue(db, NOW)).unusedWorkspaces;

  await run(NOW);
  assert.equal(await left(), 10);
  await run(new Date(NOW.getTime() + 1000));
  assert.equal(await left(), 0);
  assert.deepEqual(logged, [
    { retention: 'removed', exampleRuns: 0, unusedWorkspaces: 50 },
    { retention: 'removed', exampleRuns: 0, unusedWorkspaces: 10 },
  ]);

  await createWorkspace(db, { id: 'ws-late', name: 'Signed up', members: MEMBERS }, daysAgo(50));
  await run(new Date(NOW.getTime() + 30 * 60_000));
  assert.equal(await left(), 1, 'within the hour nothing runs');
  await run(new Date(NOW.getTime() + 61 * 60_000 + 1000));
  assert.equal(await left(), 0);
  assert.equal(logged.length, 3);
});

test('scheduled removals do not use up the daily sign-up cap', async () => {
  const { db } = fresh();
  for (let i = 0; i < 3; i += 1) await createWorkspace(db, { id: `ws-idle-${i}`, name: 'Signed up', members: MEMBERS }, daysAgo(50));
  const app = await startApp(db, { selfServe: true, limits: { workspacesPerDay: 1 } });
  after(() => app.close());
  app.time.now = NOW;
  assert.equal((await purgeRetained(db, NOW)).unusedWorkspaces, 3);
  const open = () =>
    fetch(`${app.url}/v1/workspaces`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'New' }) });
  assert.equal((await open()).status, 201);
  assert.equal((await open()).status, 429);
});
