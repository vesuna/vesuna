import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { revokeToken } from '../src/api/auth.ts';
import { openDb } from './helpers.ts';
import { Client, key, startApp, type TestApp, team } from './http-helpers.ts';

const db = openDb();
let app: TestApp;
// A fresh server per test: each one gets its own doubles, so adapter call counts start at zero.
beforeEach(async () => {
  app = await startApp(db);
});
after(() => db.end());
const done = async () => app.close();

const SECRET = 'SECRET-SENTINEL-sk-live-4f9a';
const eventCount = async (jobId: string) => (await db.query('SELECT COUNT(*)::int AS n FROM events WHERE job_id = $1', [jobId])).rows[0].n as number;

test('a bearer token is required, and a revoked one stops working', async (t) => {
  t.after(done);
  const { operator } = await team(db, app);
  const body = { policyId: 'sandbox-market-brief', clientRef: 'client-a', limitMicros: '500000' };
  const anonymous = await fetch(`${app.url}/v1/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.headers.get('www-authenticate'), 'Bearer');
  assert.equal((await new Client(app, `jbk_${'a'.repeat(43)}`).post('/v1/jobs', body)).status, 401);
  assert.equal((await new Client(app, 'not-a-token').post('/v1/jobs', body)).status, 401);

  assert.equal((await operator.post('/v1/jobs', body)).status, 201);
  await revokeToken(db, operator.token);
  assert.equal((await operator.post('/v1/jobs', body)).status, 401);
});

test('a job is created from a named policy and returns its version and budget', async (t) => {
  t.after(done);
  const { operator } = await team(db, app);
  const created = await operator.post('/v1/jobs', {
    policyId: 'sandbox-market-brief',
    clientRef: 'client-a',
    limitMicros: '500000',
    clientFeeMicros: '2000000',
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.policyVersion, 1);
  assert.equal(created.json.mode, 'sandbox');
  assert.deepEqual(created.json.budget, { limitMicros: '500000', confirmedMicros: '0', heldMicros: '0', availableMicros: '500000' });

  const bad: [Record<string, unknown>, number, string][] = [
    [{ policyId: 'anything-goes', clientRef: 'c', limitMicros: '1' }, 422, 'policy_unknown'],
    [{ policyId: '__proto__', clientRef: 'c', limitMicros: '1' }, 422, 'policy_unknown'],
    [{ policyId: 'sandbox-market-brief', clientRef: 'c', limitMicros: '100000001' }, 422, 'limit_above_policy_maximum'],
    [{ policyId: 'sandbox-market-brief', clientRef: 'c', limitMicros: '0.5' }, 400, 'amount_malformed'],
    [{ policyId: 'sandbox-market-brief', clientRef: 'c', limitMicros: '1', approvedProviders: ['x'] }, 400, 'field_unknown'],
    [{ policyId: 'sandbox-market-brief', clientRef: 'c' }, 400, 'field_missing'],
  ];
  for (const [body, status, code] of bad) {
    const result = await operator.post('/v1/jobs', body);
    assert.deepEqual([result.status, result.json.error.code], [status, code]);
  }
});

test('the $0.50 job over HTTP: two requests settle, the third is blocked and never reaches the provider', async (t) => {
  t.after(done);
  const { operator } = await team(db, app);
  const jobId = await operator.job('500000');

  const model = await operator.operate(jobId, 'summarize');
  assert.equal(model.status, 200);
  assert.deepEqual(
    [
      model.json.decision,
      model.json.state,
      model.json.maximumMicros,
      model.json.confirmedMicros,
      model.json.releasedMicros,
      model.json.balance.availableMicros,
    ],
    ['allowed', 'settled', '200000', '180000', '20000', '320000'],
  );
  assert.deepEqual(model.json.destination, {
    provider: 'sandbox-model',
    kind: 'test-double',
    description: 'In-process test double. Nothing leaves the server.',
  });

  const data = await operator.operate(jobId, 'dataset-lookup');
  assert.equal(data.json.balance.availableMicros, '70000');

  const callsBefore = app.model.calls.length + app.data.calls.length;
  const extra = await operator.operate(jobId, 'follow-up');
  assert.deepEqual([extra.status, extra.json.decision, extra.json.state, extra.json.reason], [200, 'blocked', 'denied', 'over_limit']);
  assert.deepEqual([extra.json.maximumMicros, extra.json.confirmedMicros, extra.json.balance.availableMicros], ['100000', null, '70000']);
  assert.equal(app.model.calls.length + app.data.calls.length, callsBefore);
  assert.equal(app.model.callsFor(extra.json.operationId), 0);
  assert.equal(callsBefore, 2);
});

test('an operation key is honored: same body replays, a different body conflicts, a missing key is refused', async (t) => {
  t.after(done);
  const { operator } = await team(db, app);
  const jobId = await operator.job('500000');
  const k = key();
  const first = await operator.operate(jobId, 'summarize', k);
  const again = await operator.operate(jobId, 'summarize', k);
  assert.equal(again.json.operationId, first.json.operationId);
  assert.equal(again.json.state, 'settled');
  assert.equal(app.model.calls.length, 1);

  const changed = await operator.operate(jobId, 'follow-up', k);
  assert.deepEqual([changed.status, changed.json.error.code], [409, 'key_reused']);
  const missing = await operator.post(`/v1/jobs/${jobId}/operations`, { provider: 'sandbox-model', tool: 'summarize', label: 'x' });
  assert.deepEqual([missing.status, missing.json.error.code], [400, 'idempotency_key_required']);
  assert.equal(app.model.calls.length, 1);
});

test('eight concurrent HTTP requests never spend past the limit', async (t) => {
  t.after(done);
  const { operator } = await team(db, app);
  const jobId = await operator.job('350000');
  const results = await Promise.all(Array.from({ length: 8 }, () => operator.operate(jobId, 'follow-up')));
  assert.equal(results.filter((r) => r.json.decision === 'allowed').length, 3);
  assert.equal(results.filter((r) => r.json.decision === 'blocked').length, 5);
  assert.equal(app.model.calls.length, 3);
  const statement = await operator.get(`/v1/jobs/${jobId}/statement`);
  assert.deepEqual([statement.json.totals.confirmedMicros, statement.json.totals.availableMicros], ['300000', '50000']);
});

test('a stale quote, an unknown provider or tool, and a caller-supplied URL never reach a provider', async (t) => {
  t.after(done);
  const { operator } = await team(db, app);
  const jobId = await operator.job('500000');

  app.model.quoteTtlMs = 0;
  const stale = await operator.operate(jobId, 'summarize');
  assert.deepEqual([stale.json.decision, stale.json.reason], ['blocked', 'quote_expired']);
  app.model.quoteTtlMs = 5 * 60_000;

  const path = `/v1/jobs/${jobId}/operations`;
  const url = await operator.post(path, { provider: 'https://elsewhere.example/v1', tool: 'summarize', label: 'x' }, key());
  assert.deepEqual([url.status, url.json.error.code], [422, 'provider_unknown']);
  const tool = await operator.post(path, { provider: 'sandbox-model', tool: 'not-offered', label: 'x' }, key());
  assert.deepEqual([tool.status, tool.json.error.code], [422, 'tool_unknown']);
  const field = await operator.post(path, { provider: 'sandbox-model', tool: 'summarize', label: 'x', url: 'https://elsewhere.example' }, key());
  assert.deepEqual([field.status, field.json.error.code], [400, 'field_unknown']);
  const prompt = await operator.post(path, { provider: 'sandbox-model', tool: 'summarize', label: 'x', prompt: SECRET }, key());
  assert.equal(prompt.json.error.code, 'field_unknown');

  assert.equal(app.model.calls.length + app.data.calls.length, 0);
});

test('C16 to C18 over HTTP: only an owner approves, with the expected version, exactly once', async (t) => {
  t.after(done);
  const { owner, operator } = await team(db, app);
  const jobId = await operator.job('100000');
  const otherJob = await operator.job('100000');
  assert.equal((await operator.operate(jobId, 'summarize')).json.decision, 'blocked');

  const amendment = await operator.post(`/v1/jobs/${jobId}/amendments`, { limitMicros: '300000' });
  assert.deepEqual([amendment.status, amendment.json.state, amendment.json.policyVersion], [201, 'pending', 1]);
  const approve = { amendmentId: amendment.json.amendmentId, decision: 'approve', expectedPolicyVersion: 1 };
  const approvals = `/v1/jobs/${jobId}/approvals`;

  const byOperator = await operator.post(approvals, approve);
  assert.deepEqual([byOperator.status, byOperator.json.error.code], [403, 'owner_required']);
  const wrongJob = await owner.post(`/v1/jobs/${otherJob}/approvals`, approve);
  assert.deepEqual([wrongJob.status, wrongJob.json.error.code], [404, 'amendment_not_found']);
  const wrongVersion = await owner.post(approvals, { ...approve, expectedPolicyVersion: 7 });
  assert.deepEqual([wrongVersion.status, wrongVersion.json.error.code], [409, 'policy_version_stale']);
  assert.equal((await operator.operate(jobId, 'summarize')).json.decision, 'blocked');

  const approved = await owner.post(approvals, approve);
  assert.deepEqual([approved.status, approved.json.applied, approved.json.limitMicros, approved.json.policyVersion], [200, true, '300000', 2]);
  const replay = await owner.post(approvals, approve);
  assert.deepEqual([replay.json.applied, replay.json.policyVersion], [false, 2]);

  const fresh = await operator.operate(jobId, 'summarize');
  assert.deepEqual([fresh.json.decision, fresh.json.policyVersion], ['allowed', 2]);
  assert.equal(app.model.calls.length, 1);
  const statement = await owner.get(`/v1/jobs/${jobId}/statement`);
  assert.deepEqual(statement.json.limitHistory, [{ fromMicros: '100000', toMicros: '300000', policyVersion: 2 }]);

  const late = await operator.post(`/v1/jobs/${jobId}/amendments`, { limitMicros: '900000', expiresInSeconds: 60 });
  app.time.now = new Date(app.time.now.getTime() + 61_000);
  const expired = await owner.post(approvals, { amendmentId: late.json.amendmentId, decision: 'approve', expectedPolicyVersion: 2 });
  assert.deepEqual([expired.json.applied, expired.json.state, expired.json.limitMicros], [false, 'expired', '300000']);
});

test('C19 over HTTP: another workspace gets the same 404 as for a job that does not exist, and changes nothing', async (t) => {
  t.after(done);
  const mine = await team(db, app);
  const theirs = await team(db, app);
  const jobId = await mine.operator.job('500000');
  const op = await mine.operator.operate(jobId, 'summarize');
  const amendment = await mine.operator.post(`/v1/jobs/${jobId}/amendments`, { limitMicros: '900000' });
  const before = await eventCount(jobId);
  const calls = app.model.calls.length;
  const ghost = '00000000-0000-4000-8000-000000000000';

  for (const outsider of [theirs.owner, theirs.operator]) {
    const attempts = (id: string) => [
      outsider.get(`/v1/jobs/${id}/statement`),
      outsider.get(`/v1/jobs/${id}/statement?format=csv`),
      outsider.operate(id, 'follow-up'),
      outsider.post(`/v1/jobs/${id}/amendments`, { limitMicros: '900000' }),
      outsider.post(`/v1/jobs/${id}/operations/${op.json.operationId}/reconcile`, {}),
    ];
    const real = await Promise.all(attempts(jobId));
    const none = await Promise.all(attempts(ghost));
    for (const [index, result] of real.entries()) {
      assert.equal(result.status, 404);
      assert.equal(result.text, none[index]!.text);
      assert.ok(!result.text.includes(jobId));
    }
    const approval = await outsider.post(`/v1/jobs/${jobId}/approvals`, {
      amendmentId: amendment.json.amendmentId,
      decision: 'approve',
      expectedPolicyVersion: 1,
    });
    assert.equal(approval.status, 404);
  }
  assert.equal(await eventCount(jobId), before);
  assert.equal(app.model.calls.length, calls);
});

test('C21 the export carries no secret, no provider failure text and no live formula', async (t) => {
  t.after(done);
  const { operator } = await team(db, app);
  const jobId = await operator.job('500000');
  const formula = '=HYPERLINK("https://elsewhere.example","x")';

  app.model.behaviors.summarize = 'fail_no_charge';
  app.model.failureReason = `upstream echoed the prompt: ${SECRET}`;
  const failed = await operator.operate(jobId, 'summarize', key(), formula);
  assert.equal(failed.json.state, 'released');
  assert.equal(failed.json.reason, 'provider_reported_failure');
  assert.ok(!failed.text.includes(SECRET));
  app.data.requestIdNote = ` echo ${SECRET}`;
  await operator.operate(jobId, 'dataset-lookup', key(), '@SUM(1+1)');
  await operator.operate(jobId, 'follow-up', key(), '-2+3');

  // The raw text is in the private ledger, which is what makes this a test of the export boundary.
  const stored = await db.query("SELECT COUNT(*)::int AS n FROM operations WHERE job_id = $1 AND reason LIKE '%SECRET-SENTINEL%'", [jobId]);
  assert.equal(stored.rows[0].n, 1);

  const json = await operator.get(`/v1/jobs/${jobId}/statement`);
  const csv = await operator.get(`/v1/jobs/${jobId}/statement?format=csv`);
  for (const body of [json.text, csv.text]) {
    assert.ok(!body.includes(SECRET));
    assert.ok(!body.includes('echoed the prompt'));
    assert.ok(!body.includes(operator.token));
  }
  assert.equal(json.json.operations[0].label, formula);
  assert.equal(json.json.operations[1].providerRequestId, 'withheld', 'a provider id that is not a plain identifier is withheld');
  assert.equal(json.json.operations[2].providerRequestId, 'sandbox-model-2');
  assert.equal(json.json.operations[0].reconciliation, 'released_no_charge');
  assert.ok(json.json.omissions.includes('Credentials'));

  const cells = csv.text
    .split('\r\n')
    .slice(1, 4)
    .map((row) => row.split(',')[4]!);
  assert.ok(cells[0]!.startsWith(`"'=HYPERLINK(`));
  assert.equal(cells[1], "'@SUM(1+1)");
  assert.equal(cells[2], "'-2+3");
  assert.ok(app.log.every((entry) => !JSON.stringify(entry).includes(SECRET) && !JSON.stringify(entry).includes(operator.token)));
});

test('C11 and C13 over HTTP: a lost reply holds the money, a retry does not resend, reconcile settles once', async (t) => {
  t.after(done);
  const { operator } = await team(db, app);
  const jobId = await operator.job('500000');
  app.model.behaviors.summarize = 'accept_then_timeout';
  const k = key();

  const lost = await operator.operate(jobId, 'summarize', k);
  assert.deepEqual(
    [lost.json.state, lost.json.reason, lost.json.heldMicros, lost.json.balance.availableMicros],
    ['unknown', 'provider_timeout', '200000', '300000'],
  );
  const retry = await operator.operate(jobId, 'summarize', k);
  assert.deepEqual([retry.json.operationId, retry.json.state], [lost.json.operationId, 'unknown']);
  assert.equal(app.model.calls.length, 1);

  const path = `/v1/jobs/${jobId}/operations/${lost.json.operationId}/reconcile`;
  const callbacks = await Promise.all([operator.post(path, {}), operator.post(path, {}), operator.post(path, {})]);
  for (const result of callbacks) assert.deepEqual([result.status, result.json.state, result.json.confirmedMicros], [200, 'settled', '180000']);
  assert.equal((await operator.post(path, {})).json.balance.availableMicros, '320000');
  assert.equal(app.model.calls.length, 1);
  const settled = await db.query("SELECT COUNT(*)::int AS n FROM events WHERE job_id = $1 AND type = 'operation.settled'", [jobId]);
  assert.equal(settled.rows[0].n, 1);
});

test('C15 over HTTP: an overcharge is shown in full, the job freezes and later requests are blocked', async (t) => {
  t.after(done);
  const { operator } = await team(db, app);
  const jobId = await operator.job('500000');
  // Lowers the quoted maximum below what the double bills (250000), which is how a provider over-bills its own quote.
  (app.data as unknown as { tariffs: Record<string, bigint> }).tariffs['dataset-lookup'] = 200_000n;

  const over = await operator.operate(jobId, 'dataset-lookup');
  assert.deepEqual([over.json.state, over.json.reason, over.json.maximumMicros, over.json.confirmedMicros], ['settled', 'overcharge', '200000', '250000']);
  const statement = await operator.get(`/v1/jobs/${jobId}/statement`);
  assert.equal(statement.json.status, 'frozen');
  assert.deepEqual(statement.json.incidents, [
    { operationId: over.json.operationId, reservedMicros: '200000', chargedMicros: '250000', excessMicros: '50000' },
  ]);

  const next = await operator.operate(jobId, 'summarize');
  assert.deepEqual([next.json.decision, next.json.reason], ['blocked', 'job_frozen']);
  assert.equal(app.model.calls.length, 0);
});

test('C20 a local-only job is never sent to a hosted provider, and the reason is visible', async (t) => {
  t.after(done);
  const { operator } = await team(db, app);
  const created = await operator.post('/v1/jobs', { policyId: 'local-only', clientRef: 'client-a', limitMicros: '500000' });
  const jobId = created.json.jobId;
  for (const tool of ['summarize', 'dataset-lookup', 'follow-up']) {
    const result = await operator.operate(jobId, tool);
    assert.deepEqual([result.json.decision, result.json.reason], ['blocked', 'local_runner_unavailable']);
  }
  assert.equal(app.model.calls.length + app.data.calls.length, 0);
  const statement = await operator.get(`/v1/jobs/${jobId}/statement`);
  assert.deepEqual([statement.json.totals.rejectedCount, statement.json.totals.confirmedMicros], [3, '0']);
  assert.ok(
    statement.json.operations.every((line: { reason: string; dispatches: number }) => line.reason === 'local_runner_unavailable' && line.dispatches === 0),
  );
});

test('the request log, the ledger and the adapter call log agree', async (t) => {
  t.after(done);
  const { operator } = await team(db, app);
  const jobId = await operator.job('500000');
  const k = key();
  await operator.operate(jobId, 'summarize', k);
  await operator.operate(jobId, 'summarize', k);
  await operator.operate(jobId, 'dataset-lookup');
  await operator.operate(jobId, 'follow-up');
  await operator.operate(jobId, 'follow-up');

  const entries = app.log.filter((entry) => entry.route === '/v1/jobs/:jobId/operations' && entry.jobId === jobId);
  assert.equal(entries.length, 5);
  const allowedIds = new Set(entries.filter((entry) => entry.decision === 'allowed').map((entry) => entry.operationId));
  const blockedIds = new Set(entries.filter((entry) => entry.decision === 'blocked').map((entry) => entry.operationId));

  const ledger = await db.query(
    'SELECT state, COUNT(*)::int AS n, COALESCE(SUM(dispatch_attempts), 0)::int AS dispatches FROM operations WHERE job_id = $1 GROUP BY state',
    [jobId],
  );
  const byState = Object.fromEntries(ledger.rows.map((row) => [row.state, row]));
  assert.equal(allowedIds.size, byState.settled.n);
  assert.equal(blockedIds.size, byState.denied.n);
  assert.equal(byState.denied.dispatches, 0);
  assert.equal(app.model.calls.length + app.data.calls.length, byState.settled.dispatches);
  assert.equal(new Set([...app.model.calls, ...app.data.calls].map((call) => call.operationId)).size, allowedIds.size);
  for (const entry of entries)
    assert.deepEqual(Object.keys(entry).sort(), [
      'decision',
      'durationMs',
      'jobId',
      'method',
      'operationId',
      'requestId',
      'route',
      'state',
      'status',
      'workspaceId',
    ]);
});

test('an amendment cannot go above the policy maximum, even with an owner ready to approve', async (t) => {
  t.after(done);
  const { owner, operator } = await team(db, app);
  const jobId = await operator.job('100000000');
  const before = await eventCount(jobId);

  const over = await operator.post(`/v1/jobs/${jobId}/amendments`, { limitMicros: '100000001' });
  assert.deepEqual([over.status, over.json.error.code], [422, 'limit_above_policy_maximum']);
  const huge = await owner.post(`/v1/jobs/${jobId}/amendments`, { limitMicros: '900000000000000' });
  assert.equal(huge.status, 422);
  assert.equal(await eventCount(jobId), before);
  assert.equal((await operator.get(`/v1/jobs/${jobId}/statement`)).json.limitMicros, '100000000');
});

test('a deadline must be a full ISO instant, and inherited names are not accepted as fields', async (t) => {
  t.after(done);
  const { operator } = await team(db, app);
  const base = { policyId: 'sandbox-market-brief', clientRef: 'client-a', limitMicros: '500000' };
  for (const deadline of ['1', '2020', 'March 7', 'yesterday', '2027-01-31']) {
    const refused = await operator.post('/v1/jobs', { ...base, deadline });
    assert.deepEqual([refused.status, refused.json.error.code], [400, 'field_invalid'], deadline);
  }
  assert.equal((await operator.post('/v1/jobs', { ...base, deadline: '2027-01-31T17:00:00Z' })).status, 201);
  for (const name of ['toString', 'constructor', 'hasOwnProperty']) {
    const refused = await operator.post('/v1/jobs', { ...base, [name]: 'x' });
    assert.deepEqual([refused.status, refused.json.error.code], [400, 'field_unknown'], name);
  }
});

test('a request line that is not a URL gets a 400 and the server keeps answering', async (t) => {
  t.after(done);
  const { connect } = await import('node:net');
  const port = Number(new URL(app.url).port);
  const reply = await new Promise<string>((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write('GET //[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'));
    let text = '';
    socket.on('data', (chunk) => {
      text += chunk;
    });
    socket.on('end', () => resolve(text));
    socket.on('error', reject);
  });
  assert.match(reply, /^HTTP\/1\.1 400 /);
  assert.match(reply, /bad_request/);
  assert.equal((await fetch(`${app.url}/status`)).status, 200);
});
