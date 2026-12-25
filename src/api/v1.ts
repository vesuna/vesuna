import { buildExport, exportToCsv, publicReason } from '../core/export.ts';
import { CURRENCY, parseMicros } from '../core/money.ts';
import type { Operation } from '../core/types.ts';
import { ANY, createJob, decideAmendment, getJob, getOperation, getStatement, requestAmendment, resolveUnknown, tableBalance } from '../ledger/ledger.ts';
import { CALLER_REPORTED, findPolicy } from '../policies.ts';
import { reconcile, runOperation } from '../runner.ts';
import type { AppState } from './app.ts';
import { authenticate, type Caller, sha256 } from './auth.ts';
import { type Context, format, HttpError, idempotencyKey, type Reply, type Route, readJson, route, shape } from './http.ts';
import { walletCaller } from './wallet-session.ts';

export const PRIVATE = { 'cache-control': 'private, no-store' };

export async function caller(app: AppState, ctx: Context): Promise<Caller> {
  // A browser signed in with a wallet sends no token: its session acts as owner of the workspace it names.
  const who = (await walletCaller(app, ctx)) ?? (await authenticate(app.db, ctx.req));
  app.limiter.take(`v1:${who.tokenId}`, app.limits.v1RequestsPerMinute, 60_000, ctx.now);
  ctx.note({ workspaceId: who.workspaceId });
  return who;
}

function provider(app: AppState, name: string) {
  const registered = app.registry.get(name);
  if (!registered) throw new HttpError(422, 'provider_unknown', 'Unknown provider. Providers are chosen by registered name, never by URL.');
  return registered;
}

export async function operationView(app: AppState, who: Caller, jobId: string, operation: Operation, extra: Record<string, unknown> = {}) {
  const balance = await tableBalance(app.db, who, jobId);
  const registered = app.registry.get(operation.provider);
  return {
    operationId: operation.id,
    decision: operation.state === 'denied' ? 'blocked' : 'allowed',
    state: operation.state,
    reason: publicReason(operation.reason),
    maximumMicros: operation.quoteMaxMicros,
    confirmedMicros: operation.confirmedMicros,
    heldMicros: ['reserved', 'dispatching', 'unknown'].includes(operation.state) ? operation.reservedMicros : 0n,
    releasedMicros: operation.releasedMicros,
    balance: { confirmedMicros: balance.confirmed, heldMicros: balance.held, availableMicros: balance.available },
    destination: { provider: operation.provider, kind: registered?.kind ?? null, description: registered?.destination ?? null },
    policyVersion: operation.policyVersion,
    ...extra,
  };
}

export const PROVIDER_NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

async function postJob(app: AppState, ctx: Context): Promise<Reply> {
  const who = await caller(app, ctx);
  const body = shape(await readJson(ctx.req), {
    policyId: 'string',
    clientRef: 'string',
    limitMicros: 'string',
    clientFeeMicros: 'string?',
    deadline: 'string?',
    providers: 'string?',
  });
  const policy = findPolicy(body.policyId);
  if (!policy) throw new HttpError(422, 'policy_unknown', 'Unknown policy.');
  const limitMicros = parseMicros(body.limitMicros);
  if (limitMicros > policy.maxLimitMicros) throw new HttpError(422, 'limit_above_policy_maximum', 'The limit is above what this policy allows.');
  // Naming providers narrows a caller-reported job to them. Every other policy fixes its own list.
  let approvedProviders = policy.approvedProviders;
  if (body.providers !== undefined) {
    if (policy.id !== CALLER_REPORTED) throw new HttpError(400, 'field_invalid', 'providers can only be set on a caller-reported job.');
    approvedProviders = [...new Set(body.providers.split(',').map((name) => name.trim()))];
    if (approvedProviders.length > 20 || !approvedProviders.every((name) => PROVIDER_NAME.test(name))) {
      throw new HttpError(400, 'field_invalid', 'providers is a comma-separated list of up to 20 names: lowercase letters, digits, dots, hyphens.');
    }
  }
  if (!policy.approvedProviders.every((name) => name === ANY || app.registry.has(name))) {
    throw new HttpError(422, 'policy_unavailable', 'This policy needs a provider that is not enabled on this server.');
  }
  const invalidDeadline = new HttpError(400, 'field_invalid', 'deadline must be an ISO 8601 date and time with a zone, such as 2027-01-31T17:00:00Z.');
  if (body.deadline !== undefined && !ISO_INSTANT.test(body.deadline)) throw invalidDeadline;
  const deadline = body.deadline === undefined ? null : new Date(body.deadline);
  if (deadline && Number.isNaN(deadline.getTime())) throw invalidDeadline;

  const job = await createJob(
    app.db,
    who,
    {
      clientRef: body.clientRef,
      currency: CURRENCY,
      limitMicros,
      approvedProviders,
      allowedTools: policy.allowedTools,
      dataClass: policy.dataClass,
      deadline,
      clientFeeMicros: body.clientFeeMicros === undefined ? null : parseMicros(body.clientFeeMicros),
      policyId: policy.id,
      mode: policy.mode,
    },
    ctx.now,
  );
  ctx.note({ jobId: job.id });
  return {
    status: 201,
    json: {
      jobId: job.id,
      mode: job.mode,
      policyId: job.policyId,
      policyVersion: job.policyVersion,
      status: job.status,
      currency: job.currency,
      budget: { limitMicros: job.limitMicros, confirmedMicros: 0n, heldMicros: 0n, availableMicros: job.limitMicros },
    },
    headers: PRIVATE,
  };
}

async function postOperation(app: AppState, ctx: Context): Promise<Reply> {
  const who = await caller(app, ctx);
  const key = idempotencyKey(ctx.req);
  const body = shape(await readJson(ctx.req), { provider: 'string', tool: 'string', label: 'string' });
  // On a caller-reported job nothing is dispatched from here, so a test double must not settle a charge on it.
  if ((await getJob(app.db, who, ctx.params.jobId!)).policyId === CALLER_REPORTED) {
    throw new HttpError(
      409,
      'caller_reported_job',
      'This job is caller-reported. Reserve with POST /v1/jobs/{jobId}/reservations and report the charge afterwards.',
    );
  }
  const registered = provider(app, body.provider);
  const quote = await registered.adapter.quote(body.tool, ctx.now);
  if (!quote) throw new HttpError(422, 'tool_unknown', 'This provider does not offer that tool.');

  const result = await runOperation(
    app.db,
    who,
    ctx.params.jobId!,
    {
      clientKey: key,
      label: body.label,
      provider: body.provider,
      tool: body.tool,
      currency: CURRENCY,
      maxMicros: quote.maxMicros,
      quoteExpiresAt: quote.expiresAt,
      // The quote is fetched again on a retry, so the retry is matched on what the caller sent.
      fingerprint: sha256(JSON.stringify([body.provider, body.tool, body.label])),
    },
    registered.adapter,
    () => ctx.now,
  );

  const view = await operationView(app, who, ctx.params.jobId!, result.operation, { outcome: result.outcome });
  ctx.note({ jobId: ctx.params.jobId, operationId: view.operationId, decision: view.decision, state: view.state });
  return { status: 200, json: view, headers: PRIVATE };
}

/** Asks the provider what happened to a request whose reply was lost. Safe to call any number of times. */
async function postReconcile(app: AppState, ctx: Context): Promise<Reply> {
  const who = await caller(app, ctx);
  const operation = await getOperation(app.db, who, ctx.params.jobId!, ctx.params.operationId!);
  const registered = app.registry.get(operation.provider);
  const current = registered && operation.state === 'unknown' ? await reconcile(app.db, who, operation, registered.adapter, () => ctx.now) : operation;
  const view = await operationView(app, who, ctx.params.jobId!, current);
  ctx.note({ jobId: ctx.params.jobId, operationId: view.operationId, state: view.state });
  return { status: 200, json: view, headers: PRIVATE };
}

/** Owner-only. Closes a hold the provider cannot report on. The owner states what the provider's own record shows. */
async function postResolution(app: AppState, ctx: Context): Promise<Reply> {
  const who = await caller(app, ctx);
  const body = shape(await readJson(ctx.req), { outcome: 'string', chargedMicros: 'string?', providerRequestId: 'string?' });
  if (body.outcome !== 'charged' && body.outcome !== 'no_charge') throw new HttpError(400, 'field_invalid', 'outcome must be charged or no_charge.');
  if ((body.outcome === 'charged') !== (body.chargedMicros !== undefined)) {
    throw new HttpError(400, 'field_invalid', 'chargedMicros is required for charged and not allowed for no_charge.');
  }
  if (body.providerRequestId !== undefined && !/^[A-Za-z0-9._:-]{1,128}$/.test(body.providerRequestId)) {
    throw new HttpError(400, 'field_invalid', 'providerRequestId must be a plain identifier.');
  }
  const operation = await resolveUnknown(
    app.db,
    who,
    ctx.params.jobId!,
    ctx.params.operationId!,
    { chargedMicros: body.chargedMicros === undefined ? null : parseMicros(body.chargedMicros), providerRequestId: body.providerRequestId },
    ctx.now,
  );
  const view = await operationView(app, who, ctx.params.jobId!, operation);
  ctx.note({ jobId: ctx.params.jobId, operationId: view.operationId, state: view.state, resolvedBy: 'owner' });
  return { status: 200, json: view, headers: PRIVATE };
}

async function postAmendment(app: AppState, ctx: Context): Promise<Reply> {
  const who = await caller(app, ctx);
  const body = shape(await readJson(ctx.req), { limitMicros: 'string', expiresInSeconds: 'integer?' });
  const seconds = body.expiresInSeconds ?? 3600;
  if (seconds < 60 || seconds > 86_400) throw new HttpError(400, 'field_invalid', 'expiresInSeconds must be between 60 and 86400.');
  const limitMicros = parseMicros(body.limitMicros);
  const job = await getJob(app.db, who, ctx.params.jobId!);
  const policy = findPolicy(job.policyId);
  // A job with no known policy has no ceiling to check against, so it cannot be raised over HTTP at all.
  if (!policy || limitMicros > policy.maxLimitMicros)
    throw new HttpError(422, 'limit_above_policy_maximum', "The requested limit is above what this job's policy allows.");
  const amendment = await requestAmendment(
    app.db,
    who,
    ctx.params.jobId!,
    {
      limitMicros,
      expiresAt: new Date(ctx.now.getTime() + seconds * 1000),
    },
    ctx.now,
  );
  ctx.note({ jobId: ctx.params.jobId });
  return {
    status: 201,
    json: {
      amendmentId: amendment.id,
      state: amendment.state,
      requestedLimitMicros: amendment.requestedLimitMicros,
      policyVersion: amendment.policyVersion,
      expiresAt: amendment.expiresAt.toISOString(),
    },
    headers: PRIVATE,
  };
}

async function postApproval(app: AppState, ctx: Context): Promise<Reply> {
  const who = await caller(app, ctx);
  const body = shape(await readJson(ctx.req), { amendmentId: 'string', decision: 'string', expectedPolicyVersion: 'integer' });
  if (body.decision !== 'approve' && body.decision !== 'reject') throw new HttpError(400, 'field_invalid', 'decision must be approve or reject.');
  const result = await decideAmendment(
    app.db,
    who,
    body.amendmentId,
    {
      approve: body.decision === 'approve',
      expectedPolicyVersion: body.expectedPolicyVersion,
      jobId: ctx.params.jobId!,
    },
    ctx.now,
  );
  ctx.note({ jobId: ctx.params.jobId, applied: result.applied });
  return {
    status: 200,
    json: {
      amendmentId: result.amendment.id,
      state: result.amendment.state,
      applied: result.applied,
      policyVersion: result.job.policyVersion,
      limitMicros: result.job.limitMicros,
    },
    headers: PRIVATE,
  };
}

async function getJobStatement(app: AppState, ctx: Context): Promise<Reply> {
  const who = await caller(app, ctx);
  const kind = format(ctx.url);
  const job = await getJob(app.db, who, ctx.params.jobId!);
  const statement = await getStatement(app.db, who, job.id);
  const data = buildExport(statement, {
    generatedAt: ctx.now,
    build: app.build,
    schemaVersion: app.schemaVersion,
    callerReported: job.policyId === CALLER_REPORTED,
  });
  ctx.note({ jobId: data.jobId, format: kind });
  if (kind === 'csv') {
    return {
      status: 200,
      text: exportToCsv(data),
      contentType: 'text/csv; charset=utf-8',
      headers: { ...PRIVATE, 'content-disposition': `attachment; filename="statement-${data.jobId}.csv"` },
    };
  }
  return { status: 200, json: data, headers: PRIVATE };
}

export function v1Routes(app: AppState): Route[] {
  return [
    route('POST', '/v1/jobs', (ctx) => postJob(app, ctx)),
    route('POST', '/v1/jobs/:jobId/operations', (ctx) => postOperation(app, ctx)),
    route('POST', '/v1/jobs/:jobId/operations/:operationId/reconcile', (ctx) => postReconcile(app, ctx)),
    route('POST', '/v1/jobs/:jobId/operations/:operationId/resolution', (ctx) => postResolution(app, ctx)),
    route('POST', '/v1/jobs/:jobId/amendments', (ctx) => postAmendment(app, ctx)),
    route('POST', '/v1/jobs/:jobId/approvals', (ctx) => postApproval(app, ctx)),
    route('GET', '/v1/jobs/:jobId/statement', (ctx) => getJobStatement(app, ctx)),
  ];
}
