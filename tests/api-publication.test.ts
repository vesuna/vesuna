import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { openDb } from './helpers.ts';
import { type Answer, Client, key, startApp, type TestApp } from './http-helpers.ts';

const db = openDb();
let app: TestApp;
beforeEach(async () => {
  app = await startApp(db, { selfServe: true, limits: { workspacesPerHourPerAddress: 1000 } });
});
after(() => db.end());
const done = async () => app.close();

const open = async (path: string): Promise<Answer['json']> => (await fetch(`${app.url}${path}`)).json();

async function workspace(name: string): Promise<{ id: string; owner: Client; operator: Client }> {
  const response = await fetch(`${app.url}/v1/workspaces`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
  const json = (await response.json()) as Answer['json'];
  assert.equal(response.status, 201);
  return { id: json.workspaceId, owner: new Client(app, json.tokens.owner), operator: new Client(app, json.tokens.operator) };
}

/** One job at $0.50: a $0.20 request charged $0.18, then a $0.40 request that no longer fits. */
async function usedJob(client: Client): Promise<string> {
  const job = await client.post('/v1/jobs', { policyId: 'caller-reported', clientRef: 'brief-041', limitMicros: '500000' });
  assert.equal(job.status, 201, job.text);
  const held = await client.post(`/v1/jobs/${job.json.jobId}/reservations`, { label: 'Summarize filings', provider: 'openai', maxMicros: '200000' }, key());
  assert.equal(held.json.decision, 'allowed');
  const settled = await client.post(`/v1/jobs/${job.json.jobId}/operations/${held.json.operationId}/settlement`, {
    chargedMicros: '180000',
    providerRequestId: 'req_123',
  });
  assert.equal(settled.status, 200, settled.text);
  const blocked = await client.post(`/v1/jobs/${job.json.jobId}/reservations`, { label: 'Second pass', provider: 'openai', maxMicros: '400000' }, key());
  assert.equal(blocked.json.decision, 'blocked');
  return job.json.jobId;
}

test('only the owner publishes a statement, and the public copy carries the ledger lines without any token', async (t) => {
  t.after(done);
  const { owner, operator } = await workspace('Northwind research');
  const jobId = await usedJob(operator);

  assert.equal((await operator.post(`/v1/jobs/${jobId}/publication`, {})).status, 403);
  assert.equal((await open('/api/statements')).statements.length, 0);

  const made = await owner.post(`/v1/jobs/${jobId}/publication`, {});
  assert.equal(made.status, 201, made.text);
  assert.match(made.json.publicId, /^[0-9a-f]{32}$/);
  assert.notEqual(made.json.publicId, jobId.replaceAll('-', ''));
  assert.equal(made.json.url, `/api/statements/${made.json.publicId}`);

  // Publishing again returns the same address.
  const again = await owner.post(`/v1/jobs/${jobId}/publication`, {});
  assert.deepEqual([again.status, again.json.publicId], [200, made.json.publicId]);

  const response = await fetch(`${app.url}${made.json.url}`);
  assert.equal(response.status, 200);
  const statement = (await response.json()) as Answer['json'];
  assert.equal(statement.publication.workspaceName, 'Northwind research');
  assert.equal(statement.jobId, jobId);
  assert.equal(statement.mode, 'live');
  assert.match(statement.notice, /^Caller-reported\./);
  assert.deepEqual(statement.totals, { confirmedMicros: '180000', heldMicros: '0', releasedMicros: '20000', availableMicros: '320000', rejectedCount: 1 });
  const [first, second] = statement.operations;
  assert.deepEqual([first.state, first.reconciliation, first.confirmedMicros, first.providerRequestId], ['settled', 'reported_by_caller', '180000', 'req_123']);
  assert.deepEqual([second.state, second.reason, second.dispatches], ['denied', 'over_limit', 0]);

  // Nothing that opens the workspace is in the public copy.
  const text = JSON.stringify(statement);
  assert.ok(!text.includes('jbk_'));
  assert.ok(!/ws-[0-9a-f]{16}/.test(text));

  assert.deepEqual(
    (await open('/api/statements')).statements.map((s: { publicId: string }) => s.publicId),
    [made.json.publicId],
  );
});

test('a withdrawn statement, an unknown id and another workspace all read as missing', async (t) => {
  t.after(done);
  const { owner, operator } = await workspace('Northwind research');
  const other = await workspace('Contoso');
  const jobId = await usedJob(operator);

  // Another workspace cannot publish this job, and the job looks missing to it.
  assert.equal((await other.owner.post(`/v1/jobs/${jobId}/publication`, {})).status, 404);

  const made = await owner.post(`/v1/jobs/${jobId}/publication`, {});
  assert.equal((await fetch(`${app.url}${made.json.url}`)).status, 200);

  assert.equal((await operator.post(`/v1/jobs/${jobId}/publication/withdrawal`, {})).status, 403);
  const withdrawn = await owner.post(`/v1/jobs/${jobId}/publication/withdrawal`, {});
  assert.deepEqual([withdrawn.status, withdrawn.json.withdrawn, withdrawn.json.public], [200, true, false]);
  assert.equal((await fetch(`${app.url}${made.json.url}`)).status, 404);
  const listed = (await open('/api/statements')).statements.map((entry: { publicId: string }) => entry.publicId);
  assert.ok(!listed.includes(made.json.publicId));

  // A later publication gets a new address. The old one stays dead.
  const second = await owner.post(`/v1/jobs/${jobId}/publication`, {});
  assert.equal(second.status, 201);
  assert.notEqual(second.json.publicId, made.json.publicId);
  assert.equal((await fetch(`${app.url}${made.json.url}`)).status, 404);
  assert.equal((await fetch(`${app.url}${second.json.url}`)).status, 200);

  for (const id of ['0'.repeat(32), 'nope', jobId]) assert.equal((await fetch(`${app.url}/api/statements/${id}`)).status, 404);

  // The owner's own statement does not change because of the two publication records.
  const mine = await owner.get(`/v1/jobs/${jobId}/statement`);
  assert.equal(mine.json.totals.confirmedMicros, '180000');
});

test('usage totals count workspace jobs from the tables and keep the automated check apart', async (t) => {
  t.after(done);
  const before = await open('/api/usage');
  const real = await workspace('Northwind research');
  const check = await workspace('Automated check 2026-12-25');
  await usedJob(real.operator);
  await usedJob(check.operator);
  await usedJob(check.operator);

  const usage = await open('/api/usage');
  const grew = (group: 'other' | 'automatedCheck', field: string): number => usage[group][field] - before[group][field];
  assert.deepEqual(
    [grew('other', 'workspaces'), grew('other', 'jobs'), grew('other', 'requestsAllowed'), grew('other', 'requestsBlocked'), grew('other', 'chargesReported')],
    [1, 1, 1, 1, 1],
  );
  assert.deepEqual([grew('automatedCheck', 'workspaces'), grew('automatedCheck', 'jobs'), grew('automatedCheck', 'chargesReported')], [1, 2, 2]);
  assert.equal(BigInt(usage.other.reportedChargesMicros) - BigInt(before.other.reportedChargesMicros), 180000n);
  assert.equal(BigInt(usage.other.blockedQuotedMicros) - BigInt(before.other.blockedQuotedMicros), 400000n);
  assert.equal(BigInt(usage.other.jobLimitsMicros) - BigInt(before.other.jobLimitsMicros), 500000n);
  assert.ok(usage.other.lastActivityAt);

  // Totals only: no workspace id, job id, name or token.
  const text = JSON.stringify(usage);
  assert.ok(!text.includes(real.id) && !text.includes('Northwind') && !text.includes('jbk_'));
});

test('a caller without a token is told where to get one, the workspace API lists itself, and proof links its commit', async (t) => {
  t.after(done);
  const refused = await fetch(`${app.url}/v1/jobs`);
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get('www-authenticate'), 'Bearer');
  assert.match(((await refused.json()) as Answer['json']).error.message, /GET \/api says how to get one/);

  const wrongMethod = await fetch(`${app.url}/v1/workspaces`);
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'POST');

  const index = await open('/v1');
  const listed = new Set(index.routes.map((r: { method: string; path: string }) => `${r.method} ${r.path}`));
  for (const wanted of ['GET /v1', 'GET /api/usage', 'GET /api/statements', 'GET /api/statements/:publicId', 'POST /v1/jobs/:jobId/publication'])
    assert.ok(listed.has(wanted), wanted);
  assert.equal(index.usage, '/api/usage');

  const proof = await open('/api/proof');
  if (proof.evidence && /^[0-9a-f]{40}$/.test(proof.evidence.commit)) {
    assert.equal(proof.source.commit, `https://github.com/vesuna/vesuna/commit/${proof.evidence.commit}`);
  } else {
    assert.equal(proof.source, null);
  }
});

test('activity separates labelled team use, counts workspaces once and measures repeat jobs', async (t) => {
  t.after(done);
  const before = (await open('/api/usage')).activity;
  const team = await workspace('Vesuna team: delivery');
  const counts = async () => {
    const a = (await open('/api/usage')).activity;
    assert.deepEqual(a.unclassified, before.unclassified);
    assert.deepEqual(a.checks, before.checks);
    return ['requested', 'reportedCost', 'costAndBlockOnSameJob', 'multipleJobsWithCost'].map((k) => a.team[k] - before.team[k]);
  };
  assert.deepEqual(await counts(), [0, 0, 0, 0]);
  await usedJob(team.operator);
  assert.deepEqual(await counts(), [1, 1, 1, 0]);
  await usedJob(team.operator);
  assert.deepEqual(await counts(), [1, 1, 1, 1]);
});

test('SDK usage counts first decisions, separates starters and internal runs and ignores invalid or missing tags', async (t) => {
  t.after(done);
  for (const [name, group] of [
    ['Acme', 'unclassified'],
    ['Automated check run', 'checks'],
    ['Vesuna team QA', 'team'],
    ['Dev', 'examples'],
  ] as const) {
    const { operator } = await workspace(name);
    const id = await operator.job('1000', { policyId: 'caller-reported', clientRef: group === 'examples' ? 'vesuna-sdk-example' : 'private-reference' });
    const reserve = async (requestId: string, tag: string) => {
      const response = await fetch(`${app.url}/v1/jobs/${id}/reservations`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + operator.token,
          'idempotency-key': requestId,
          ...(tag ? { 'x-vesuna-sdk': tag } : {}),
        },
        body: JSON.stringify({ label: 'Private label', provider: 'local', tool: 'test', maxMicros: '1000' }),
      });
      assert.ok(response.ok);
      return response.json();
    };
    const first = key();
    const tag = 'vesuna-langchain/0.1.1';
    const held = await reserve(first, tag);
    assert.equal((await reserve(first, 'vesuna-vercel-ai/0.1.1')).replayed, true);
    assert.equal(
      (await operator.post(`/v1/jobs/${id}/operations/${held.operationId}/settlement`, { chargedMicros: '600', providerRequestId: 'private-receipt' })).status,
      200,
    );
    const denied = key();
    await reserve(denied, tag);
    await reserve(denied, tag);
    await reserve(key(), 'untrusted');
    await reserve(key(), '');
    const usage = (await open('/api/usage')).sdkUsage;
    assert.deepEqual(usage.packages[0][group], { workspaces: 1, activated: 1, jobs: 1, requests: 2, settled: 1, blocked: 1 });
    assert.equal(usage.packages[2][group].requests, 0);
    assert.doesNotMatch(JSON.stringify(usage), /Acme|private-reference|Private label|private-receipt|untrusted/);
  }
});
