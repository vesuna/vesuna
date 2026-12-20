import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { openDb } from './helpers.ts';
import { type Answer, key, startApp, type TestApp, team, Visitor } from './http-helpers.ts';

const db = openDb();
let app: TestApp;
before(async () => {
  // The test clock never moves on its own, so the per-minute window would never reset between tests.
  app = await startApp(db, { limits: { sandboxRequestsPerMinute: 100_000, sessionsPerMinute: 1000 } });
});
after(async () => {
  await app.close();
  await db.end();
});

const at = (minutes: number) => new Date(app.time.now.getTime() + minutes * 60_000);
const base = (view: Answer) => `/api/sandbox/reviews/${view.json.jobId}`;
const sent = (view: Answer) => view.json.operations.map((op: { dispatches: number }) => op.dispatches);
const states = (view: Answer) => view.json.operations.map((op: { state: string }) => op.state);
const route = (view: Answer, id: string) => view.json.routes.find((r: { id: string }) => r.id === id);

async function visitor(): Promise<Visitor> {
  const v = new Visitor(app);
  await v.open();
  return v;
}

/** Starts a job, asks for the proposed limit and returns the view that waits for the owner. */
async function waitingForOwner(v: Visitor, outputId = 'table') {
  const started = await v.review(outputId);
  assert.equal(started.status, 201);
  const asked = await v.post(`${base(started)}/limit-requests`, { limitMicros: started.json.proposal.limitMicros });
  assert.equal(asked.status, 201);
  return { started, asked, request: asked.json.pendingRequest };
}

const decide = (v: Visitor, view: Answer, requestId: string, decision: string, expectedPolicyVersion: number) =>
  v.post(`${base(view)}/decisions`, { requestId, decision, expectedPolicyVersion });

test('C25 the job stops at its third call: two calls sent, the third refused, three cents short', async () => {
  const v = await visitor();
  const started = await v.review();
  assert.equal(started.status, 201);
  const j = started.json;
  assert.deepEqual([j.mode, j.kind, j.stage, j.limitMicros, j.policyVersion], ['sandbox', 'owner_review', 'operator_choice', '500000', 1]);
  assert.deepEqual(
    j.operations.map((op: { confirmedMicros: string | null }) => op.confirmedMicros),
    ['180000', '250000', null],
  );
  assert.deepEqual(states(started), ['settled', 'settled', 'denied']);
  assert.deepEqual(sent(started), [1, 1, 0]);
  assert.deepEqual(j.totals, { confirmedMicros: '430000', heldMicros: '0', releasedMicros: '20000', availableMicros: '70000', rejectedCount: 1 });
  assert.deepEqual(
    [j.lastBlocked.reason, j.lastBlocked.neededMicros, j.lastBlocked.availableMicros, j.lastBlocked.shortfallMicros],
    ['over_limit', '100000', '70000', '30000'],
  );
  assert.deepEqual(j.proposal, { routeId: 'standard', increaseMicros: '30000', limitMicros: '530000' });
  assert.equal(j.task.fixture, true);
  assert.equal(j.result, null);
});

test('C26 approval on the same job: asking and approving send nothing, a fresh key sends the follow-up once', async () => {
  const v = await visitor();
  const { started, asked, request } = await waitingForOwner(v);
  const jobId = started.json.jobId;
  assert.deepEqual([asked.json.stage, asked.json.limitMicros, asked.json.totalDispatches], ['owner_review', '500000', 2]);
  assert.deepEqual([request.requestedMicros, request.fromMicros, request.increaseMicros, request.policyVersion], ['530000', '500000', '30000', 1]);

  const approved = await decide(v, started, request.requestId, 'approve', 1);
  assert.deepEqual(
    [approved.status, approved.json.applied, approved.json.limitMicros, approved.json.policyVersion, approved.json.stage],
    [200, true, '530000', 2, 'operator_choice'],
  );
  // The whole ten-cent maximum now fits. Nothing was sent by the approval itself.
  assert.deepEqual([approved.json.totals.availableMicros, approved.json.totalDispatches, approved.json.proposal], ['100000', 2, null]);
  assert.deepEqual(states(approved), ['settled', 'settled', 'denied']);
  assert.equal(route(approved, 'standard').status, 'eligible');

  const again = await decide(v, started, request.requestId, 'approve', 1);
  assert.deepEqual([again.status, again.json.applied, again.json.limitMicros, again.json.policyVersion], [200, false, '530000', 2]);

  const nextKey = key();
  const done = await v.post(`${base(started)}/continuations`, { routeId: 'standard' }, nextKey);
  assert.deepEqual([done.status, done.json.outcome, done.json.stage, done.json.jobId], [200, 'settled', 'complete', jobId]);
  assert.deepEqual(states(done), ['settled', 'settled', 'denied', 'settled']);
  assert.deepEqual(sent(done), [1, 1, 0, 1]);
  assert.deepEqual(done.json.totals, { confirmedMicros: '530000', heldMicros: '0', releasedMicros: '20000', availableMicros: '0', rejectedCount: 1 });
  assert.equal(done.json.result.kind, 'fixture');

  const repeat = await v.post(`${base(started)}/continuations`, { routeId: 'standard' }, nextKey);
  assert.deepEqual([repeat.status, repeat.headers.get('idempotent-replayed'), repeat.json.operations.length], [200, 'true', 4]);
  assert.deepEqual(sent(repeat), [1, 1, 0, 1]);
  const extra = await v.post(`${base(started)}/continuations`, { routeId: 'standard' }, key());
  assert.deepEqual([extra.status, extra.json.error.code], [409, 'review_complete']);
  const otherBody = await v.post(`${base(started)}/continuations`, { routeId: 'compact' }, nextKey);
  assert.deepEqual([otherBody.status, otherBody.json.error.code], [409, 'idempotency_key_reused']);

  const statement = await v.statement(jobId);
  const s = statement.json;
  assert.deepEqual([s.jobId, s.mode, s.limitMicros, s.policyVersion], [jobId, 'sandbox', '530000', 2]);
  assert.deepEqual(s.limitHistory, [{ fromMicros: '500000', toMicros: '530000', policyVersion: 2 }]);
  assert.deepEqual(
    s.limitRequests.map((r: { state: string; requestedMicros: string }) => [r.state, r.requestedMicros]),
    [['approved', '530000']],
  );
  assert.deepEqual(
    s.operations.map((op: { state: string; dispatches: number }) => [op.state, op.dispatches]),
    [
      ['settled', 1],
      ['settled', 1],
      ['denied', 0],
      ['settled', 1],
    ],
  );
  // The refused request is counted as a refusal, never as a second charge.
  assert.deepEqual(s.totals, { confirmedMicros: '530000', heldMicros: '0', releasedMicros: '20000', availableMicros: '0', rejectedCount: 1 });
  assert.equal(s.operations[2].confirmedMicros, null);

  const csv = (await v.statement(jobId, 'csv')).text.trim().split('\r\n');
  assert.equal(csv.filter((row) => row.startsWith('operation,')).length, 4);
  const request_row = csv.find((row) => row.startsWith('limit_request,'))!.split(',');
  assert.deepEqual([request_row[1], request_row[2], request_row[6], request_row[15], request_row.at(-1)], ['sandbox', jobId, 'approved', '530000', '500000']);
  for (const row of csv.slice(1)) assert.equal(row.split(',')[1], 'sandbox');
});

test('C27 refusal on the same job: the limit stays, nothing is sent, and the refused request cannot be approved later', async () => {
  const v = await visitor();
  const { started, request } = await waitingForOwner(v);
  const kept = await decide(v, started, request.requestId, 'reject', 1);
  assert.deepEqual(
    [kept.status, kept.json.applied, kept.json.limitMicros, kept.json.policyVersion, kept.json.stage, kept.json.totalDispatches],
    [200, false, '500000', 1, 'operator_choice', 2],
  );
  assert.deepEqual(
    kept.json.requests.map((r: { state: string }) => r.state),
    ['rejected'],
  );
  assert.equal(kept.json.pendingRequest, null);
  assert.deepEqual(kept.json.proposal, { routeId: 'standard', increaseMicros: '30000', limitMicros: '530000' });

  const late = await decide(v, started, request.requestId, 'approve', 1);
  assert.deepEqual([late.json.applied, late.json.limitMicros], [false, '500000']);

  // Trying the same route again without a higher limit is refused again and still sends nothing.
  const retry = await v.post(`${base(started)}/continuations`, { routeId: 'standard' }, key());
  assert.deepEqual([retry.json.outcome, retry.json.stage, retry.json.totalDispatches], ['denied', 'operator_choice', 2]);
  assert.deepEqual(sent(retry), [1, 1, 0, 0]);

  const s = (await v.statement(started.json.jobId)).json;
  assert.deepEqual(
    [s.limitMicros, s.limitHistory, s.totals.confirmedMicros, s.totals.availableMicros, s.totals.rejectedCount],
    ['500000', [], '430000', '70000', 2],
  );
  assert.deepEqual(
    s.limitRequests.map((r: { state: string }) => r.state),
    ['rejected'],
  );
});

test('C28 a request the owner never answers lapses and leaves the limit alone', async () => {
  const v = await visitor();
  const { started, request } = await waitingForOwner(v);
  const now = app.time.now;
  try {
    app.time.now = at(11);
    const later = await v.get(base(started));
    assert.deepEqual([later.json.stage, later.json.pendingRequest, later.json.requests[0].state], ['operator_choice', null, 'lapsed']);
    const approved = await decide(v, started, request.requestId, 'approve', 1);
    assert.deepEqual(
      [approved.json.applied, approved.json.decidedRequest.state, approved.json.limitMicros, approved.json.totalDispatches],
      [false, 'expired', '500000', 2],
    );
    // The operator can ask again, and that is a new request.
    const asked = await v.post(`${base(started)}/limit-requests`, { limitMicros: '530000' });
    assert.equal(asked.status, 201);
    assert.notEqual(asked.json.pendingRequest.requestId, request.requestId);
  } finally {
    app.time.now = now;
  }
});

test('C29 a changed price is refused under the new limit, a stale approval is rejected, and the old key stays blocked', async () => {
  const v = await visitor();
  const { started, request } = await waitingForOwner(v);
  await decide(v, started, request.requestId, 'approve', 1);

  const before = await v.get(base(started));
  assert.deepEqual(before.json.priceChange, [{ routeId: 'standard', raisedMaxMicros: '120000' }]);

  const deniedKey = key();
  const changed = await v.post(`${base(started)}/continuations`, { routeId: 'standard', price: 'raised' }, deniedKey);
  assert.deepEqual([changed.json.outcome, changed.json.stage, changed.json.priceRaised, changed.json.totalDispatches], ['denied', 'operator_choice', true, 2]);
  assert.deepEqual(
    [changed.json.lastBlocked.neededMicros, changed.json.lastBlocked.availableMicros, changed.json.lastBlocked.shortfallMicros],
    ['120000', '100000', '20000'],
  );
  assert.deepEqual(changed.json.proposal, { routeId: 'standard', increaseMicros: '20000', limitMicros: '550000' });
  assert.deepEqual([route(changed, 'standard').quotedMaxMicros, route(changed, 'standard').priceChanged], ['120000', true]);
  assert.deepEqual(changed.json.priceChange, []);

  const wrongSum = await v.post(`${base(started)}/limit-requests`, { limitMicros: '530000' });
  assert.deepEqual([wrongSum.status, wrongSum.json.error.code], [409, 'proposal_changed']);
  const asked = await v.post(`${base(started)}/limit-requests`, { limitMicros: '550000' });
  const second = asked.json.pendingRequest;
  assert.equal(second.policyVersion, 2);

  // A page that still believes the job is on version 1 cannot approve.
  const stale = await decide(v, started, second.requestId, 'approve', 1);
  assert.deepEqual([stale.status, stale.json.error.code], [409, 'policy_version_stale']);
  assert.equal((await v.get(base(started))).json.limitMicros, '530000');

  const approved = await decide(v, started, second.requestId, 'approve', 2);
  assert.deepEqual([approved.json.applied, approved.json.limitMicros, approved.json.policyVersion, approved.json.totalDispatches], [true, '550000', 3, 2]);

  const old = await v.post(`${base(started)}/continuations`, { routeId: 'standard', price: 'raised' }, deniedKey);
  assert.deepEqual([old.status, old.headers.get('idempotent-replayed'), old.json.stage, old.json.totalDispatches], [200, 'true', 'operator_choice', 2]);
  assert.deepEqual(states(old), ['settled', 'settled', 'denied', 'denied']);

  const fresh = await v.post(`${base(started)}/continuations`, { routeId: 'standard' }, key());
  assert.deepEqual([fresh.json.outcome, fresh.json.stage], ['settled', 'complete']);
  assert.deepEqual(sent(fresh), [1, 1, 0, 0, 1]);
  assert.deepEqual([fresh.json.totals.confirmedMicros, fresh.json.totals.availableMicros, fresh.json.operations[4].confirmedMicros], ['550000', '0', '120000']);
  assert.deepEqual(fresh.json.limitHistory, [
    { fromMicros: '500000', toMicros: '530000', policyVersion: 2 },
    { fromMicros: '530000', toMicros: '550000', policyVersion: 3 },
  ]);
});

test('C31 route choice: a lower-cost route that fits is offered, sent once, and the limit is never touched', async () => {
  const v = await visitor();
  const started = await v.review('short-answer');
  assert.deepEqual(
    started.json.routes.map((r: { id: string; status: string; quotedMaxMicros: string; recommended: boolean }) => [
      r.id,
      r.status,
      r.quotedMaxMicros,
      r.recommended,
    ]),
    [
      ['standard', 'needs_limit', '100000', false],
      ['compact', 'eligible', '60000', true],
      ['partner', 'policy_excluded', '40000', false],
    ],
  );
  assert.equal(started.json.noEligibleRoute, false);
  assert.match(started.json.recommendation, /No quality comparison/);
  assert.deepEqual(started.json.proposal, { routeId: 'standard', increaseMicros: '30000', limitMicros: '530000' });

  const done = await v.post(`${base(started)}/continuations`, { routeId: 'compact' }, key());
  assert.deepEqual([done.json.outcome, done.json.stage, done.json.limitMicros, done.json.jobId], ['settled', 'complete', '500000', started.json.jobId]);
  assert.deepEqual(sent(done), [1, 1, 0, 1]);
  assert.deepEqual(done.json.totals, { confirmedMicros: '480000', heldMicros: '0', releasedMicros: '30000', availableMicros: '20000', rejectedCount: 1 });
  assert.deepEqual([done.json.requests, done.json.limitHistory], [[], []]);
});

test('C32 route choice: no eligible route when none fits, and a higher limit never opens a route the policy excludes', async () => {
  const v = await visitor();
  const started = await v.review('table');
  assert.deepEqual(
    started.json.routes.map((r: { status: string }) => r.status),
    ['needs_limit', 'output_not_supported', 'policy_excluded'],
  );
  assert.equal(started.json.noEligibleRoute, true);
  assert.match(started.json.recommendation, /^No route fits/);

  const compact = await v.post(`${base(started)}/continuations`, { routeId: 'compact' }, key());
  assert.deepEqual([compact.status, compact.json.error.code], [422, 'route_output_unsupported']);
  const partner = await v.post(`${base(started)}/continuations`, { routeId: 'partner' }, key());
  assert.deepEqual([partner.status, partner.json.error.code], [422, 'route_not_permitted']);

  const asked = await v.post(`${base(started)}/limit-requests`, { limitMicros: '530000' });
  const raised = await decide(v, started, asked.json.pendingRequest.requestId, 'approve', 1);
  // Four cents would fit easily now. The data policy still says no.
  assert.deepEqual([raised.json.totals.availableMicros, route(raised, 'partner').status, raised.json.noEligibleRoute], ['100000', 'policy_excluded', false]);
  const stillOut = await v.post(`${base(started)}/continuations`, { routeId: 'partner' }, key());
  assert.deepEqual([stillOut.status, stillOut.json.error.code], [422, 'route_not_permitted']);
  const after = await v.get(base(started));
  assert.deepEqual([after.json.operations.length, after.json.totalDispatches], [3, 2]);
  assert.equal(await modelCallsTo('sandbox-partner', started.json.jobId), 0);
});

/** Requests the ledger recorded for a provider on this job, refused or not. */
async function modelCallsTo(provider: string, jobId: string): Promise<number> {
  return (await db.query('SELECT COUNT(*)::int AS n FROM operations WHERE job_id = $1 AND provider = $2', [jobId, provider])).rows[0].n;
}

test('C33 the operator can stop the job: it is canceled, nothing more can be sent, and the statement says why', async () => {
  const v = await visitor();
  const started = await v.review('short-answer');
  const stopped = await v.post(`${base(started)}/stop`, {});
  assert.deepEqual([stopped.status, stopped.json.stage, stopped.json.status, stopped.json.totalDispatches], [200, 'stopped', 'canceled', 2]);
  assert.equal((await v.post(`${base(started)}/stop`, {})).json.stage, 'stopped');
  const more = await v.post(`${base(started)}/continuations`, { routeId: 'compact' }, key());
  assert.deepEqual([more.status, more.json.error.code], [409, 'review_stopped']);
  const s = (await v.statement(started.json.jobId)).json;
  assert.deepEqual([s.status, s.statusReason, s.totals.confirmedMicros], ['canceled', 'stopped_by_operator', '430000']);
});

test('C26 asking twice is one request, and starting twice with one key is one job', async () => {
  const v = await visitor();
  const startKey = key();
  const [a, b] = await Promise.all([v.review('table', startKey), v.review('table', startKey)]);
  const created = [a, b].filter((r) => r.status === 201);
  assert.equal(created.length, 1);
  const replay = await v.review('table', startKey);
  assert.deepEqual([replay.status, replay.headers.get('idempotent-replayed'), replay.json.jobId], [200, 'true', created[0]!.json.jobId]);
  assert.deepEqual([(await v.review('short-answer', startKey)).status], [409]);

  const started = created[0]!;
  const asks = await Promise.all(Array.from({ length: 6 }, () => v.post(`${base(started)}/limit-requests`, { limitMicros: '530000' })));
  for (const ask of asks) assert.ok(ask.status === 201 || ask.status === 200, `status ${ask.status}`);
  const now = await v.get(base(started));
  assert.equal(now.json.requests.length, 1);
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM amendments WHERE job_id = $1', [started.json.jobId])).rows[0].n, 1);
  // While the owner has not answered, the operator cannot send anything.
  const early = await v.post(`${base(started)}/continuations`, { routeId: 'standard' }, key());
  assert.deepEqual([early.status, early.json.error.code], [409, 'owner_review_pending']);
  assert.equal((await v.get(base(started))).json.totalDispatches, 2);
});

test('C30 role isolation: the visitor never holds a token or picks a role, and no one else can reach the job', async () => {
  const v = await visitor();
  const { started, request } = await waitingForOwner(v);
  const jobId = started.json.jobId;
  const paths = {
    limit: [`${base(started)}/limit-requests`, { limitMicros: '530000' }],
    decide: [`${base(started)}/decisions`, { requestId: request.requestId, decision: 'approve', expectedPolicyVersion: 1 }],
    go: [`${base(started)}/continuations`, { routeId: 'standard' }],
    stop: [`${base(started)}/stop`, {}],
  } as const;

  // No token exists for the disposable workspace, and no member other than the two fixed roles.
  const workspace = (await db.query('SELECT workspace_id FROM jobs WHERE id = $1', [jobId])).rows[0].workspace_id;
  assert.match(workspace, /^sandbox-/);
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM api_tokens WHERE workspace_id = $1', [workspace])).rows[0].n, 0);
  assert.equal(JSON.stringify(started.json).includes('token'), false);

  // A role or an actor in the body is an unknown field, not an instruction.
  for (const extra of [{ role: 'owner' }, { actorId: 'sandbox-owner' }, { actor: 'owner' }]) {
    const refused = await v.post(paths.limit[0], { ...paths.limit[1], ...extra });
    assert.deepEqual([refused.status, refused.json.error.code], [400, 'field_unknown']);
  }

  // Another visitor, with a valid session of their own, gets the same 404 as for a job that does not exist.
  const other = await visitor();
  const missing = '00000000-0000-4000-8000-000000000000';
  for (const [path, body] of Object.values(paths)) {
    const theirs = await other.post(path, body, key());
    const none = await other.post(path.replace(jobId, missing), body, key());
    assert.deepEqual([theirs.status, theirs.json], [404, none.json], path);
  }
  assert.equal((await other.get(base(started))).status, 404);
  assert.equal((await other.statement(jobId)).status, 404);

  // No cookie, a wrong CSRF token and another origin are all refused before anything is read.
  assert.equal((await new Visitor(app).post(paths.decide[0], paths.decide[1])).status, 401);
  assert.equal((await v.post(paths.decide[0], paths.decide[1], undefined, { 'x-csrf-token': 'x'.repeat(64) })).status, 403);
  assert.equal((await v.post(paths.decide[0], paths.decide[1], undefined, { origin: 'https://elsewhere.example' })).status, 403);

  // A workspace member with a real bearer token belongs to another tenant and cannot see or decide this job.
  const { owner } = await team(db, app);
  assert.equal((await owner.get(`/v1/jobs/${jobId}/statement`)).status, 404);
  const foreign = await owner.post(`/v1/jobs/${jobId}/approvals`, { amendmentId: request.requestId, decision: 'approve', expectedPolicyVersion: 1 });
  assert.equal(foreign.status, 404);

  // A job from the two-job comparison is not an owner-review job.
  const replay = await v.run('500000');
  assert.equal((await v.get(`/api/sandbox/reviews/${replay.json.jobId}`)).status, 404);

  const untouched = await v.get(base(started));
  assert.deepEqual(
    [untouched.json.stage, untouched.json.limitMicros, untouched.json.policyVersion, untouched.json.totalDispatches],
    ['owner_review', '500000', 1, 2],
  );
});

test('C30 the ledger, not the route, enforces the owner role on the sandbox job', async () => {
  const v = await visitor();
  const { started, request } = await waitingForOwner(v);
  const { decideAmendment } = await import('../src/ledger/ledger.ts');
  const workspaceId = (await db.query('SELECT workspace_id FROM jobs WHERE id = $1', [started.json.jobId])).rows[0].workspace_id;
  await assert.rejects(
    decideAmendment(db, { workspaceId, actorId: 'sandbox-operator' }, request.requestId, { approve: true, expectedPolicyVersion: 1 }),
    (error: { reason?: string }) => error.reason === 'owner_required',
  );
  assert.equal((await v.get(base(started))).json.limitMicros, '500000');
});

test('the options the page offers come from the server and are marked as a sandbox', async () => {
  const options = await new Visitor(app).get('/api/sandbox/review-options');
  assert.deepEqual([options.status, options.json.mode, options.json.startLimitMicros, options.json.id], [200, 'sandbox', '500000', 'owner-review']);
  assert.equal(options.json.questions.length, 3);
  assert.deepEqual(
    options.json.outputs.map((o: { id: string }) => o.id),
    ['short-answer', 'table'],
  );
  const refused = await (await visitor()).post('/api/sandbox/reviews', { scenarioId: 'owner-review', questionId: 'made-up', outputId: 'table' }, key());
  assert.deepEqual([refused.status, refused.json.error.code], [422, 'question_unknown']);
});
