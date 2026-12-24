import { publicReason, SIMULATED_NOTICE } from '../core/export.ts';
import { CURRENCY, parseMicros } from '../core/money.ts';
import type { Actor } from '../core/types.ts';
import { FOLLOW_UP_TOOLS, OWNER_REVIEW, type RouteFixture, reviewDoubles, routeMax } from '../fixtures/owner-review.ts';
import { cancelJob, createJob, createWorkspace, decideAmendment, getJob, getStatement, LOCAL_ONLY, requestAmendment } from '../ledger/ledger.ts';
import { runOperation } from '../runner.ts';
import type { AppState } from './app.ts';
import { sha256 } from './auth.ts';
import { claimRun, PRIVATE, requireCsrf, requireSession, type Session } from './example.ts';
import { type Context, HttpError, idempotencyKey, type Reply, type Route, readJson, route, shape } from './http.ts';

// The server picks the actor from the route. No request field can choose a role, and no token is issued for either one.
const OPERATOR = 'example-operator';
const OWNER = 'example-owner';
const REQUEST_TTL_MS = 10 * 60_000;
const MAX_OPERATIONS = 12;
const MAX_LIMIT_REQUESTS = 8;
const DESTINATION = 'In-process test double. Nothing leaves the server.';

interface Run {
  jobId: string;
  workspaceId: string;
  dispatches: Record<string, number>;
  meta: { questionId: string; outputId: string; priceRaised: boolean };
  createdAt: Date;
}

const operatorOf = (run: Pick<Run, 'workspaceId'>): Actor => ({ workspaceId: run.workspaceId, actorId: OPERATOR });

/** A job owned by another session, or a replay job, gets the same answer as a job that does not exist. */
async function findRun(app: AppState, session: Session, jobId: string): Promise<Run> {
  const found = await app.db.query(
    "SELECT job_id, workspace_id, dispatches, meta, created_at FROM sandbox_runs WHERE job_id = $1 AND session_hash = $2 AND kind = 'owner_review'",
    [jobId, session.hash],
  );
  const row = found.rows[0];
  if (!row) throw new HttpError(404, 'job_not_found', 'No such owner-review job in this session.');
  return { jobId: row.job_id, workspaceId: row.workspace_id, dispatches: row.dispatches ?? {}, meta: row.meta, createdAt: row.created_at };
}

async function view(app: AppState, run: Run, now: Date) {
  const operator = operatorOf(run);
  const s = await getStatement(app.db, operator, run.jobId);
  const job = await getJob(app.db, operator, run.jobId);

  const complete = s.lines.some((line) => FOLLOW_UP_TOOLS.has(line.tool) && line.state === 'settled');
  const requests = s.limitRequests.map((request) => ({
    ...request,
    increaseMicros: request.requestedMicros - request.fromMicros,
    // The journal cannot see time pass. A request nobody decided before its expiry can no longer be approved.
    state: request.state === 'pending' && now >= new Date(request.expiresAt) ? ('lapsed' as const) : request.state,
  }));
  const pending = requests.find((request) => request.state === 'pending' && request.policyVersion === s.policyVersion) ?? null;
  const stage = job.status === 'canceled' ? 'stopped' : complete ? 'complete' : pending ? 'owner_review' : 'operator_choice';

  const permitted = (r: RouteFixture) => job.dataClass !== LOCAL_ONLY && job.approvedProviders.includes(r.provider) && job.allowedTools.includes(r.tool);
  const routes = OWNER_REVIEW.routes.map((r) => {
    const max = routeMax(r, run.meta.priceRaised);
    const status = !permitted(r)
      ? 'policy_excluded'
      : !r.outputs.includes(run.meta.outputId)
        ? 'output_not_supported'
        : max > s.availableMicros
          ? 'needs_limit'
          : 'eligible';
    return {
      id: r.id,
      name: r.name,
      model: r.model,
      provider: r.provider,
      destination: DESTINATION,
      quotedMaxMicros: max,
      priceChanged: max !== r.maxMicros,
      constraint: r.constraint,
      status,
      shortfallMicros: status === 'needs_limit' ? max - s.availableMicros : null,
      recommended: false,
    };
  });
  const open = stage === 'operator_choice' || stage === 'owner_review';
  const eligible = routes.filter((r) => r.status === 'eligible');
  const recommended = eligible.reduce<(typeof routes)[number] | null>((best, r) => (best && best.quotedMaxMicros <= r.quotedMaxMicros ? best : r), null);
  if (recommended && open) recommended.recommended = true;
  const preferred = routes.find((r) => r.status === 'eligible' || r.status === 'needs_limit') ?? null;
  const proposal =
    stage === 'operator_choice' && preferred?.status === 'needs_limit'
      ? { routeId: preferred.id, increaseMicros: preferred.shortfallMicros!, limitMicros: s.limitMicros + preferred.shortfallMicros! }
      : null;

  const followUps = s.lines.filter((line) => FOLLOW_UP_TOOLS.has(line.tool));
  const last = followUps.at(-1);
  const operations = s.lines.map((line) => ({
    operationId: line.operationId,
    label: line.label,
    provider: line.provider,
    destination: DESTINATION,
    quotedMaxMicros: line.quotedMaxMicros,
    state: line.state,
    confirmedMicros: line.confirmedMicros,
    releasedMicros: line.releasedMicros,
    // Calls seen at the test adapter. A request the ledger refused has no entry and no dispatch permit.
    dispatches: run.dispatches[line.operationId] ?? line.dispatchAttempts,
    reason: publicReason(line.reason),
  }));
  const question = OWNER_REVIEW.questions.find((q) => q.id === run.meta.questionId)!;
  const output = OWNER_REVIEW.outputs.find((o) => o.id === run.meta.outputId)!;

  return {
    mode: 'simulated',
    notice: SIMULATED_NOTICE,
    kind: 'owner_review',
    jobId: run.jobId,
    createdAt: run.createdAt.toISOString(),
    build: app.build,
    schemaVersion: app.schemaVersion,
    scenario: { id: OWNER_REVIEW.id, name: OWNER_REVIEW.name },
    task: { dataset: OWNER_REVIEW.dataset, question, output, fixture: true },
    currency: s.currency,
    status: s.status,
    stage,
    policyVersion: s.policyVersion,
    initialLimitMicros: s.limitHistory[0]?.fromMicros ?? s.limitMicros,
    limitMicros: s.limitMicros,
    limitHistory: s.limitHistory,
    totals: {
      confirmedMicros: s.confirmedMicros,
      heldMicros: s.heldMicros,
      releasedMicros: s.releasedMicros,
      availableMicros: s.availableMicros,
      rejectedCount: s.rejectedCount,
    },
    operations,
    totalDispatches: operations.reduce((sum, op) => sum + op.dispatches, 0),
    lastBlocked:
      open && last?.state === 'denied'
        ? {
            operationId: last.operationId,
            label: last.label,
            reason: publicReason(last.reason),
            neededMicros: last.quotedMaxMicros,
            availableMicros: s.availableMicros,
            shortfallMicros: last.quotedMaxMicros > s.availableMicros ? last.quotedMaxMicros - s.availableMicros : 0n,
          }
        : null,
    priceRaised: run.meta.priceRaised,
    routes,
    noEligibleRoute: open && eligible.length === 0,
    recommendation: !open
      ? null
      : recommended
        ? `${recommended.name} has the lowest quoted maximum among the routes that fit the balance and support this output. No quality comparison between routes has been run.`
        : 'No route fits both the balance and the chosen output. The operator can ask the owner for a higher limit or stop the job.',
    proposal,
    pendingRequest: pending,
    requests,
    // The simulated price change exists only for a route that has a raised quote and has not been raised yet.
    priceChange:
      stage === 'operator_choice' && !run.meta.priceRaised
        ? OWNER_REVIEW.routes.filter((r) => r.raisedMaxMicros !== null).map((r) => ({ routeId: r.id, raisedMaxMicros: r.raisedMaxMicros }))
        : [],
    result: complete ? { kind: 'fixture', text: 'No model ran. The stand-in adapter records a charge and returns no answer text.' } : null,
    statementUrl: `/api/example/jobs/${run.jobId}/statement`,
  };
}

async function reply(
  app: AppState,
  ctx: Context,
  run: Run,
  status = 200,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Promise<Reply> {
  const fresh = await findRunByJob(app, run.jobId);
  const body = await view(app, fresh, ctx.now);
  ctx.note({ jobId: run.jobId, stage: body.stage, dispatches: body.totalDispatches });
  return { status, json: { ...body, ...extra }, headers: { ...PRIVATE, ...headers } };
}

async function findRunByJob(app: AppState, jobId: string): Promise<Run> {
  const row = (await app.db.query('SELECT job_id, workspace_id, dispatches, meta, created_at FROM sandbox_runs WHERE job_id = $1', [jobId])).rows[0];
  return { jobId: row.job_id, workspaceId: row.workspace_id, dispatches: row.dispatches ?? {}, meta: row.meta, createdAt: row.created_at };
}

/** Gets a fresh quote and puts one follow-up request to the ledger. The ledger alone decides whether it is sent. */
async function attempt(
  app: AppState,
  run: Pick<Run, 'jobId' | 'workspaceId'>,
  r: RouteFixture,
  clientKey: string,
  fingerprint: string,
  priceRaised: boolean,
  now: Date,
) {
  const adapter = reviewDoubles(priceRaised).get(r.provider)!;
  const quote = await adapter.quote(r.tool, now);
  if (!quote) throw new HttpError(422, 'tool_unknown', 'This provider does not offer that tool.');
  const result = await runOperation(
    app.db,
    operatorOf(run),
    run.jobId,
    {
      clientKey,
      label: `Additional request · ${r.name}`,
      provider: r.provider,
      tool: r.tool,
      currency: CURRENCY,
      maxMicros: quote.maxMicros,
      quoteExpiresAt: quote.expiresAt,
      fingerprint,
    },
    adapter,
    () => now,
  );
  return { result, dispatches: adapter.callsFor(result.operation.id) };
}

/** Existing entries win, so a replayed request that sent nothing cannot overwrite the count from the first time. */
const recordDispatches = (app: AppState, jobId: string, counts: Record<string, number>) =>
  app.db.query("UPDATE sandbox_runs SET dispatches = json_patch($2, COALESCE(dispatches, '{}')) WHERE job_id = $1", [jobId, JSON.stringify(counts)]);

async function enter(app: AppState, ctx: Context): Promise<Session> {
  app.limiter.take(`example:${ctx.ip}`, app.limits.exampleRequestsPerMinute, 60_000, ctx.now);
  const session = await requireSession(app, ctx);
  if (ctx.req.method !== 'GET') requireCsrf(app, ctx, session);
  return session;
}

async function createReview(app: AppState, ctx: Context): Promise<Reply> {
  const session = await enter(app, ctx);
  const key = idempotencyKey(ctx.req);
  const body = shape(await readJson(ctx.req), { scenarioId: 'string', questionId: 'string', outputId: 'string' });
  if (body.scenarioId !== OWNER_REVIEW.id) throw new HttpError(422, 'scenario_unknown', 'Unknown scenario.');
  if (!OWNER_REVIEW.questions.some((q) => q.id === body.questionId)) throw new HttpError(422, 'question_unknown', 'Choose one of the listed questions.');
  if (!OWNER_REVIEW.outputs.some((o) => o.id === body.outputId)) throw new HttpError(422, 'output_unknown', 'Choose one of the listed outputs.');
  const fingerprint = sha256(JSON.stringify([OWNER_REVIEW.id, body.questionId, body.outputId]));

  const earlier = async (): Promise<Reply | null> => {
    const found = await app.db.query('SELECT fingerprint, job_id, response FROM sandbox_runs WHERE session_hash = $1 AND idempotency_key = $2', [
      session.hash,
      key,
    ]);
    const row = found.rows[0];
    if (!row) return null;
    if (row.fingerprint !== fingerprint) throw new HttpError(409, 'idempotency_key_reused', 'This key was already used with a different request.');
    if (!row.response) throw new HttpError(409, 'run_in_progress', 'This job is still being set up. Retry with the same key.', { 'retry-after': '1' });
    return reply(app, ctx, await findRun(app, session, row.job_id), 200, {}, { 'idempotent-replayed': 'true' });
  };
  const stored = await earlier();
  if (stored) return stored;
  if (!(await claimRun(app, session, key, fingerprint, ctx.now, 'owner_review'))) return (await earlier())!;

  try {
    const workspaceId = `example-${crypto.randomUUID()}`;
    await createWorkspace(
      app.db,
      {
        id: workspaceId,
        name: 'Example owner review',
        members: [
          { actorId: OWNER, role: 'owner' },
          { actorId: OPERATOR, role: 'operator' },
        ],
      },
      ctx.now,
    );
    const operator = { workspaceId, actorId: OPERATOR };
    const job = await createJob(
      app.db,
      operator,
      {
        clientRef: 'example-client',
        currency: CURRENCY,
        limitMicros: OWNER_REVIEW.startLimitMicros,
        approvedProviders: OWNER_REVIEW.approvedProviders,
        allowedTools: OWNER_REVIEW.allowedTools,
        dataClass: OWNER_REVIEW.dataClass,
      },
      ctx.now,
    );
    const run = { jobId: job.id, workspaceId };
    const counts: Record<string, number> = {};
    const doubles = reviewDoubles(false);
    const quoteExpiresAt = new Date(ctx.now.getTime() + 15 * 60_000);
    for (const step of OWNER_REVIEW.firstSteps) {
      const adapter = doubles.get(step.provider)!;
      const request = {
        clientKey: `initial:${step.key}`,
        label: step.label,
        provider: step.provider,
        tool: step.tool,
        currency: CURRENCY,
        maxMicros: step.maxMicros,
        quoteExpiresAt,
      };
      const done = await runOperation(app.db, operator, job.id, request, adapter, () => ctx.now);
      counts[done.operation.id] = adapter.callsFor(done.operation.id);
    }
    // The agent asks for its third call on the preferred route. At the starting limit the ledger refuses it.
    const first = await attempt(app, run, OWNER_REVIEW.routes[0]!, 'initial:follow-up', 'initial', false, ctx.now);
    counts[first.result.operation.id] = first.dispatches;

    await app.db.query(
      "UPDATE sandbox_runs SET job_id = $3, workspace_id = $4, response = '{}', dispatches = $5, meta = $6 WHERE session_hash = $1 AND idempotency_key = $2",
      [
        session.hash,
        key,
        job.id,
        workspaceId,
        JSON.stringify(counts),
        JSON.stringify({ questionId: body.questionId, outputId: body.outputId, priceRaised: false }),
      ],
    );
    return reply(app, ctx, await findRun(app, session, job.id), 201);
  } catch (error) {
    await app.db.query('DELETE FROM sandbox_runs WHERE session_hash = $1 AND idempotency_key = $2 AND response IS NULL', [session.hash, key]);
    throw error;
  }
}

async function getReview(app: AppState, ctx: Context): Promise<Reply> {
  const session = await enter(app, ctx);
  return reply(app, ctx, await findRun(app, session, ctx.params.jobId!));
}

/** Operator action. Asking changes nothing about the budget and sends nothing. */
async function postLimitRequest(app: AppState, ctx: Context): Promise<Reply> {
  const session = await enter(app, ctx);
  const run = await findRun(app, session, ctx.params.jobId!);
  const body = shape(await readJson(ctx.req), { limitMicros: 'string' });
  const limitMicros = parseMicros(body.limitMicros);
  const current = await view(app, run, ctx.now);
  if (current.stage === 'owner_review' && current.pendingRequest?.requestedMicros === limitMicros) return reply(app, ctx, run);
  if (current.stage !== 'operator_choice') throw new HttpError(409, 'not_awaiting_operator', 'This job is not waiting for the operator.');
  // The amount is worked out by the server. The caller repeats what it was shown, so a stale page cannot ask for a different sum.
  if (!current.proposal || current.proposal.limitMicros !== limitMicros) {
    throw new HttpError(409, 'proposal_changed', 'The amount needed has changed. Load the job again.');
  }
  if (limitMicros > app.limits.exampleMaxLimitMicros) throw new HttpError(422, 'limit_above_example_maximum', 'This example does not allow a limit this high.');
  if (current.requests.length >= MAX_LIMIT_REQUESTS) throw new HttpError(429, 'example_quota_reached', 'This job has used all of its limit requests.');
  await requestAmendment(
    app.db,
    operatorOf(run),
    run.jobId,
    { limitMicros, expiresAt: new Date(ctx.now.getTime() + REQUEST_TTL_MS), reusePending: true },
    ctx.now,
  );
  return reply(app, ctx, run, 201);
}

/**
 * Simulated owner review. The owner is a member of the disposable workspace behind this one job, and the ledger
 * checks that role itself. Approval moves the limit and sends nothing.
 */
async function postDecision(app: AppState, ctx: Context): Promise<Reply> {
  const session = await enter(app, ctx);
  const run = await findRun(app, session, ctx.params.jobId!);
  const body = shape(await readJson(ctx.req), { requestId: 'string', decision: 'string', expectedPolicyVersion: 'integer' });
  if (body.decision !== 'approve' && body.decision !== 'reject') throw new HttpError(400, 'field_invalid', 'decision must be approve or reject.');
  if ((await view(app, run, ctx.now)).stage === 'stopped') throw new HttpError(409, 'review_stopped', 'This job was stopped.');
  const decided = await decideAmendment(
    app.db,
    { workspaceId: run.workspaceId, actorId: OWNER },
    body.requestId,
    { approve: body.decision === 'approve', expectedPolicyVersion: body.expectedPolicyVersion, jobId: run.jobId },
    ctx.now,
  );
  return reply(app, ctx, run, 200, { applied: decided.applied, decidedRequest: { requestId: decided.amendment.id, state: decided.amendment.state } });
}

/** Operator action after a decision. A new key means a new operation with a fresh quote; an old key returns what it got. */
async function postContinuation(app: AppState, ctx: Context): Promise<Reply> {
  const session = await enter(app, ctx);
  const run = await findRun(app, session, ctx.params.jobId!);
  const key = idempotencyKey(ctx.req);
  const body = shape(await readJson(ctx.req), { routeId: 'string', price: 'string?' });
  const r = OWNER_REVIEW.routes.find((candidate) => candidate.id === body.routeId);
  if (!r) throw new HttpError(422, 'route_unknown', 'Unknown route.');
  const price = body.price ?? 'listed';
  if (price !== 'listed' && price !== 'raised') throw new HttpError(400, 'field_invalid', 'price must be listed or raised.');
  if (price === 'raised' && r.raisedMaxMicros === null) throw new HttpError(422, 'price_change_unavailable', 'This route has no simulated price change.');
  const clientKey = `continue:${key}`;
  const fingerprint = sha256(JSON.stringify([r.id, price]));

  const seen = await app.db.query('SELECT fingerprint FROM operations WHERE job_id = $1 AND client_key = $2', [run.jobId, clientKey]);
  if (seen.rows[0]) {
    if (seen.rows[0].fingerprint !== fingerprint) throw new HttpError(409, 'idempotency_key_reused', 'This key was already used with a different request.');
    return reply(app, ctx, run, 200, {}, { 'idempotent-replayed': 'true' });
  }

  const current = await view(app, run, ctx.now);
  if (current.stage === 'complete') throw new HttpError(409, 'review_complete', 'The follow-up was already sent for this job.');
  if (current.stage === 'stopped') throw new HttpError(409, 'review_stopped', 'This job was stopped.');
  if (current.stage === 'owner_review') throw new HttpError(409, 'owner_review_pending', 'A limit request is waiting for the owner.');
  const offered = current.routes.find((candidate) => candidate.id === r.id)!;
  // Raising the limit never changes these two answers. Only the job policy and the chosen output do.
  if (offered.status === 'policy_excluded') throw new HttpError(422, 'route_not_permitted', "This route is outside the job's data policy.");
  if (offered.status === 'output_not_supported') throw new HttpError(422, 'route_output_unsupported', 'This route cannot produce the chosen output.');
  if (current.operations.length >= MAX_OPERATIONS) throw new HttpError(429, 'example_quota_reached', 'This job has used all of its requests.');

  const priceRaised = run.meta.priceRaised || price === 'raised';
  if (priceRaised && !run.meta.priceRaised) {
    await app.db.query(`UPDATE sandbox_runs SET meta = json_patch(meta, '{"priceRaised": true}') WHERE job_id = $1`, [run.jobId]);
  }
  const sent = await attempt(app, run, r, clientKey, fingerprint, priceRaised, ctx.now);
  await recordDispatches(app, run.jobId, { [sent.result.operation.id]: sent.dispatches });
  return reply(app, ctx, run, 200, { outcome: sent.result.outcome, operationId: sent.result.operation.id });
}

async function postStop(app: AppState, ctx: Context): Promise<Reply> {
  const session = await enter(app, ctx);
  const run = await findRun(app, session, ctx.params.jobId!);
  shape(await readJson(ctx.req), {});
  if ((await view(app, run, ctx.now)).stage === 'complete') throw new HttpError(409, 'review_complete', 'The follow-up was already sent for this job.');
  await cancelJob(app.db, operatorOf(run), run.jobId, 'stopped_by_operator', ctx.now);
  return reply(app, ctx, run);
}

/** What the visitor can choose before a job exists. The page builds its form from this and hard-codes none of it. */
async function options(app: AppState): Promise<Reply> {
  return {
    status: 200,
    json: {
      mode: 'simulated',
      notice: SIMULATED_NOTICE,
      build: app.build,
      id: OWNER_REVIEW.id,
      name: OWNER_REVIEW.name,
      currency: CURRENCY,
      startLimitMicros: OWNER_REVIEW.startLimitMicros,
      dataset: OWNER_REVIEW.dataset,
      questions: OWNER_REVIEW.questions,
      outputs: OWNER_REVIEW.outputs,
    },
  };
}

export function reviewRoutes(app: AppState): Route[] {
  return [
    route('GET', '/api/example/review-options', () => options(app)),
    route('POST', '/api/example/reviews', (ctx) => createReview(app, ctx)),
    route('GET', '/api/example/reviews/:jobId', (ctx) => getReview(app, ctx)),
    route('POST', '/api/example/reviews/:jobId/limit-requests', (ctx) => postLimitRequest(app, ctx)),
    route('POST', '/api/example/reviews/:jobId/decisions', (ctx) => postDecision(app, ctx)),
    route('POST', '/api/example/reviews/:jobId/continuations', (ctx) => postContinuation(app, ctx)),
    route('POST', '/api/example/reviews/:jobId/stop', (ctx) => postStop(app, ctx)),
  ];
}
