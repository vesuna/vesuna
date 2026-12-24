import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, test } from 'node:test';
import { purgeExpiredExamples } from '../src/api/example.ts';
import { openDb } from './helpers.ts';
import { type Answer, key, startApp, type TestApp, Visitor } from './http-helpers.ts';

const db = openDb();
let app: TestApp;
before(async () => {
  app = await startApp(db);
});
after(async () => {
  await app.close();
  await db.end();
});

// Counted per session: other test files create example jobs in the same database while these run.
const runCount = async (visitor: Visitor) => {
  const session = createHash('sha256').update(visitor.cookie.split('=')[1]!).digest('hex');
  return (await db.query('SELECT COUNT(*) AS n FROM sandbox_runs WHERE session_hash = $1', [session])).rows[0].n as number;
};

test('C24 server side: a signed-out visitor runs $0.50, $0.53, $0.44 and $0.60 and gets four separate results', async () => {
  const visitor = new Visitor(app);
  const session = await visitor.open();
  assert.equal(session.status, 201);
  assert.match(session.headers.getSetCookie()[0]!, /HttpOnly; SameSite=Strict/);

  const expected = [
    { limit: '500000', status: 'blocked', available: '70000', third: 0 },
    { limit: '530000', status: 'completed', available: '0', third: 1 },
    { limit: '440000', status: 'blocked', available: '10000', third: 0 },
    { limit: '600000', status: 'completed', available: '70000', third: 1 },
  ];
  const jobIds = new Set<string>();
  for (const want of expected) {
    const run = await visitor.run(want.limit);
    assert.equal(run.status, 201);
    assert.equal(run.json.mode, 'simulated');
    assert.match(run.json.notice, /^Simulated prices\./);
    assert.equal(run.json.limitMicros, want.limit);
    assert.equal(run.json.decision.status, want.status);
    assert.equal(run.json.totals.availableMicros, want.available);
    assert.equal(run.json.operations[2].dispatches, want.third);
    assert.equal(run.json.build, 'test-build');
    assert.equal(run.headers.get('cache-control'), 'private, no-store');
    jobIds.add(run.json.jobId);
  }
  assert.equal(jobIds.size, 4);
});

test('the blocked $0.50 run names the step, the shortfall and the smallest limit that completes', async () => {
  const visitor = new Visitor(app);
  await visitor.open();
  const run = await visitor.run('500000');
  assert.deepEqual(
    { ...run.json.decision, operationId: null },
    {
      status: 'blocked',
      reason: 'over_limit',
      operationId: null,
      label: 'Additional request',
      neededMicros: '100000',
      availableMicros: '70000',
      shortfallMicros: '30000',
    },
  );
  assert.equal(run.json.totals.confirmedMicros, '430000');
  assert.equal(run.json.minimumLimitToCompleteMicros, '530000');

  const early = await visitor.run('300000');
  assert.equal(early.json.decision.label, 'Market data');
  assert.equal(early.json.operations[2].state, 'not_attempted');

  const done = await visitor.run('530000');
  assert.equal(done.json.totals.confirmedMicros, '530000');
  assert.equal('minimumLimitToCompleteMicros' in done.json, false);
});

test('statements for both runs come back as JSON and CSV, private and labeled simulated on every row', async () => {
  const visitor = new Visitor(app);
  await visitor.open();
  const blocked = (await visitor.run('500000')).json;
  const completed = (await visitor.run('530000')).json;

  const json = await visitor.statement(blocked.jobId);
  assert.equal(json.status, 200);
  assert.equal(json.headers.get('cache-control'), 'private, no-store');
  assert.equal(json.json.mode, 'simulated');
  assert.equal(json.json.totals.confirmedMicros, '430000');
  assert.deepEqual(
    json.json.operations.map((line: { state: string; dispatches: number }) => [line.state, line.dispatches]),
    [
      ['settled', 1],
      ['settled', 1],
      ['denied', 0],
    ],
  );
  assert.equal(json.json.operations[2].confirmedMicros, null);
  assert.ok(json.json.omissions.length > 0);

  const csv = await visitor.statement(completed.jobId, 'csv');
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type')!, /^text\/csv/);
  assert.equal(csv.headers.get('cache-control'), 'private, no-store');
  const rows = csv.text.trim().split('\r\n');
  assert.equal(rows.length, 5);
  for (const row of rows.slice(1)) assert.equal(row.split(',')[1], 'simulated');
  assert.match(rows[4]!, /^total,simulated,.*,530000,0,20000,.*,530000,0,USD,/);
});

test('one idempotency key yields one job, even when two requests race', async () => {
  const visitor = new Visitor(app);
  await visitor.open();
  const k = key();
  const first = await visitor.run('500000', k);
  const again = await visitor.run('500000', k);
  assert.equal(again.status, 200);
  assert.equal(again.headers.get('idempotent-replayed'), 'true');
  assert.equal(again.json.jobId, first.json.jobId);

  const changed = await visitor.run('530000', k);
  assert.equal(changed.status, 409);
  assert.equal(changed.json.error.code, 'idempotency_key_reused');

  const raceKey = key();
  const before = await runCount(visitor);
  const race = await Promise.all([visitor.run('500000', raceKey), visitor.run('500000', raceKey), visitor.run('500000', raceKey)]);
  assert.equal(race.filter((r) => r.status === 201).length, 1);
  for (const r of race) assert.ok(r.status === 201 || r.status === 200 || (r.status === 409 && r.json.error.code === 'run_in_progress'));
  assert.equal(await runCount(visitor), before + 1);
});

test('a run belongs to its session: others get 404, no cookie gets 401, an expired session gets 401', async () => {
  const local = await startApp(db);
  // A day in the past, so the purge below removes these sessions and none that another test file is using.
  local.time.now = new Date(local.time.now.getTime() - 24 * 60 * 60_000);
  try {
    const owner = new Visitor(local);
    const other = new Visitor(local);
    await owner.open();
    await other.open();
    const run = (await owner.run('500000')).json;

    const foreign = await other.statement(run.jobId);
    const missing = await other.statement('00000000-0000-4000-8000-000000000000');
    assert.equal(foreign.status, 404);
    assert.equal(foreign.text, missing.text);
    assert.equal((await new Visitor(local).statement(run.jobId)).status, 401);

    local.time.now = new Date(local.time.now.getTime() + 2 * 60 * 60_000 + 1);
    assert.equal((await owner.statement(run.jobId)).status, 401);
    assert.equal((await owner.run('500000')).status, 401);

    const removed = await purgeExpiredExamples({ db }, local.time.now);
    assert.ok(removed >= 2);
    const left = await db.query('SELECT COUNT(*) AS n FROM sandbox_runs WHERE job_id = $1', [run.jobId]);
    assert.equal(left.rows[0].n, 0);
  } finally {
    await local.close();
  }
});

test('a run needs the CSRF token and an allowed origin, and a refused request creates nothing', async () => {
  const visitor = new Visitor(app);
  await visitor.open();
  const before = await runCount(visitor);

  const noToken = await visitor.run('500000', key(), { headers: { 'x-csrf-token': '' } });
  const wrongToken = await visitor.run('500000', key(), { headers: { 'x-csrf-token': 'x'.repeat(43) } });
  const crossSite = await visitor.run('500000', key(), { headers: { origin: 'https://elsewhere.example' } });
  assert.deepEqual([noToken.status, wrongToken.status, crossSite.status], [403, 403, 403]);
  assert.equal(crossSite.json.error.code, 'origin_not_allowed');

  const sameSite = await visitor.run('500000', key(), { headers: { origin: app.url } });
  assert.equal(sameSite.status, 201);
  assert.equal(await runCount(visitor), before + 1);
});

test('invalid example input is rejected without creating a run', async () => {
  const visitor = new Visitor(app);
  await visitor.open();
  const before = await runCount(visitor);

  const cases: [unknown, number, string][] = [
    ['-1', 400, 'amount_malformed'],
    ['0.5', 400, 'amount_malformed'],
    ['', 400, 'amount_malformed'],
    [500000, 400, 'field_invalid'],
    ['10000001', 422, 'limit_above_example_maximum'],
    ['99999999999999999999999', 400, 'amount_malformed'],
  ];
  for (const [limit, status, code] of cases) {
    const result = await visitor.run(limit);
    assert.deepEqual([result.status, result.json.error.code], [status, code], `limit ${String(limit)}`);
  }
  assert.equal((await visitor.run('500000', key(), { body: { scenarioId: 'other' } })).json.error.code, 'scenario_unknown');
  assert.equal((await visitor.run('500000', key(), { body: { upstreamUrl: 'https://elsewhere.example' } })).json.error.code, 'field_unknown');
  assert.equal((await visitor.run('500000', 'short')).json.error.code, 'idempotency_key_required');
  assert.equal((await visitor.run('500000', key(), { headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await visitor.run('500000', key(), { body: { padding: 'x'.repeat(20_000) } })).status, 413);
  assert.equal(await runCount(visitor), before);
});

test('a zero limit is accepted and blocks the first request', async () => {
  const visitor = new Visitor(app);
  await visitor.open();
  const run = await visitor.run('0');
  assert.equal(run.status, 201);
  assert.equal(run.json.decision.label, 'Model step');
  assert.equal(run.json.totals.confirmedMicros, '0');
  assert.deepEqual(
    run.json.operations.map((o: { dispatches: number }) => o.dispatches),
    [0, 0, 0],
  );
});

test('rate limits and the per-session quota answer 429', async () => {
  const quota = await startApp(db, { limits: { exampleRunsPerSession: 2 } });
  const throttled = await startApp(db, { limits: { exampleRequestsPerMinute: 2 } });
  try {
    const a = new Visitor(quota);
    await a.open();
    assert.deepEqual([(await a.run('500000')).status, (await a.run('500000')).status], [201, 201]);
    const third = await a.run('500000');
    assert.deepEqual([third.status, third.json.error.code], [429, 'example_quota_reached']);

    const b = new Visitor(throttled);
    await b.open();
    await b.run('500000');
    await b.run('500000');
    const limited = await b.run('500000');
    assert.deepEqual([limited.status, limited.json.error.code], [429, 'rate_limited']);
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);
  } finally {
    await quota.close();
    await throttled.close();
  }
});

test('status, proof and error responses are honest and carry security headers', async () => {
  const status = await fetch(`${app.url}/status`);
  const body = (await status.json()) as Answer['json'];
  assert.equal(body.mode, 'simulated');
  assert.equal(body.database, 'ok');
  assert.deepEqual(body.testedLiveIntegrations, []);
  assert.ok(body.providers.every((p: { kind: string }) => p.kind === 'test-double'));
  assert.equal(status.headers.get('x-content-type-options'), 'nosniff');
  assert.match(status.headers.get('content-security-policy')!, /default-src 'none'/);

  const proof = (await (await fetch(`${app.url}/api/proof`)).json()) as Answer['json'];
  assert.deepEqual(
    { status: proof.status, message: proof.message, evidence: proof.evidence },
    { status: 'pending', message: 'Checks pending', evidence: null },
  );

  assert.equal((await fetch(`${app.url}/nope`)).status, 404);
  const wrongMethod = await fetch(`${app.url}/status`, { method: 'DELETE' });
  assert.deepEqual([wrongMethod.status, wrongMethod.headers.get('allow')], [405, 'GET']);

  // A link checker's HEAD gets the page's headers and no body, and never opens a session.
  const head = await fetch(`${app.url}/`, { method: 'HEAD' });
  assert.deepEqual([head.status, head.headers.get('content-type'), await head.text()], [200, 'text/html; charset=utf-8', '']);
  assert.match(head.headers.get('content-security-policy')!, /default-src 'none'/);
  assert.equal((await fetch(`${app.url}/status`, { method: 'HEAD' })).status, 200);
  const before = await db.query('SELECT count(*) AS n FROM sandbox_sessions');
  assert.equal((await fetch(`${app.url}/api/example/session`, { method: 'HEAD' })).status, 405);
  assert.deepEqual((await db.query('SELECT count(*) AS n FROM sandbox_sessions')).rows, before.rows);
});

test('twenty parallel runs cannot exceed a session quota of five', async () => {
  const quota = await startApp(db, { limits: { exampleRunsPerSession: 5 } });
  try {
    const visitor = new Visitor(quota);
    await visitor.open();
    const answers = await Promise.all(Array.from({ length: 20 }, () => visitor.run('530000')));
    assert.equal(answers.filter((a) => a.status === 201).length, 5);
    assert.equal(answers.filter((a) => a.status === 429 && a.json.error.code === 'example_quota_reached').length, 15);
  } finally {
    await quota.close();
  }
});

test('asking for the session again returns the same CSRF token, so a second tab does not break the first', async () => {
  const visitor = new Visitor(app);
  const first = await visitor.open();
  const token = first.json.csrfToken;
  const second = await visitor.open();
  assert.equal(second.status, 200);
  assert.equal(second.json.csrfToken, token);
  assert.equal((await visitor.run('500000', key(), { headers: { 'x-csrf-token': token } })).status, 201);
  const other = new Visitor(app);
  assert.notEqual((await other.open()).json.csrfToken, token);
});
