import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { openDb } from './helpers.ts';
import { type Answer, startApp, type TestApp, Visitor } from './http-helpers.ts';

const db = openDb();
let app: TestApp;
before(async () => {
  app = await startApp(db);
});
after(async () => {
  await app.close();
  await db.end();
});

const get = async (path: string): Promise<Answer['json']> => (await fetch(`${app.url}${path}`)).json();

test('the ledger totals are counted from the stored rows and name no job or session', async () => {
  const empty = await get('/api/sandbox/ledger');
  assert.deepEqual([empty.jobs, empty.operations, empty.events.count, empty.events.lastAt], [[], [], 0, null]);

  const visitor = new Visitor(app);
  await visitor.open();
  const run = await visitor.run('500000');
  assert.equal(run.json.decision.status, 'blocked');

  const response = await fetch(`${app.url}/api/sandbox/ledger`);
  const text = await response.text();
  const totals = JSON.parse(text);
  assert.deepEqual(totals.jobs, [{ mode: 'sandbox', count: 1, limitMicros: '500000' }]);
  const byState = Object.fromEntries(totals.operations.map((row: { state: string }) => [row.state, row]));
  assert.deepEqual([byState.settled.count, byState.settled.confirmedMicros, byState.settled.dispatches], [2, run.json.totals.confirmedMicros, 2]);
  assert.deepEqual([byState.denied.count, byState.denied.confirmedMicros, byState.denied.dispatches], [1, '0', 0]);
  assert.equal(totals.events.count, Number((await db.query('SELECT COUNT(*) AS n FROM events')).rows[0].n));
  assert.ok(totals.events.lastSeq >= totals.events.count);
  assert.deepEqual(totals.checks, { deniedOperationsThatWereDispatched: 0, jobsCommittedAboveTheirLimit: 0 });
  assert.ok(!text.includes(run.json.jobId));
  assert.equal(response.headers.get('set-cookie'), null);
});

test('the invariant counts move when a row breaks the rule', async () => {
  const rows = openDb();
  const broken = await startApp(rows);
  try {
    const visitor = new Visitor(broken);
    await visitor.open();
    const run = await visitor.run('500000');
    await rows.query('UPDATE jobs SET limit_micros = 1 WHERE id = $1', [run.json.jobId]);
    await rows.query("UPDATE operations SET dispatch_attempts = 1 WHERE job_id = $1 AND state = 'denied'", [run.json.jobId]);
    const totals = (await (await fetch(`${broken.url}/api/sandbox/ledger`)).json()) as Answer['json'];
    assert.deepEqual(totals.checks, { deniedOperationsThatWereDispatched: 1, jobsCommittedAboveTheirLimit: 1 });
  } finally {
    await broken.close();
    await rows.end();
  }
});

test('a run can be read back by the session that made it and by no one else', async () => {
  const owner = new Visitor(app);
  await owner.open();
  const run = await owner.run('530000');
  const path = `/api/sandbox/jobs/${run.json.jobId}`;

  const mine = await owner.get(path);
  assert.deepEqual([mine.status, mine.json.jobId, mine.json.decision.status, mine.json.kind], [200, run.json.jobId, 'completed', 'replay']);
  assert.equal(mine.headers.get('cache-control'), 'private, no-store');

  const stranger = new Visitor(app);
  await stranger.open();
  const theirs = await stranger.get(path);
  assert.deepEqual([theirs.status, theirs.json.error.code], [404, 'job_not_found']);
  const unknown = await owner.get('/api/sandbox/jobs/00000000-0000-4000-8000-000000000000');
  assert.deepEqual([unknown.status, unknown.json.error.code], [404, 'job_not_found']);
  const signedOut = await fetch(`${app.url}${path}`);
  assert.equal(signedOut.status, 401);
});

test('the recorded live run is one settled dispatch and one denial, and is kept apart from the checks', async () => {
  const record = await get('/api/live-run');
  assert.equal(record.runs, 1);
  assert.equal(record.statement.mode, 'live');
  const [paid, refused] = record.statement.lines;
  assert.deepEqual([paid.state, paid.dispatchAttempts, paid.providerRequestId], ['settled', 1, record.provider.predictionId]);
  assert.deepEqual([refused.state, refused.reason, refused.dispatchAttempts, refused.providerRequestId], ['denied', 'over_limit', 0, null]);
  assert.equal(BigInt(record.statement.confirmedMicros) + BigInt(record.statement.availableMicros), BigInt(record.statement.limitMicros));
  assert.match(record.where, /Not this deployment/);
  assert.ok(!JSON.stringify(record).includes('X-Amz'));

  const status = await get('/status');
  assert.deepEqual(status.testedLiveIntegrations, []);
  assert.deepEqual(
    status.recordedLiveRuns.map((run: { url: string; runs: number }) => [run.url, run.runs]),
    [['/api/live-run', 1]],
  );
  const proof = await get('/api/proof');
  assert.deepEqual([proof.status, proof.recordedLiveRun.url], ['pending', '/api/live-run']);
});

test('the index lists every API route the server answers, with who may call it', async () => {
  const index = await get('/api');
  const listed = new Map<string, { access: string; about?: string }>(
    index.routes.map((r: { method: string; path: string; access: string; about?: string }) => [`${r.method} ${r.path}`, r]),
  );
  for (const key of ['GET /api', 'GET /status', 'GET /api/proof', 'GET /api/live-run', 'GET /api/sandbox/ledger', 'POST /api/sandbox/jobs', 'POST /v1/jobs']) {
    assert.ok(listed.has(key), key);
  }
  assert.equal(listed.get('GET /api/sandbox/ledger')!.access, 'Open.');
  assert.equal(listed.get('GET /api/sandbox/jobs/:jobId')!.access, 'The sandbox session cookie.');
  assert.match(listed.get('POST /v1/jobs')!.access, /workspace token/);
  assert.ok(![...listed.keys()].some((key) => key.includes('/assets/') || key === 'GET /'));

  // Every open GET in the list answers 200 without a cookie.
  for (const [key, entry] of listed) {
    const [method, path] = key.split(' ') as [string, string];
    if (method !== 'GET' || entry.access !== 'Open.' || path === '/api/sandbox/session') continue;
    assert.equal((await fetch(`${app.url}${path}`)).status, 200, key);
  }
});
