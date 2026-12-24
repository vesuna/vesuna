import { randomBytes } from 'node:crypto';
import { publicReason } from '../core/export.ts';
import { CURRENCY, parseMicros } from '../core/money.ts';
import type { Operation } from '../core/types.ts';
import {
  beginDispatch,
  cancelJob,
  confirmNoCharge,
  createWorkspace,
  fromStoredMode,
  getJob,
  getOperation,
  requestOperation,
  settle,
} from '../ledger/ledger.ts';
import { CALLER_REPORTED, currentPolicyId } from '../policies.ts';
import type { AppState } from './app.ts';
import { type Caller, issueToken, sha256 } from './auth.ts';
import { type Context, HttpError, idempotencyKey, type Reply, type Route, readJson, route, shape } from './http.ts';
import { caller, operationView, PRIVATE, PROVIDER_NAME } from './v1.ts';

const OWNER = 'owner';
const OPERATOR = 'operator';
const TOKEN_NOTICE = 'Each token is shown once. Only its hash is stored, so a lost token cannot be shown again. The owner token can issue a replacement.';
const CALLER_DESTINATION = { kind: 'caller-reported', description: 'Called by your own code with your own key. Vesuna does not contact this provider.' };

/**
 * Opens a workspace for anyone who asks, when the deployment allows it. No email and no password: the two tokens
 * are the account. The caps keep one address, or everyone together, from filling the database.
 */
async function postWorkspace(app: AppState, ctx: Context): Promise<Reply> {
  if (!app.selfServe) throw new HttpError(404, 'not_found', 'No such route.');
  app.limiter.take(`signup:${ctx.ip}`, app.limits.workspacesPerHourPerAddress, 3_600_000, ctx.now);
  const body = shape(await readJson(ctx.req), { name: 'string' });
  const name = body.name.trim();
  if (name.length < 2 || name.length > 80) throw new HttpError(400, 'field_invalid', 'name must be 2 to 80 characters.');

  const dayAgo = new Date(ctx.now.getTime() - 86_400_000);
  const recent = await app.db.query('SELECT COUNT(*) AS n FROM workspaces WHERE created_at > $1', [dayAgo]);
  if (recent.rows[0].n >= app.limits.workspacesPerDay) {
    throw new HttpError(429, 'signups_paused', 'New workspaces are paused for today. Try again tomorrow.', { 'retry-after': '3600' });
  }

  const workspaceId = `ws-${randomBytes(8).toString('hex')}`;
  await createWorkspace(
    app.db,
    {
      id: workspaceId,
      name,
      members: [
        { actorId: OWNER, role: 'owner' },
        { actorId: OPERATOR, role: 'operator' },
      ],
    },
    ctx.now,
  );
  const ownerToken = await issueToken(app.db, { workspaceId, actorId: OWNER }, ctx.now);
  const operatorToken = await issueToken(app.db, { workspaceId, actorId: OPERATOR }, ctx.now);
  ctx.note({ workspaceId });
  return {
    status: 201,
    json: { workspaceId, name, createdAt: ctx.now.toISOString(), tokens: { owner: ownerToken, operator: operatorToken }, notice: TOKEN_NOTICE },
    headers: PRIVATE,
  };
}

async function getWorkspace(app: AppState, ctx: Context): Promise<Reply> {
  const who = await caller(app, ctx);
  const found = await app.db.query(
    `SELECT w.name, w.created_at, (SELECT COUNT(*) FROM jobs j WHERE j.workspace_id = w.id) AS jobs
       FROM workspaces w WHERE w.id = $1`,
    [who.workspaceId],
  );
  const row = found.rows[0];
  return {
    status: 200,
    json: { workspaceId: who.workspaceId, name: row.name, role: who.role, createdAt: row.created_at.toISOString(), jobs: row.jobs },
    headers: PRIVATE,
  };
}

/** Owner-only. Replaces every token of one role with a new one, which is both how a lost token is replaced and how a leaked one is cut off. */
async function postToken(app: AppState, ctx: Context): Promise<Reply> {
  const who = await caller(app, ctx);
  if (who.role !== 'owner') throw new HttpError(403, 'owner_required', 'Only the owner token can issue tokens.');
  const body = shape(await readJson(ctx.req), { role: 'string' });
  if (body.role !== 'owner' && body.role !== 'operator') throw new HttpError(400, 'field_invalid', 'role must be owner or operator.');
  const members = await app.db.query('SELECT actor_id FROM members WHERE workspace_id = $1 AND role = $2 ORDER BY actor_id', [who.workspaceId, body.role]);
  const actorId = members.rows[0]?.actor_id;
  if (!actorId) throw new HttpError(409, 'role_unfilled', 'This workspace has no member with that role.');
  await app.db.query('UPDATE api_tokens SET revoked_at = $3 WHERE workspace_id = $1 AND actor_id = $2 AND revoked_at IS NULL', [
    who.workspaceId,
    actorId,
    ctx.now,
  ]);
  const token = await issueToken(app.db, { workspaceId: who.workspaceId, actorId }, ctx.now);
  ctx.note({ issuedFor: body.role });
  return { status: 201, json: { role: body.role, token, notice: TOKEN_NOTICE }, headers: PRIVATE };
}

async function listJobs(app: AppState, ctx: Context): Promise<Reply> {
  const who = await caller(app, ctx);
  const found = await app.db.query(
    `SELECT j.id, j.client_ref, j.policy_id, j.mode, j.status, j.status_reason, j.limit_micros, j.created_at,
            COALESCE((SELECT SUM(o.confirmed_micros) FROM operations o WHERE o.job_id = j.id AND o.state = 'settled'), 0) AS confirmed,
            COALESCE((SELECT SUM(o.reserved_micros) FROM operations o WHERE o.job_id = j.id AND o.state IN ('reserved', 'dispatching', 'unknown')), 0) AS held,
            (SELECT COUNT(*) FROM operations o WHERE o.job_id = j.id AND o.state = 'denied') AS blocked,
            (SELECT COUNT(*) FROM operations o WHERE o.job_id = j.id) AS requests
       FROM jobs j WHERE j.workspace_id = $1 ORDER BY j.created_at DESC, j.id LIMIT 100`,
    [who.workspaceId],
  );
  return {
    status: 200,
    json: {
      jobs: found.rows.map((row) => {
        const limit = BigInt(row.limit_micros);
        const confirmed = BigInt(row.confirmed);
        const held = BigInt(row.held);
        return {
          jobId: row.id,
          clientRef: row.client_ref,
          policyId: currentPolicyId(row.policy_id),
          mode: fromStoredMode(row.mode),
          status: row.status,
          statusReason: publicReason(row.status_reason, 'operator_note_withheld'),
          createdAt: row.created_at.toISOString(),
          requests: row.requests,
          blocked: row.blocked,
          budget: { limitMicros: limit, confirmedMicros: confirmed, heldMicros: held, availableMicros: limit - confirmed - held },
        };
      }),
    },
    headers: PRIVATE,
  };
}

async function callerJob(app: AppState, who: Caller, jobId: string) {
  const job = await getJob(app.db, who, jobId);
  if (job.policyId !== CALLER_REPORTED) {
    throw new HttpError(409, 'not_caller_reported', 'This job is not caller-reported. Its requests go through POST /v1/jobs/{jobId}/operations.');
  }
  return job;
}

const view = (app: AppState, who: Caller, jobId: string, operation: Operation, extra: Record<string, unknown> = {}) =>
  operationView(app, who, jobId, operation, { destination: { provider: operation.provider, ...CALLER_DESTINATION }, ...extra });

/**
 * The question an agent asks before it spends: may this request, at this maximum, go ahead? A yes holds the full
 * maximum and grants the one dispatch. The caller then makes the request itself and reports what it cost.
 */
async function postReservation(app: AppState, ctx: Context): Promise<Reply> {
  const who = await caller(app, ctx);
  const key = idempotencyKey(ctx.req);
  const body = shape(await readJson(ctx.req), { label: 'string', provider: 'string', maxMicros: 'string', tool: 'string?', expiresInSeconds: 'integer?' });
  if (!PROVIDER_NAME.test(body.provider)) {
    throw new HttpError(400, 'field_invalid', 'provider is a short name such as openai: lowercase letters, digits, dots, hyphens.');
  }
  const tool = body.tool ?? 'request';
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/.test(tool)) throw new HttpError(400, 'field_invalid', 'tool is a short identifier such as a model name.');
  const seconds = body.expiresInSeconds ?? 600;
  if (seconds < 10 || seconds > 86_400) throw new HttpError(400, 'field_invalid', 'expiresInSeconds must be between 10 and 86400.');
  const maxMicros = parseMicros(body.maxMicros);
  const job = await callerJob(app, who, ctx.params.jobId!);

  const decision = await requestOperation(
    app.db,
    who,
    job.id,
    {
      clientKey: key,
      label: body.label,
      provider: body.provider,
      tool,
      currency: CURRENCY,
      maxMicros,
      quoteExpiresAt: new Date(ctx.now.getTime() + seconds * 1000),
      // The expiry moves with the clock, so a retry is matched on what the caller sent.
      fingerprint: sha256(JSON.stringify([body.label, body.provider, tool, maxMicros.toString()])),
    },
    ctx.now,
  );
  // A first yes moves straight to dispatching, because the caller is about to send. A retry finds it already there.
  const operation = decision.operation.state === 'reserved' ? (await beginDispatch(app.db, who, decision.operation.id, ctx.now)).operation : decision.operation;
  const body200 = await view(app, who, job.id, operation, { replayed: decision.replayed });
  ctx.note({ jobId: job.id, operationId: operation.id, decision: body200.decision, state: operation.state });
  return { status: decision.replayed ? 200 : 201, json: body200, headers: PRIVATE };
}

/** The caller states what the provider charged. Above the reservation, the full amount is recorded and the job freezes. */
async function postSettlement(app: AppState, ctx: Context): Promise<Reply> {
  const who = await caller(app, ctx);
  const body = shape(await readJson(ctx.req), { chargedMicros: 'string', providerRequestId: 'string?' });
  if (body.providerRequestId !== undefined && !/^[A-Za-z0-9._:-]{1,128}$/.test(body.providerRequestId)) {
    throw new HttpError(400, 'field_invalid', 'providerRequestId must be a plain identifier.');
  }
  const job = await callerJob(app, who, ctx.params.jobId!);
  const before = await getOperation(app.db, who, job.id, ctx.params.operationId!);
  const result = await settle(
    app.db,
    who,
    before.id,
    { providerRequestId: body.providerRequestId ?? 'reported-by-caller', chargedMicros: parseMicros(body.chargedMicros) },
    ctx.now,
  );
  const after = await getJob(app.db, who, job.id);
  const json = await view(app, who, job.id, result.operation, { replayed: result.replayed, overcharged: result.overcharged, jobStatus: after.status });
  ctx.note({ jobId: job.id, operationId: before.id, state: result.operation.state, overcharged: result.overcharged });
  return { status: 200, json, headers: PRIVATE };
}

/** The caller states that the request failed or was never sent, and cost nothing. The whole hold goes back. */
async function postRelease(app: AppState, ctx: Context): Promise<Reply> {
  const who = await caller(app, ctx);
  shape(await readJson(ctx.req), {});
  const job = await callerJob(app, who, ctx.params.jobId!);
  const before = await getOperation(app.db, who, job.id, ctx.params.operationId!);
  const operation = await confirmNoCharge(app.db, who, before.id, 'no_charge_reported_by_caller', ctx.now);
  ctx.note({ jobId: job.id, operationId: before.id, state: operation.state });
  return { status: 200, json: await view(app, who, job.id, operation), headers: PRIVATE };
}

/** Owner-only. A canceled job refuses every new reservation. Holds already granted stay until they are reported. */
async function postCancel(app: AppState, ctx: Context): Promise<Reply> {
  const who = await caller(app, ctx);
  shape(await readJson(ctx.req), {});
  await getJob(app.db, who, ctx.params.jobId!);
  if (who.role !== 'owner') throw new HttpError(403, 'owner_required', 'Only the owner token can cancel a job.');
  const job = await cancelJob(app.db, who, ctx.params.jobId!, 'canceled_by_owner', ctx.now);
  ctx.note({ jobId: job.id });
  return { status: 200, json: { jobId: job.id, status: job.status }, headers: PRIVATE };
}

export function workspaceRoutes(app: AppState): Route[] {
  return [
    route('POST', '/v1/workspaces', (ctx) => postWorkspace(app, ctx)),
    route('GET', '/v1/workspace', (ctx) => getWorkspace(app, ctx)),
    route('POST', '/v1/tokens', (ctx) => postToken(app, ctx)),
    route('GET', '/v1/jobs', (ctx) => listJobs(app, ctx)),
    route('POST', '/v1/jobs/:jobId/reservations', (ctx) => postReservation(app, ctx)),
    route('POST', '/v1/jobs/:jobId/operations/:operationId/settlement', (ctx) => postSettlement(app, ctx)),
    route('POST', '/v1/jobs/:jobId/operations/:operationId/release', (ctx) => postRelease(app, ctx)),
    route('POST', '/v1/jobs/:jobId/cancel', (ctx) => postCancel(app, ctx)),
  ];
}
