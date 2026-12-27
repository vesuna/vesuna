import { createHmac, randomBytes } from 'node:crypto';
import { publicReason } from '../core/export.ts';
import { CURRENCY, parseMicros } from '../core/money.ts';
import type { Operation } from '../core/types.ts';
import {
  beginDispatch,
  cancelJob,
  confirmNoCharge,
  createWorkspace,
  deleteWorkspace,
  fromStoredMode,
  getJob,
  getOperation,
  publishStatement,
  requestOperation,
  resumeJob,
  settle,
  withdrawStatement,
} from '../ledger/ledger.ts';
import { RETENTION_ACTOR } from '../ledger/retention.ts';
import { CALLER_REPORTED, currentPolicyId } from '../policies.ts';
import type { AppState } from './app.ts';
import { type Caller, issueToken, sha256 } from './auth.ts';
import { type Context, HttpError, idempotencyKey, type Reply, type Route, readJson, route, shape } from './http.ts';
import { adapters, tagFor } from './sdk.ts';
import { caller, operationView, PRIVATE, PROVIDER_NAME } from './v1.ts';
import { linkWallet } from './wallet.ts';
import { walletCookie, walletSession } from './wallet-session.ts';

const OWNER = 'owner';
const OPERATOR = 'operator';
const TOKEN_NOTICE = 'Each token is shown once. Only its hash is stored, so a lost token cannot be shown again. The owner token can issue a replacement.';
const CALLER_DESTINATION = { kind: 'caller-reported', description: 'Called by your own code with your own key. Vesuna does not contact this provider.' };

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const RETENTION_NOTICE =
  'The workspace, its jobs, journal rows and tokens were removed from the database. A deletion record remains: workspace id, time, and row counts. Request log lines and platform storage recovery points expire on the platform schedule. See docs/retention.md.';

/**
 * What sign-up caps count as one address. An IPv6 customer usually holds a whole /64, so the first four groups
 * stand for the address; counting full addresses would give one machine an endless supply.
 */
export function signupAddress(ip: string): string {
  const address = ip.trim().toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address);
  if (mapped) return mapped[1]!;
  if (!address.includes(':')) return address;
  const [head = '', tail] = address.split('%')[0]!.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`;
}

/**
 * The durable half of the sign-up caps. The in-memory limiter forgets on every restart or eviction; these rows do not.
 * Only a keyed hash of the address is stored, and rows are removed after 24 hours.
 */
async function admitSignup(app: AppState, address: string, now: Date): Promise<void> {
  const hourAgo = new Date(now.getTime() - HOUR_MS);
  const dayAgo = new Date(now.getTime() - DAY_MS);
  await app.db.tx(async (client) => {
    await client.query('INSERT INTO settings (name, value) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING', [
      'signup_address_secret',
      randomBytes(32).toString('hex'),
    ]);
    const secret = (await client.query('SELECT value FROM settings WHERE name = $1', ['signup_address_secret'])).rows[0].value;
    const addressKey = createHmac('sha256', secret).update(address).digest('hex');

    const fromAddress = await client.query('SELECT COUNT(*) AS n, MIN(created_at) AS first FROM signups WHERE address_key = $1 AND created_at > $2', [
      addressKey,
      hourAgo,
    ]);
    if (fromAddress.rows[0].n >= app.limits.workspacesPerHourPerAddress) {
      const seconds = Math.max(1, Math.ceil((new Date(fromAddress.rows[0].first).getTime() + HOUR_MS - now.getTime()) / 1000));
      throw new HttpError(429, 'rate_limited', 'Too many requests. Try again shortly.', { 'retry-after': String(seconds) });
    }
    // A workspace deleted in the window still counts, so opening and deleting cannot be used to get past the cap.
    // Scheduled removals are left out: those workspaces were opened at least 30 days ago.
    const recent = await client.query(
      `SELECT (SELECT COUNT(*) FROM workspaces WHERE created_at > $1)
            + (SELECT COUNT(*) FROM workspace_deletions WHERE deleted_at > $1 AND deleted_by <> $2) AS n`,
      [dayAgo, RETENTION_ACTOR],
    );
    if (recent.rows[0].n >= app.limits.workspacesPerDay) {
      throw new HttpError(429, 'signups_paused', 'New workspaces are paused for today. Try again tomorrow.', { 'retry-after': '3600' });
    }
    await client.query('INSERT INTO signups (address_key, created_at) VALUES ($1, $2)', [addressKey, now]);
  });
}

/** Removes sign-up records older than the 24 hours the caps look back. Returns how many went. */
export async function purgeSignupRecords(app: Pick<AppState, 'db'>, now = new Date()): Promise<number> {
  const result = await app.db.query('DELETE FROM signups WHERE created_at <= $1', [new Date(now.getTime() - DAY_MS)]);
  return result.rowCount ?? 0;
}

/**
 * Opens a workspace for anyone who asks, when the deployment allows it. No email and no password: the two tokens
 * are the account. The caps keep one address, or everyone together, from filling the database.
 */
async function postWorkspace(app: AppState, ctx: Context): Promise<Reply> {
  if (!app.selfServe) throw new HttpError(404, 'not_found', 'No such route.');
  // A browser signed in with a wallet gets the new workspace linked to it. The session is checked before anything is made.
  const wallet = walletCookie(ctx.req) ? await walletSession(app, ctx) : null;
  const address = signupAddress(ctx.ip);
  app.limiter.take(`signup:${address}`, app.limits.workspacesPerHourPerAddress, HOUR_MS, ctx.now);
  const body = shape(await readJson(ctx.req), { name: 'string' });
  const name = body.name.trim();
  if (name.length < 2 || name.length > 80) throw new HttpError(400, 'field_invalid', 'name must be 2 to 80 characters.');
  await admitSignup(app, address, ctx.now);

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
  if (wallet) await linkWallet(app.db, wallet.address, workspaceId, ctx.now);
  ctx.note({ workspaceId, walletLinked: wallet !== null });
  return {
    status: 201,
    json: {
      workspaceId,
      name,
      createdAt: ctx.now.toISOString(),
      tokens: { owner: ownerToken, operator: operatorToken },
      walletLinked: wallet !== null,
      notice: TOKEN_NOTICE,
    },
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
  // Deleted between the token check and this read.
  if (!row) throw new HttpError(401, 'unauthorized', 'A valid bearer token is required.', { 'www-authenticate': 'Bearer' });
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

  const tag = ctx.req.headers['x-vesuna-sdk'];
  const sdk = adapters.some((name) => tag === tagFor(name)) ? String(tag) : undefined;
  const decision = await requestOperation(
    app.db,
    who,
    job.id,
    {
      sdk,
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

/** Owner-only. From here on anyone holding the public id can read this one statement, with the workspace name. */
async function postPublication(app: AppState, ctx: Context): Promise<Reply> {
  const who = await caller(app, ctx);
  shape(await readJson(ctx.req), {});
  await getJob(app.db, who, ctx.params.jobId!);
  if (who.role !== 'owner') throw new HttpError(403, 'owner_required', 'Only the owner token can publish a statement.');
  const made = await publishStatement(app.db, who, ctx.params.jobId!, ctx.now);
  ctx.note({ jobId: made.jobId, replayed: made.replayed });
  return {
    status: made.replayed ? 200 : 201,
    json: { jobId: made.jobId, publicId: made.publicId, url: `/api/statements/${made.publicId}`, publishedAt: made.publishedAt },
    headers: PRIVATE,
  };
}

async function postWithdrawal(app: AppState, ctx: Context): Promise<Reply> {
  const who = await caller(app, ctx);
  shape(await readJson(ctx.req), {});
  await getJob(app.db, who, ctx.params.jobId!);
  if (who.role !== 'owner') throw new HttpError(403, 'owner_required', 'Only the owner token can withdraw a statement.');
  const result = await withdrawStatement(app.db, who, ctx.params.jobId!, ctx.now);
  ctx.note({ jobId: ctx.params.jobId, withdrawn: result.withdrawn });
  return { status: 200, json: { jobId: ctx.params.jobId, public: false, withdrawn: result.withdrawn }, headers: PRIVATE };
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

/**
 * Owner-only. Reopens a job that froze on a charge above its hold. The charge stays recorded in full; the owner
 * states how many overcharges they have read on the statement, and the job reopens only if that is all of them.
 */
async function postResume(app: AppState, ctx: Context): Promise<Reply> {
  const who = await caller(app, ctx);
  const body = shape(await readJson(ctx.req), { acknowledgedIncidents: 'integer' });
  const result = await resumeJob(app.db, who, ctx.params.jobId!, body, ctx.now);
  ctx.note({ jobId: result.job.id, applied: result.applied, acknowledgedIncidents: result.acknowledgedIncidents });
  return {
    status: 200,
    json: {
      jobId: result.job.id,
      status: result.job.status,
      applied: result.applied,
      acknowledgedIncidents: result.acknowledgedIncidents,
      budget: {
        limitMicros: result.job.limitMicros,
        confirmedMicros: result.balance.confirmed,
        heldMicros: result.balance.held,
        availableMicros: result.balance.available,
      },
    },
    headers: PRIVATE,
  };
}

/** Owner-only and final. The token that asked stops working with the same call, so a repeat is answered 401. */
async function postWorkspaceDeletion(app: AppState, ctx: Context): Promise<Reply> {
  const who = await caller(app, ctx);
  const body = shape(await readJson(ctx.req), { confirmWorkspaceId: 'string' });
  const result = await deleteWorkspace(app.db, who, body, ctx.now);
  ctx.note({ deleted: true, jobs: result.removed.jobs, events: result.removed.events });
  return {
    status: 200,
    json: { workspaceId: result.workspaceId, deletedAt: result.deletedAt.toISOString(), removed: result.removed, retention: RETENTION_NOTICE },
    headers: PRIVATE,
  };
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
    route('POST', '/v1/jobs/:jobId/publication', (ctx) => postPublication(app, ctx)),
    route('POST', '/v1/jobs/:jobId/publication/withdrawal', (ctx) => postWithdrawal(app, ctx)),
    route('POST', '/v1/jobs/:jobId/resume', (ctx) => postResume(app, ctx)),
    route('POST', '/v1/workspace/deletion', (ctx) => postWorkspaceDeletion(app, ctx)),
  ];
}
