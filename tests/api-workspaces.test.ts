import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { reconcileOnce } from '../src/worker/reconciler.ts';
import { at, openDb } from './helpers.ts';
import { type Answer, Client, key, startApp, type TestApp, team } from './http-helpers.ts';

const db = openDb();
let app: TestApp;
beforeEach(async () => {
  // Every test here signs up from loopback against one database, so the stored per-address cap is lifted.
  app = await startApp(db, { selfServe: true, limits: { workspacesPerHourPerAddress: 1000 } });
});
after(() => db.end());
const done = async () => app.close();

const signUp = (name: unknown, target = app, from?: string): Promise<Answer> =>
  fetch(`${target.url}/v1/workspaces`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(from ? { 'x-forwarded-for': from } : {}) },
    body: JSON.stringify({ name }),
  }).then(async (r) => {
    const text = await r.text();
    return { status: r.status, headers: r.headers, text, json: JSON.parse(text) };
  });

async function workspace(): Promise<{ id: string; owner: Client; operator: Client }> {
  const created = await signUp('Northwind research');
  assert.equal(created.status, 201);
  return { id: created.json.workspaceId, owner: new Client(app, created.json.tokens.owner), operator: new Client(app, created.json.tokens.operator) };
}

const callerJob = async (client: Client, limitMicros: string, extra: Record<string, unknown> = {}): Promise<string> => {
  const created = await client.post('/v1/jobs', { policyId: 'caller-reported', clientRef: 'brief-041', limitMicros, ...extra });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.mode, 'live');
  return created.json.jobId;
};

const reserve = (client: Client, jobId: string, maxMicros: string, idempotencyKey = key(), extra: Record<string, unknown> = {}) =>
  client.post(`/v1/jobs/${jobId}/reservations`, { label: 'Summarize filings', provider: 'openai', maxMicros, ...extra }, idempotencyKey);

test('anyone can open a workspace and gets an owner and an operator token, each shown once', async (t) => {
  t.after(done);
  const created = await signUp('  Northwind research  ');
  assert.equal(created.status, 201);
  assert.equal(created.json.name, 'Northwind research');
  assert.match(created.json.workspaceId, /^ws-[0-9a-f]{16}$/);
  assert.match(created.json.tokens.owner, /^jbk_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(created.json.tokens.owner, created.json.tokens.operator);
  assert.equal(created.headers.get('cache-control'), 'private, no-store');

  // Only hashes are stored.
  const stored = await db.query('SELECT token_hash FROM api_tokens WHERE workspace_id = $1', [created.json.workspaceId]);
  assert.equal(stored.rowCount, 2);
  for (const row of stored.rows) assert.ok(!created.text.includes(row.token_hash));

  const owner = await new Client(app, created.json.tokens.owner).get('/v1/workspace');
  assert.deepEqual([owner.status, owner.json.role, owner.json.name, owner.json.jobs], [200, 'owner', 'Northwind research', 0]);
  assert.equal((await new Client(app, created.json.tokens.operator).get('/v1/workspace')).json.role, 'operator');

  for (const name of ['', 'x', 'n'.repeat(81), 7]) assert.equal((await signUp(name)).status, 400);
  assert.equal(
    app.log.some((entry) => JSON.stringify(entry).includes(created.json.tokens.owner)),
    false,
  );
});

test('sign-up is off unless the deployment allows it, and is capped per address and per day', async (t) => {
  t.after(done);
  const closed = await startApp(db);
  t.after(() => closed.close());
  assert.equal((await signUp('Closed server', closed)).status, 404);

  // Its own address, because the cap is stored and other tests in this file sign up from loopback.
  const perAddress = await startApp(db, { selfServe: true, trustedProxyHops: 1, limits: { workspacesPerHourPerAddress: 2 } });
  t.after(() => perAddress.close());
  assert.equal((await signUp('First', perAddress, '198.51.100.7')).status, 201);
  assert.equal((await signUp('Second', perAddress, '198.51.100.7')).status, 201);
  const third = await signUp('Third', perAddress, '198.51.100.7');
  assert.deepEqual([third.status, third.json.error.code], [429, 'rate_limited']);

  const existing = (await db.query('SELECT COUNT(*) AS n FROM workspaces WHERE created_at > $1', [at(-24 * 60)])).rows[0].n as number;
  const perDay = await startApp(db, { selfServe: true, limits: { workspacesPerDay: existing } });
  t.after(() => perDay.close());
  const paused = await signUp('Late', perDay);
  assert.deepEqual([paused.status, paused.json.error.code], [429, 'signups_paused']);
});

test('a caller-reported job reserves before the call, settles the reported charge and blocks what no longer fits', async (t) => {
  t.after(done);
  const { operator } = await workspace();
  const jobId = await callerJob(operator, '500000');

  const first = await reserve(operator, jobId, '200000');
  assert.equal(first.status, 201);
  assert.deepEqual([first.json.decision, first.json.state, first.json.heldMicros], ['allowed', 'dispatching', '200000']);
  assert.equal(first.json.balance.availableMicros, '300000');
  assert.equal(first.json.destination.kind, 'caller-reported');

  const settled = await operator.post(`/v1/jobs/${jobId}/operations/${first.json.operationId}/settlement`, {
    chargedMicros: '180000',
    providerRequestId: 'resp_123',
  });
  assert.equal(settled.status, 200);
  assert.deepEqual([settled.json.state, settled.json.confirmedMicros, settled.json.releasedMicros], ['settled', '180000', '20000']);
  assert.equal(settled.json.balance.availableMicros, '320000');

  const second = await reserve(operator, jobId, '250000');
  assert.equal(second.json.decision, 'allowed');
  await operator.post(`/v1/jobs/${jobId}/operations/${second.json.operationId}/settlement`, { chargedMicros: '250000' });

  // $0.07 is left. A $0.10 request is refused and nothing is held for it.
  const third = await reserve(operator, jobId, '100000');
  assert.equal(third.status, 201);
  assert.deepEqual([third.json.decision, third.json.state, third.json.reason, third.json.heldMicros], ['blocked', 'denied', 'over_limit', '0']);
  assert.equal(third.json.balance.availableMicros, '70000');
  const refused = await operator.post(`/v1/jobs/${jobId}/operations/${third.json.operationId}/settlement`, { chargedMicros: '100000' });
  assert.deepEqual([refused.status, refused.json.error.code], [409, 'not_awaiting_settlement']);

  const statement = await operator.get(`/v1/jobs/${jobId}/statement`);
  assert.equal(statement.status, 200);
  assert.match(statement.json.notice, /^Caller-reported\./);
  assert.deepEqual(statement.json.totals, { confirmedMicros: '430000', heldMicros: '0', releasedMicros: '20000', availableMicros: '70000', rejectedCount: 1 });
  assert.deepEqual(
    statement.json.operations.map((line: { reconciliation: string; dispatches: number }) => [line.reconciliation, line.dispatches]),
    [
      ['reported_by_caller', 1],
      ['reported_by_caller', 1],
      ['not_applicable', 0],
    ],
  );

  const listed = await operator.get('/v1/jobs');
  assert.equal(listed.json.jobs.length, 1);
  assert.deepEqual(listed.json.jobs[0].budget, { limitMicros: '500000', confirmedMicros: '430000', heldMicros: '0', availableMicros: '70000' });
  assert.deepEqual([listed.json.jobs[0].requests, listed.json.jobs[0].blocked], [3, 1]);
});

test('a repeated reservation or settlement changes nothing, and a reused key with another amount is refused', async (t) => {
  t.after(done);
  const { operator } = await workspace();
  const jobId = await callerJob(operator, '500000');
  const k = key();
  const [a, b] = await Promise.all([reserve(operator, jobId, '200000', k), reserve(operator, jobId, '200000', k)]);
  assert.equal(a.json.operationId, b.json.operationId);
  assert.deepEqual([a.status, b.status].sort(), [200, 201]);
  const again = await reserve(operator, jobId, '200000', k);
  assert.deepEqual([again.status, again.json.replayed, again.json.state, again.json.balance.heldMicros], [200, true, 'dispatching', '200000']);
  const other = await reserve(operator, jobId, '300000', k);
  assert.deepEqual([other.status, other.json.error.code], [409, 'key_reused']);

  const path = `/v1/jobs/${jobId}/operations/${a.json.operationId}/settlement`;
  assert.equal((await operator.post(path, { chargedMicros: '150000', providerRequestId: 'r-1' })).status, 200);
  const repeat = await operator.post(path, { chargedMicros: '150000', providerRequestId: 'r-1' });
  assert.deepEqual([repeat.status, repeat.json.replayed, repeat.json.balance.confirmedMicros], [200, true, '150000']);
  const changed = await operator.post(path, { chargedMicros: '160000', providerRequestId: 'r-1' });
  assert.deepEqual([changed.status, changed.json.error.code], [409, 'settlement_mismatch']);
});

test('a failed request is released in full, and a hold nobody reports stays held', async (t) => {
  t.after(done);
  const { operator } = await workspace();
  const jobId = await callerJob(operator, '500000');
  const failed = await reserve(operator, jobId, '200000');
  const released = await operator.post(`/v1/jobs/${jobId}/operations/${failed.json.operationId}/release`, {});
  assert.deepEqual(
    [released.status, released.json.state, released.json.releasedMicros, released.json.balance.availableMicros],
    [200, 'released', '200000', '500000'],
  );

  const silent = await reserve(operator, jobId, '400000');
  await reconcileOnce(db, app.registry, { now: at(60) });
  const statement = await operator.get(`/v1/jobs/${jobId}/statement`);
  assert.deepEqual([statement.json.totals.heldMicros, statement.json.totals.availableMicros], ['400000', '100000']);
  const late = await operator.post(`/v1/jobs/${jobId}/operations/${silent.json.operationId}/settlement`, { chargedMicros: '390000' });
  assert.deepEqual([late.status, late.json.state], [200, 'settled']);
});

test('a charge above the reservation is recorded in full and freezes the job', async (t) => {
  t.after(done);
  const { operator } = await workspace();
  const jobId = await callerJob(operator, '500000');
  const held = await reserve(operator, jobId, '100000');
  const settled = await operator.post(`/v1/jobs/${jobId}/operations/${held.json.operationId}/settlement`, { chargedMicros: '130000' });
  assert.deepEqual([settled.json.overcharged, settled.json.jobStatus, settled.json.confirmedMicros], [true, 'frozen', '130000']);
  const next = await reserve(operator, jobId, '10000');
  assert.deepEqual([next.json.decision, next.json.reason], ['blocked', 'job_frozen']);
});

test('a job can be limited to named providers, and only its owner can cancel it', async (t) => {
  t.after(done);
  const { owner, operator } = await workspace();
  const jobId = await callerJob(operator, '500000', { providers: 'openai, serper' });
  assert.equal((await reserve(operator, jobId, '10000', key(), { provider: 'serper', tool: 'search' })).json.decision, 'allowed');
  const other = await reserve(operator, jobId, '10000', key(), { provider: 'anthropic' });
  assert.deepEqual([other.json.decision, other.json.reason], ['blocked', 'provider_not_approved']);

  const bad = await operator.post('/v1/jobs', { policyId: 'caller-reported', clientRef: 'c', limitMicros: '1', providers: 'https://evil.example' });
  assert.deepEqual([bad.status, bad.json.error.code], [400, 'field_invalid']);
  const wrongPolicy = await operator.post('/v1/jobs', { policyId: 'market-brief', clientRef: 'c', limitMicros: '1', providers: 'openai' });
  assert.equal(wrongPolicy.status, 400);
  assert.equal((await reserve(operator, jobId, '10000', key(), { provider: 'Not A Name' })).status, 400);

  assert.equal((await operator.post(`/v1/jobs/${jobId}/cancel`, {})).status, 403);
  assert.deepEqual((await owner.post(`/v1/jobs/${jobId}/cancel`, {})).json, { jobId, status: 'canceled' });
  const after = await reserve(operator, jobId, '10000');
  assert.deepEqual([after.json.decision, after.json.reason], ['blocked', 'job_canceled']);
});

test('the two kinds of job do not mix: no test double settles on a caller-reported job, and no caller report lands on a simulated job', async (t) => {
  t.after(done);
  const { operator } = await workspace();
  const reported = await callerJob(operator, '500000');
  const viaDouble = await operator.post(`/v1/jobs/${reported}/operations`, { provider: 'example-model', tool: 'summarize', label: 'x' }, key());
  assert.deepEqual([viaDouble.status, viaDouble.json.error.code], [409, 'caller_reported_job']);
  assert.equal(app.model.calls.length, 0);

  const simulated = await operator.job('500000');
  const viaReport = await reserve(operator, simulated, '10000');
  assert.deepEqual([viaReport.status, viaReport.json.error.code], [409, 'not_caller_reported']);
});

test('one workspace cannot see or touch another, and a job in another workspace looks missing', async (t) => {
  t.after(done);
  const mine = await workspace();
  const theirs = await workspace();
  const outsider = (await team(db, app)).operator;
  const jobId = await callerJob(mine.operator, '500000');
  const held = await reserve(mine.operator, jobId, '100000');

  for (const stranger of [theirs.operator, theirs.owner, outsider]) {
    assert.equal((await reserve(stranger, jobId, '1000')).status, 404);
    assert.equal((await stranger.post(`/v1/jobs/${jobId}/operations/${held.json.operationId}/settlement`, { chargedMicros: '1' })).status, 404);
    assert.equal((await stranger.post(`/v1/jobs/${jobId}/operations/${held.json.operationId}/release`, {})).status, 404);
    assert.equal((await stranger.post(`/v1/jobs/${jobId}/cancel`, {})).status, 404);
    assert.equal((await stranger.get(`/v1/jobs/${jobId}/statement`)).status, 404);
    assert.equal(
      (await stranger.get('/v1/jobs')).json.jobs.some((job: { jobId: string }) => job.jobId === jobId),
      false,
    );
  }
  assert.equal((await mine.operator.get(`/v1/jobs/${jobId}/statement`)).json.totals.heldMicros, '100000');
});

test('the owner replaces a lost or leaked token, and the old one stops working', async (t) => {
  t.after(done);
  const { owner, operator } = await workspace();
  assert.equal((await operator.post('/v1/tokens', { role: 'operator' })).status, 403);
  const issued = await owner.post('/v1/tokens', { role: 'operator' });
  assert.equal(issued.status, 201);
  assert.equal((await operator.get('/v1/workspace')).status, 401);
  assert.equal((await new Client(app, issued.json.token).get('/v1/workspace')).json.role, 'operator');

  const rotated = await owner.post('/v1/tokens', { role: 'owner' });
  assert.equal((await owner.get('/v1/workspace')).status, 401);
  assert.equal((await new Client(app, rotated.json.token).get('/v1/workspace')).json.role, 'owner');
  assert.equal((await new Client(app, rotated.json.token).post('/v1/tokens', { role: 'admin' })).status, 400);
});

test('the console page is served, and the route list and status say workspaces are open', async (t) => {
  t.after(done);
  const page = await fetch(`${app.url}/dashboard`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy') ?? '', /script-src 'self'/);
  assert.match(await page.text(), /<title>[^<]*Vesuna/);
  for (const asset of ['console.js', 'console.css']) assert.equal((await fetch(`${app.url}/assets/${asset}`)).status, 200);

  const index = (await (await fetch(`${app.url}/api`)).json()) as Answer['json'];
  assert.equal(index.mode, 'workspaces-and-examples');
  const signUpRoute = index.routes.find((r: { method: string; path: string }) => r.method === 'POST' && r.path === '/v1/workspaces');
  assert.equal(signUpRoute.access, 'Open.');
  const status = (await (await fetch(`${app.url}/status`)).json()) as Answer['json'];
  assert.deepEqual(status.workspaces, { signUp: 'open', callerReportedJobs: true, walletSignIn: true });
  assert.equal(status.mode, 'workspaces-and-examples');

  const { operator } = await workspace();
  await callerJob(operator, '900000');
  const totals = (await (await fetch(`${app.url}/api/example/ledger`)).json()) as Answer['json'];
  assert.equal(
    totals.jobs.some((row: { mode: string }) => row.mode !== 'simulated'),
    false,
  );
});
