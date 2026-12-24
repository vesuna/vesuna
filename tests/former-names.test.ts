import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { exampleRegistry } from '../src/adapters/registry.ts';
import { getJob, getStatement } from '../src/ledger/ledger.ts';
import { POLICIES } from '../src/policies.ts';
import { openDb, world } from './helpers.ts';
import { type Answer, key, startApp, type TestApp, team } from './http-helpers.ts';

// Rows written before the rename hold the former mode word, provider names and policy id. They must keep loading,
// and callers that still use a former name or path must keep working.
const db = openDb();
let app: TestApp;
before(async () => {
  app = await startApp(db);
});
after(async () => {
  await app.close();
  await db.end();
});

test('a job row stored with mode sandbox reads back as simulated', async () => {
  const w = await world(db, 500_000n);
  const stored = await db.query('SELECT mode FROM jobs WHERE id = $1', [w.job.id]);
  assert.equal(stored.rows[0].mode, 'sandbox', 'the column keeps the word its CHECK constraint allows');
  const created = await db.query("SELECT payload FROM events WHERE job_id = $1 AND type = 'job.created'", [w.job.id]);
  assert.equal(created.rows[0].payload.mode, 'sandbox');

  assert.equal(w.job.mode, 'simulated');
  assert.equal((await getJob(db, w.operator, w.job.id)).mode, 'simulated');
  assert.equal((await getStatement(db, w.operator, w.job.id)).mode, 'simulated');

  const live = await world(db, 500_000n, { job: { mode: 'live' } });
  assert.equal((await db.query('SELECT mode FROM jobs WHERE id = $1', [live.job.id])).rows[0].mode, 'live');
  assert.equal((await getStatement(db, live.operator, live.job.id)).mode, 'live');
});

test('a job created under the former policy id and provider names still runs, reads and exports', async () => {
  const { operator } = await team(db, app);
  const jobId = await operator.job('500000');
  // What the row looked like before the rename.
  await db.query('UPDATE jobs SET policy_id = $2, approved_providers = $3 WHERE id = $1', [
    jobId,
    'sandbox-market-brief',
    JSON.stringify(['sandbox-model', 'sandbox-data']),
  ]);

  const ran = await operator.post(`/v1/jobs/${jobId}/operations`, { provider: 'sandbox-model', tool: 'summarize', label: 'Summary' }, key());
  assert.deepEqual([ran.status, ran.json.decision, ran.json.state, ran.json.confirmedMicros], [200, 'allowed', 'settled', '180000']);
  assert.equal(ran.json.destination.kind, 'test-double');
  assert.equal(app.model.calls.length, 1, 'the former name reaches the same test double');

  // The limit ceiling comes from the policy, so this fails unless the former id resolves.
  const raise = await operator.post(`/v1/jobs/${jobId}/amendments`, { limitMicros: '530000' });
  assert.equal(raise.status, 201, raise.text);

  const listed = (await operator.get('/v1/jobs')).json.jobs.find((job: { jobId: string }) => job.jobId === jobId);
  assert.deepEqual([listed.policyId, listed.mode], ['market-brief', 'simulated']);

  const json = await operator.get(`/v1/jobs/${jobId}/statement`);
  assert.deepEqual([json.status, json.json.mode], [200, 'simulated']);
  const csv = (await operator.get(`/v1/jobs/${jobId}/statement?format=csv`)).text.trim().split('\r\n');
  for (const row of csv.slice(1)) assert.equal(row.split(',')[1], 'simulated');
});

test('the former policy id creates a job under the current policy', async () => {
  const { operator } = await team(db, app);
  const created = await operator.post('/v1/jobs', { policyId: 'sandbox-market-brief', clientRef: 'client-a', limitMicros: '500000' });
  assert.deepEqual([created.status, created.json.policyId, created.json.mode], [201, 'market-brief', 'simulated']);
});

test('former names are listed nowhere', async () => {
  const registry = exampleRegistry();
  for (const [former, current] of [
    ['sandbox-model', 'example-model'],
    ['sandbox-data', 'example-data'],
  ] as const) {
    assert.equal(registry.get(former)!.adapter, registry.get(current)!.adapter);
    assert.equal(registry.get(former)!.unlisted, true);
  }
  assert.ok(!Object.keys(POLICIES).some((id) => id.includes('sandbox')));

  const status = (await (await fetch(`${app.url}/status`)).json()) as Answer['json'];
  assert.deepEqual(status.providers.map((p: { name: string }) => p.name).sort(), ['example-data', 'example-model']);
  const index = await (await fetch(`${app.url}/api`)).text();
  assert.ok(!index.includes('sandbox'));
});

test('a request to a former /api/sandbox path is answered 308 with the same path and query under /api/example', async () => {
  const moved: [string, string, string][] = [
    ['GET', '/api/sandbox/scenario', '/api/example/scenario'],
    ['GET', '/api/sandbox/ledger?format=json&x=1', '/api/example/ledger?format=json&x=1'],
    ['POST', '/api/sandbox/jobs', '/api/example/jobs'],
    ['POST', '/api/sandbox/reviews/abc/limit-requests', '/api/example/reviews/abc/limit-requests'],
    ['DELETE', '/api/sandbox/anything/at/all', '/api/example/anything/at/all'],
    ['HEAD', '/api/sandbox/session', '/api/example/session'],
  ];
  for (const [method, from, to] of moved) {
    const response = await fetch(`${app.url}${from}`, { method, redirect: 'manual' });
    assert.deepEqual([response.status, response.headers.get('location')], [308, to], `${method} ${from}`);
  }
  for (const never of ['/api/sandbox', '/api/sandboxes']) assert.equal((await fetch(`${app.url}${never}`, { redirect: 'manual' })).status, 404);

  // Followed, the former address gives the answer of the current one.
  const followed = await fetch(`${app.url}/api/sandbox/scenario`);
  assert.deepEqual([followed.status, new URL(followed.url).pathname], [200, '/api/example/scenario']);
  assert.equal(((await followed.json()) as { mode: string }).mode, 'simulated');

  const index = (await (await fetch(`${app.url}/api`)).json()) as Answer['json'];
  assert.ok(index.routes.every((r: { path: string }) => !r.path.includes('sandbox')));
});
