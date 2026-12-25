import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import type { AppOptions } from '../src/api/app.ts';
import { purgeSignupRecords, signupAddress } from '../src/api/workspaces.ts';
import { createWorkspace } from '../src/ledger/ledger.ts';
import { at, NOW, openDb } from './helpers.ts';
import { type Answer, Client, key, startApp, type TestApp } from './http-helpers.ts';

const db = openDb();
let app: TestApp;
const opened: TestApp[] = [];
async function open(overrides: Partial<AppOptions> = {}): Promise<TestApp> {
  const started = await startApp(db, { selfServe: true, ...overrides, limits: { workspacesPerHourPerAddress: 1000, ...overrides.limits } });
  opened.push(started);
  return started;
}
beforeEach(async () => {
  app = await open();
});
// Servers are closed here and not per test, so a failed assertion cannot leave one listening.
after(async () => {
  await Promise.all(opened.map((started) => started.close()));
  await db.end();
});

const signUp = (name: unknown, target = app, headers: Record<string, string> = {}): Promise<Answer> =>
  fetch(`${target.url}/v1/workspaces`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ name }) }).then(
    async (r) => {
      const text = await r.text();
      return { status: r.status, headers: r.headers, text, json: JSON.parse(text) };
    },
  );

async function workspace(target = app): Promise<{ id: string; owner: Client; operator: Client }> {
  const created = await signUp('Northwind research', target);
  assert.equal(created.status, 201, created.text);
  return { id: created.json.workspaceId, owner: new Client(target, created.json.tokens.owner), operator: new Client(target, created.json.tokens.operator) };
}

const callerJob = async (client: Client, limitMicros: string): Promise<string> => {
  const created = await client.post('/v1/jobs', { policyId: 'caller-reported', clientRef: 'brief-041', limitMicros });
  assert.equal(created.status, 201, created.text);
  return created.json.jobId;
};
const reserve = (client: Client, jobId: string, maxMicros: string, idempotencyKey = key()) =>
  client.post(`/v1/jobs/${jobId}/reservations`, { label: 'Summarize filings', provider: 'openai', maxMicros }, idempotencyKey);
const report = (client: Client, jobId: string, operationId: string, chargedMicros: string) =>
  client.post(`/v1/jobs/${jobId}/operations/${operationId}/settlement`, { chargedMicros, providerRequestId: 'resp_1' });

/** A caller-reported job frozen by one report of $0.13 against a $0.10 hold. */
async function frozenJob(team: { operator: Client }, limitMicros = '500000'): Promise<string> {
  const jobId = await callerJob(team.operator, limitMicros);
  const held = await reserve(team.operator, jobId, '100000');
  const settled = await report(team.operator, jobId, held.json.operationId, '130000');
  assert.deepEqual([settled.json.overcharged, settled.json.jobStatus], [true, 'frozen']);
  return jobId;
}

const count = async (table: string, workspaceId: string): Promise<number> =>
  (await db.query(`SELECT COUNT(*) AS n FROM ${table} WHERE ${table === 'workspaces' ? 'id' : 'workspace_id'} = $1`, [workspaceId])).rows[0].n;

test('the owner token reopens a frozen caller-reported job; the operator token and another workspace cannot', async () => {
  const mine = await workspace();
  const theirs = await workspace();
  const jobId = await frozenJob(mine);
  const path = `/v1/jobs/${jobId}/resume`;

  const byOperator = await mine.operator.post(path, { acknowledgedIncidents: 1 });
  assert.deepEqual([byOperator.status, byOperator.json.error.code], [403, 'owner_required']);
  for (const stranger of [theirs.owner, theirs.operator]) assert.equal((await stranger.post(path, { acknowledgedIncidents: 1 })).status, 404);
  assert.equal(
    (await fetch(`${app.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"acknowledgedIncidents":1}' })).status,
    401,
  );
  for (const body of [{}, { acknowledgedIncidents: '1' }, { acknowledgedIncidents: 0 }, { acknowledgedIncidents: 1, note: 'x' }]) {
    assert.equal((await mine.owner.post(path, body)).status, 400);
  }
  const wrong = await mine.owner.post(path, { acknowledgedIncidents: 2 });
  assert.deepEqual([wrong.status, wrong.json.error.code], [409, 'incidents_changed']);
  assert.equal((await reserve(mine.operator, jobId, '10000')).json.reason, 'job_frozen');

  const resumed = await mine.owner.post(path, { acknowledgedIncidents: 1 });
  assert.equal(resumed.status, 200);
  assert.deepEqual(resumed.json, {
    jobId,
    status: 'open',
    applied: true,
    acknowledgedIncidents: 1,
    budget: { limitMicros: '500000', confirmedMicros: '130000', heldMicros: '0', availableMicros: '370000' },
  });
  assert.equal(resumed.headers.get('cache-control'), 'private, no-store');

  const next = await reserve(mine.operator, jobId, '100000');
  assert.deepEqual([next.json.decision, next.json.balance.availableMicros], ['allowed', '270000']);

  const statement = await mine.operator.get(`/v1/jobs/${jobId}/statement`);
  assert.deepEqual([statement.json.status, statement.json.statusReason, statement.json.incidentsAwaitingReview], ['open', null, 0]);
  assert.equal(statement.json.totals.confirmedMicros, '130000');
  assert.deepEqual(statement.json.incidents, [
    { operationId: statement.json.operations[0].operationId, reservedMicros: '100000', chargedMicros: '130000', excessMicros: '30000' },
  ]);
  assert.deepEqual(statement.json.incidentReviews, [{ decision: 'resumed', incidents: 1, at: NOW.toISOString() }]);
  assert.equal((await mine.operator.get('/v1/jobs')).json.jobs[0].status, 'open');

  const journal = await db.query("SELECT actor_id FROM events WHERE job_id = $1 AND type = 'job.resumed'", [jobId]);
  assert.deepEqual(
    journal.rows.map((row) => row.actor_id),
    ['owner'],
  );
});

test('a resume sent again, or sent five times at once, reopens the job once', async () => {
  const team = await workspace();
  const jobId = await frozenJob(team);
  const answers = await Promise.all(Array.from({ length: 5 }, () => team.owner.post(`/v1/jobs/${jobId}/resume`, { acknowledgedIncidents: 1 })));
  assert.deepEqual(
    answers.map((answer) => answer.status),
    [200, 200, 200, 200, 200],
  );
  assert.equal(answers.filter((answer) => answer.json.applied).length, 1);
  const later = await team.owner.post(`/v1/jobs/${jobId}/resume`, { acknowledgedIncidents: 1 });
  assert.deepEqual([later.status, later.json.applied, later.json.status], [200, false, 'open']);
  assert.equal((await db.query("SELECT COUNT(*) AS n FROM events WHERE job_id = $1 AND type = 'job.resumed'", [jobId])).rows[0].n, 1);

  const fresh = await callerJob(team.operator, '500000');
  const notFrozen = await team.owner.post(`/v1/jobs/${fresh}/resume`, { acknowledgedIncidents: 1 });
  assert.deepEqual([notFrozen.status, notFrozen.json.error.code], [409, 'not_frozen']);
});

test('a second overcharge reported while the owner decides keeps the job frozen until it is read too', async () => {
  const team = await workspace();
  const jobId = await callerJob(team.operator, '900000');
  const inFlight = await reserve(team.operator, jobId, '100000');
  const first = await reserve(team.operator, jobId, '100000');
  await report(team.operator, jobId, first.json.operationId, '130000');

  const [late, resume] = await Promise.all([
    report(team.operator, jobId, inFlight.json.operationId, '150000'),
    team.owner.post(`/v1/jobs/${jobId}/resume`, { acknowledgedIncidents: 1 }),
  ]);
  assert.deepEqual([late.status, late.json.overcharged, late.json.jobStatus], [200, true, 'frozen']);
  const statement = await team.owner.get(`/v1/jobs/${jobId}/statement`);
  assert.equal(statement.json.status, 'frozen');
  assert.equal(statement.json.totals.confirmedMicros, '280000');
  // Whichever call landed first, the overcharge the owner had not read is still waiting.
  assert.equal(statement.json.incidentsAwaitingReview, resume.status === 200 ? 1 : 2);
  if (resume.status !== 200) assert.equal(resume.json.error.code, 'incidents_changed');

  const read = await team.owner.post(`/v1/jobs/${jobId}/resume`, { acknowledgedIncidents: 2 });
  assert.deepEqual([read.status, read.json.applied, read.json.budget.availableMicros], [200, true, '620000']);
});

test('the owner can still close a frozen job instead of reopening it', async () => {
  const team = await workspace();
  const jobId = await frozenJob(team);
  assert.equal((await team.owner.post(`/v1/jobs/${jobId}/cancel`, {})).json.status, 'canceled');
  const resume = await team.owner.post(`/v1/jobs/${jobId}/resume`, { acknowledgedIncidents: 1 });
  assert.deepEqual([resume.status, resume.json.error.code], [409, 'job_canceled']);
  assert.equal((await team.owner.get(`/v1/jobs/${jobId}/statement`)).json.totals.confirmedMicros, '130000');
});

test('sign-up caps count one IPv6 /64 as one address', () => {
  assert.equal(signupAddress('203.0.113.7'), '203.0.113.7');
  assert.equal(signupAddress('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(signupAddress('2001:db8:12:3400:1:2:3:4'), '2001:db8:12:3400::/64');
  assert.equal(signupAddress('2001:0DB8:0012:3400:ffff:ffff:ffff:ffff'), '2001:db8:12:3400::/64');
  assert.equal(signupAddress('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(signupAddress('2001:db8:0:0:9::1'), '2001:db8:0:0::/64');
  assert.equal(signupAddress('::1'), '0:0:0:0::/64');
  assert.equal(signupAddress('fe80::1%en0'), 'fe80:0:0:0::/64');
  assert.equal(signupAddress('unknown'), 'unknown');
});

test('the per-address sign-up cap is stored, so a restart does not hand the address a new allowance', async () => {
  const hops = { trustedProxyHops: 1, limits: { workspacesPerHourPerAddress: 2 } };
  const from = (ip: string) => ({ 'x-forwarded-for': ip });
  const before = await open(hops);
  assert.equal((await signUp('First', before, from('2001:db8:aa:1::10'))).status, 201);
  assert.equal((await signUp('Second', before, from('2001:db8:aa:1::20'))).status, 201);

  // A new app on the same database is what a restart or an eviction leaves: empty counters, the same rows.
  const restarted = await open(hops);
  const third = await signUp('Third', restarted, from('2001:db8:aa:1:ffff::30'));
  assert.deepEqual([third.status, third.json.error.code, third.headers.get('retry-after')], [429, 'rate_limited', '3600']);
  assert.equal((await signUp('Neighbor', restarted, from('2001:db8:aa:2::10'))).status, 201);

  const stored = await db.query('SELECT address_key FROM signups');
  assert.ok(stored.rows.every((row) => /^[0-9a-f]{64}$/.test(row.address_key)));
  const everything = JSON.stringify((await db.query('SELECT * FROM signups')).rows) + JSON.stringify((await db.query('SELECT * FROM settings')).rows);
  assert.equal(everything.includes('2001:db8'), false);

  restarted.time.now = at(61);
  assert.equal((await signUp('An hour later', restarted, from('2001:db8:aa:1::10'))).status, 201);
});

test('a refused sign-up stores nothing, and sign-up records are removed after 24 hours', async () => {
  const rows = async () => (await db.query('SELECT COUNT(*) AS n FROM signups')).rows[0].n as number;
  await purgeSignupRecords({ db }, at(72 * 60));
  assert.equal(await rows(), 0);
  assert.equal((await signUp('x')).status, 400);
  assert.equal(await rows(), 0);
  await workspace();
  assert.equal(await rows(), 1);
  assert.equal(await purgeSignupRecords({ db }, at(24 * 60 - 1)), 0);
  assert.equal(await purgeSignupRecords({ db }, at(24 * 60)), 1);
  assert.equal(await rows(), 0);
});

test('the daily cap still counts a workspace that was opened and deleted today', async () => {
  const counted = await db.query(
    'SELECT (SELECT COUNT(*) FROM workspaces WHERE created_at > $1) + (SELECT COUNT(*) FROM workspace_deletions WHERE deleted_at > $1) AS n',
    [at(-24 * 60)],
  );
  const today = counted.rows[0].n as number;
  const capped = await open({ limits: { workspacesPerDay: today + 1 } });
  const team = await workspace(capped);
  assert.equal((await team.owner.post('/v1/workspace/deletion', { confirmWorkspaceId: team.id })).status, 200);
  const next = await signUp('After a delete', capped);
  assert.deepEqual([next.status, next.json.error.code], [429, 'signups_paused']);
});

test('the owner deletes the workspace: every row goes, a record with counts stays, and other workspaces are untouched', async () => {
  const mine = await workspace();
  const theirs = await workspace();
  const jobId = await frozenJob(mine);
  await mine.owner.post(`/v1/jobs/${jobId}/resume`, { acknowledgedIncidents: 1 });
  await mine.operator.post(`/v1/jobs/${jobId}/amendments`, { limitMicros: '600000' });
  const blocked = await reserve(mine.operator, jobId, '900000');
  assert.equal(blocked.json.decision, 'blocked');
  const otherJob = await frozenJob(theirs);
  const otherEvents = await count('events', theirs.id);

  const path = '/v1/workspace/deletion';
  const byOperator = await mine.operator.post(path, { confirmWorkspaceId: mine.id });
  assert.deepEqual([byOperator.status, byOperator.json.error.code], [403, 'owner_required']);
  for (const body of [{}, { confirmWorkspaceId: theirs.id }, { confirmWorkspaceId: 'yes' }]) assert.equal((await mine.owner.post(path, body)).status, 400);
  const wrongId = await mine.owner.post(path, { confirmWorkspaceId: theirs.id });
  assert.equal(wrongId.json.error.code, 'confirmation_mismatch');
  assert.equal(await count('jobs', mine.id), 1);

  const events = await count('events', mine.id);
  const deleted = await mine.owner.post(path, { confirmWorkspaceId: mine.id });
  assert.equal(deleted.status, 200, deleted.text);
  assert.deepEqual(deleted.json.removed, { jobs: 1, operations: 2, limitRequests: 1, events, tokens: 2 });
  assert.deepEqual([deleted.json.workspaceId, deleted.json.deletedAt], [mine.id, NOW.toISOString()]);
  assert.match(deleted.json.retention, /deletion record remains/);

  for (const table of ['workspaces', 'members', 'api_tokens', 'jobs', 'operations', 'amendments', 'events']) {
    assert.equal(await count(table, mine.id), 0, table);
  }
  const record = (await db.query('SELECT * FROM workspace_deletions WHERE workspace_id = $1', [mine.id])).rows[0];
  assert.deepEqual(
    [record.deleted_by, record.jobs, record.operations, record.events, record.deleted_at.toISOString()],
    ['owner', 1, 2, events, NOW.toISOString()],
  );
  assert.equal(JSON.stringify(record).includes('Northwind'), false);

  for (const client of [mine.owner, mine.operator]) {
    assert.equal((await client.get('/v1/workspace')).status, 401);
    assert.equal((await client.get(`/v1/jobs/${jobId}/statement`)).status, 401);
    assert.equal((await client.post(path, { confirmWorkspaceId: mine.id })).status, 401);
  }

  // The other workspace keeps everything, and its journal still cannot be deleted.
  assert.equal(await count('events', theirs.id), otherEvents);
  assert.equal((await theirs.owner.get(`/v1/jobs/${otherJob}/statement`)).json.totals.confirmedMicros, '130000');
  await assert.rejects(db.query('DELETE FROM events WHERE workspace_id = $1', [theirs.id]), /append-only/);
  await assert.rejects(db.query('DELETE FROM events WHERE job_id = $1', [otherJob]), /append-only/);

  // The id is retired, so no later workspace can sit under the deletion record.
  await assert.rejects(createWorkspace(db, { id: mine.id, name: 'Again', members: [] }, NOW), /belonged to a deleted workspace/);
});

test('a workspace with money still on hold is not deleted until each hold is settled or released', async () => {
  const team = await workspace();
  const jobId = await callerJob(team.operator, '500000');
  const held = await reserve(team.operator, jobId, '200000');
  const path = '/v1/workspace/deletion';
  const refused = await team.owner.post(path, { confirmWorkspaceId: team.id });
  assert.deepEqual([refused.status, refused.json.error.code], [409, 'holds_open']);
  assert.equal((await team.operator.get('/v1/workspace')).status, 200);
  assert.equal(await count('workspace_deletions', team.id), 0);

  await team.operator.post(`/v1/jobs/${jobId}/operations/${held.json.operationId}/release`, {});
  assert.equal((await team.owner.post(path, { confirmWorkspaceId: team.id })).status, 200);
  assert.equal(await count('jobs', team.id), 0);
});

test('two deletions at once remove the workspace once, and a request already in flight finds nothing', async () => {
  const team = await workspace();
  const jobId = await callerJob(team.operator, '500000');
  const answers = await Promise.all([
    team.owner.post('/v1/workspace/deletion', { confirmWorkspaceId: team.id }),
    team.owner.post('/v1/workspace/deletion', { confirmWorkspaceId: team.id }),
    reserve(team.operator, jobId, '100000'),
    team.operator.get('/v1/workspace'),
  ]);
  const [first, second, reservation] = answers;
  // The loser is refused either at the token check or inside the transaction, depending on which it reached first.
  const statuses = [first!.status, second!.status].sort();
  assert.equal(statuses[0], 200);
  assert.ok(statuses[1] === 401 || statuses[1] === 404, `second deletion answered ${statuses[1]}`);
  assert.ok([401, 404, 409].includes(reservation!.status), `reservation answered ${reservation!.status}`);
  assert.equal(
    answers.some((answer) => answer.status >= 500),
    false,
  );
  if (reservation!.status === 409) {
    // The hold landed first and the deletion was refused, so the workspace must be whole.
    assert.equal(await count('jobs', team.id), 1);
  } else {
    for (const table of ['workspaces', 'members', 'api_tokens', 'jobs', 'operations', 'events']) assert.equal(await count(table, team.id), 0, table);
    assert.equal(await count('workspace_deletions', team.id), 1);
  }
});
