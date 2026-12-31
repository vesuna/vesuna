import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { buildExport, exportToCsv, publicReason, SIMULATED_NOTICE, toJson } from '../core/export.ts';
import { parseMicros } from '../core/money.ts';
import { MARKET_BRIEF, minimumLimitToComplete, parallelPlans, type Replay, replayMarketBrief } from '../fixtures/market-brief.ts';
import { tx } from '../ledger/db.ts';
import { getStatement } from '../ledger/ledger.ts';
import type { AppState } from './app.ts';
import { randomToken, sha256 } from './auth.ts';
import { type Context, format, HttpError, idempotencyKey, type Reply, type Route, readJson, route, shape } from './http.ts';

const COOKIE = 'jb_example';
export const PRIVATE = { 'cache-control': 'private, no-store' };

export interface Session {
  hash: string;
  csrfHash: string;
  expiresAt: Date;
}

function cookieValue(req: IncomingMessage): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [name, value] = part.trim().split('=');
    if (name === COOKIE && value && /^[A-Za-z0-9_-]{43}$/.test(value)) return value;
  }
  return null;
}

/** Derived from the cookie, which page scripts and other sites cannot read. Only its hash is stored. */
const csrfFor = (cookie: string): string => sha256(`jb-csrf:${cookie}`);

async function currentSession(app: AppState, ctx: Context): Promise<Session | null> {
  const value = cookieValue(ctx.req);
  if (!value) return null;
  const result = await app.db.query('SELECT session_hash, csrf_hash, expires_at FROM sandbox_sessions WHERE session_hash = $1', [sha256(value)]);
  const row = result.rows[0];
  if (!row || row.expires_at <= ctx.now) return null;
  return { hash: row.session_hash, csrfHash: row.csrf_hash, expiresAt: row.expires_at };
}

export async function requireSession(app: AppState, ctx: Context): Promise<Session> {
  const session = await currentSession(app, ctx);
  if (!session) throw new HttpError(401, 'session_required', 'The session is missing or has expired. Request a new one.');
  return session;
}

/** A browser on another site can send the cookie-less request but cannot read the token or set this header. */
export function requireCsrf(app: AppState, ctx: Context, session: Session): void {
  const origin = ctx.req.headers.origin;
  if (typeof origin === 'string') {
    const allowed = app.allowedOrigins ?? [`http://${ctx.req.headers.host}`, `https://${ctx.req.headers.host}`];
    if (!allowed.includes(origin)) throw new HttpError(403, 'origin_not_allowed', 'This origin cannot start simulated runs.');
  }
  const header = ctx.req.headers['x-csrf-token'];
  const given = Buffer.from(typeof header === 'string' ? sha256(header) : '', 'hex');
  const expected = Buffer.from(session.csrfHash, 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw new HttpError(403, 'csrf_invalid', 'Send the CSRF token from the session response in the X-CSRF-Token header.');
  }
}

async function openSession(app: AppState, ctx: Context): Promise<Reply> {
  app.limiter.take(`session:${ctx.ip}`, app.limits.sessionsPerMinute, 60_000, ctx.now);
  const existing = await currentSession(app, ctx);
  if (existing) {
    // Same token every time, so a second tab or a reload cannot invalidate the first one's token.
    const csrfToken = csrfFor(cookieValue(ctx.req)!);
    return { status: 200, json: { mode: 'simulated', csrfToken, expiresAt: existing.expiresAt.toISOString() }, headers: PRIVATE };
  }
  const value = randomToken();
  const csrfToken = csrfFor(value);
  const expiresAt = new Date(ctx.now.getTime() + app.limits.sessionTtlMs);
  await app.db.query('INSERT INTO sandbox_sessions (session_hash, csrf_hash, created_at, expires_at) VALUES ($1, $2, $3, $4)', [
    sha256(value),
    sha256(csrfToken),
    ctx.now,
    expiresAt,
  ]);
  const attributes = [`${COOKIE}=${value}`, 'Path=/api/example', 'HttpOnly', 'SameSite=Strict', `Max-Age=${Math.floor(app.limits.sessionTtlMs / 1000)}`];
  if (app.secureCookies) attributes.push('Secure');
  return {
    status: 201,
    json: { mode: 'simulated', csrfToken, expiresAt: expiresAt.toISOString() },
    headers: { ...PRIVATE, 'set-cookie': attributes.join('; ') },
  };
}

function runResponse(app: AppState, replay: Replay, limitMicros: bigint) {
  const s = replay.statement;
  const plan = parallelPlans.find((p) => p.id === replay.scenario);
  const blocked = replay.steps.find((step) => step.outcome === 'denied');
  const completed = replay.steps.every((step) => step.outcome === 'settled');
  const stopped = replay.steps.find((step) => step.outcome !== 'settled');

  let decision: Record<string, unknown>;
  if (completed) decision = { status: 'completed', reason: null };
  else if (blocked) {
    const available = blocked.availableAfterDecisionMicros ?? 0n;
    decision = {
      status: 'blocked',
      reason: publicReason(blocked.reason),
      operationId: blocked.operationId,
      label: blocked.label,
      neededMicros: blocked.quotedMaxMicros,
      availableMicros: available,
      shortfallMicros: blocked.reason === 'over_limit' ? blocked.quotedMaxMicros - available : null,
    };
  } else
    decision = {
      status: 'incomplete',
      reason: publicReason(stopped?.reason ?? null),
      operationId: stopped?.operationId ?? null,
      label: stopped?.label ?? null,
    };

  return {
    mode: replay.mode,
    notice: SIMULATED_NOTICE,
    jobId: replay.jobId,
    createdAt: replay.startedAt,
    build: app.build,
    schemaVersion: app.schemaVersion,
    scenario: { id: replay.scenario, name: plan?.name ?? MARKET_BRIEF.name },
    ...(plan ? { events: replay.events } : {}),
    currency: s.currency,
    limitMicros,
    decision,
    operations: replay.steps.map((step) => ({
      operationId: step.operationId,
      label: step.label,
      provider: step.provider,
      destination: 'In-process test double. Nothing leaves the server.',
      quotedMaxMicros: step.quotedMaxMicros,
      state: step.outcome,
      confirmedMicros: step.confirmedMicros,
      releasedMicros: step.releasedMicros,
      dispatches: step.dispatches,
      reason: publicReason(step.reason),
    })),
    totals: {
      confirmedMicros: s.confirmedMicros,
      heldMicros: s.heldMicros,
      releasedMicros: s.releasedMicros,
      availableMicros: s.availableMicros,
      rejectedCount: s.rejectedCount,
    },
    // Known only because the simulated charges are fixed. Left out when the run already completed.
    ...(completed ? {} : { minimumLimitToCompleteMicros: plan?.minimum ?? minimumLimitToComplete() }),
    statementUrl: `/api/example/jobs/${replay.jobId}/statement`,
  };
}

/**
 * Claims an idempotency key for a new example job. The quota is counted and the key is claimed in one transaction,
 * and transactions run one at a time, so parallel requests cannot all see the same count. False means the key was already taken.
 */
export async function claimRun(app: AppState, session: Session, key: string, fingerprint: string, now: Date, kind = 'replay'): Promise<boolean> {
  return tx(app.db, async (client) => {
    const taken = await client.query('SELECT 1 FROM sandbox_runs WHERE session_hash = $1 AND idempotency_key = $2', [session.hash, key]);
    if (taken.rowCount) return false;
    const used = await client.query('SELECT COUNT(*) AS n FROM sandbox_runs WHERE session_hash = $1', [session.hash]);
    if (used.rows[0].n >= app.limits.exampleRunsPerSession) {
      throw new HttpError(429, 'example_quota_reached', 'This session has used all of its example runs.');
    }
    await client.query('INSERT INTO sandbox_runs (session_hash, idempotency_key, fingerprint, kind, created_at) VALUES ($1, $2, $3, $4, $5)', [
      session.hash,
      key,
      fingerprint,
      kind,
      now,
    ]);
    return true;
  });
}

async function createRun(app: AppState, ctx: Context): Promise<Reply> {
  app.limiter.take(`example:${ctx.ip}`, app.limits.exampleRequestsPerMinute, 60_000, ctx.now);
  const session = await requireSession(app, ctx);
  requireCsrf(app, ctx, session);
  const key = idempotencyKey(ctx.req);
  const body = shape(await readJson(ctx.req), { scenarioId: 'string', limitMicros: 'string' });
  const plan = parallelPlans.find((p) => p.id === body.scenarioId);
  if (!plan && body.scenarioId !== MARKET_BRIEF.id) throw new HttpError(422, 'scenario_unknown', 'Unknown scenario.');
  const limitMicros = parseMicros(body.limitMicros);
  if (limitMicros > app.limits.exampleMaxLimitMicros) {
    throw new HttpError(422, 'limit_above_example_maximum', `This example accepts limits up to ${app.limits.exampleMaxLimitMicros} microdollars.`);
  }
  const fingerprint = sha256(JSON.stringify([body.scenarioId, limitMicros.toString()]));

  const earlier = async (): Promise<Reply | null> => {
    const found = await app.db.query('SELECT fingerprint, response FROM sandbox_runs WHERE session_hash = $1 AND idempotency_key = $2', [session.hash, key]);
    const row = found.rows[0];
    if (!row) return null;
    if (row.fingerprint !== fingerprint) throw new HttpError(409, 'idempotency_key_reused', 'This key was already used with a different request.');
    if (!row.response) throw new HttpError(409, 'run_in_progress', 'This run is still in progress. Retry with the same key.', { 'retry-after': '1' });
    ctx.note({ jobId: row.response.jobId, replayed: true });
    return { status: 200, json: row.response, headers: { ...PRIVATE, 'idempotent-replayed': 'true' } };
  };

  const stored = await earlier();
  if (stored) return stored;

  const claimed = await claimRun(app, session, key, fingerprint, ctx.now);
  if (!claimed) return (await earlier())!;

  try {
    const replay = await replayMarketBrief(app.db, limitMicros, ctx.now, plan);
    const response = JSON.parse(toJson(runResponse(app, replay, limitMicros)));
    const dispatches = Object.fromEntries(replay.steps.filter((step) => step.operationId).map((step) => [step.operationId, step.dispatches]));
    await app.db.query(
      'UPDATE sandbox_runs SET job_id = $3, workspace_id = $4, response = $5, dispatches = $6 WHERE session_hash = $1 AND idempotency_key = $2',
      [session.hash, key, replay.jobId, replay.workspaceId, JSON.stringify(response), JSON.stringify(dispatches)],
    );
    ctx.note({ jobId: replay.jobId, decision: response.decision.status, dispatches: replay.totalDispatches });
    return { status: 201, json: response, headers: PRIVATE };
  } catch (error) {
    await app.db.query('DELETE FROM sandbox_runs WHERE session_hash = $1 AND idempotency_key = $2 AND response IS NULL', [session.hash, key]);
    throw error;
  }
}

async function runStatement(app: AppState, ctx: Context): Promise<Reply> {
  app.limiter.take(`example:${ctx.ip}`, app.limits.exampleRequestsPerMinute, 60_000, ctx.now);
  const kind = format(ctx.url);
  const session = await requireSession(app, ctx);
  // A run owned by another session gets the same answer as a run that does not exist.
  const found = await app.db.query('SELECT workspace_id, dispatches FROM sandbox_runs WHERE job_id = $1 AND session_hash = $2', [
    ctx.params.jobId,
    session.hash,
  ]);
  const run = found.rows[0];
  if (!run) throw new HttpError(404, 'job_not_found', 'No such run in this session.');

  const statement = await getStatement(app.db, { workspaceId: run.workspace_id, actorId: 'example-operator' }, ctx.params.jobId!);
  const data = buildExport(statement, { generatedAt: ctx.now, build: app.build, schemaVersion: app.schemaVersion, observedDispatches: run.dispatches });
  ctx.note({ jobId: data.jobId, format: kind });
  if (kind === 'csv') {
    return {
      status: 200,
      text: exportToCsv(data),
      contentType: 'text/csv; charset=utf-8',
      headers: { ...PRIVATE, 'content-disposition': `attachment; filename="simulated-statement-${data.jobId}.csv"` },
    };
  }
  return { status: 200, json: data, headers: PRIVATE };
}

/** The answer the run gave when it was made. An owner-review job has moved on since, so its current state is on the review route. */
async function runDetail(app: AppState, ctx: Context): Promise<Reply> {
  app.limiter.take(`example:${ctx.ip}`, app.limits.exampleRequestsPerMinute, 60_000, ctx.now);
  const session = await requireSession(app, ctx);
  const found = await app.db.query('SELECT kind, response FROM sandbox_runs WHERE job_id = $1 AND session_hash = $2', [ctx.params.jobId, session.hash]);
  const run = found.rows[0];
  if (!run?.response) throw new HttpError(404, 'job_not_found', 'No such run in this session.');
  ctx.note({ jobId: ctx.params.jobId });
  return { status: 200, json: { ...run.response, kind: run.kind, statementUrl: `/api/example/jobs/${ctx.params.jobId}/statement` }, headers: PRIVATE };
}

/** Removes expired sessions and, through the cascade, the index rows that make their statements reachable. */
export async function purgeExpiredExamples(app: Pick<AppState, 'db'>, now = new Date()): Promise<number> {
  const result = await app.db.query('DELETE FROM sandbox_sessions WHERE expires_at <= $1', [now]);
  return result.rowCount ?? 0;
}

/** What the scenario will try, before any run. The page shows these as planned steps and never hard-codes them. */
async function scenario(app: AppState): Promise<Reply> {
  return {
    status: 200,
    json: {
      mode: 'simulated',
      notice: SIMULATED_NOTICE,
      build: app.build,
      id: MARKET_BRIEF.id,
      name: MARKET_BRIEF.name,
      currency: 'USD',
      maxLimitMicros: app.limits.exampleMaxLimitMicros,
      steps: MARKET_BRIEF.steps.map((step) => ({ label: step.label, provider: step.provider, quotedMaxMicros: step.maxMicros })),
    },
  };
}

export function exampleRoutes(app: AppState): Route[] {
  return [
    route('GET', '/api/example/plans', async () => ({
      status: 200,
      json: {
        max: app.limits.exampleMaxLimitMicros,
        plans: parallelPlans.map((p) => ({
          id: p.id,
          name: p.name,
          minimum: p.minimum,
          steps: p.batches.flat().map((s) => ({ label: s.label, max: s.maxMicros })),
        })),
      },
    })),
    route('GET', '/api/example/scenario', () => scenario(app)),
    route('GET', '/api/example/session', (ctx) => openSession(app, ctx)),
    route('POST', '/api/example/jobs', (ctx) => createRun(app, ctx)),
    route('GET', '/api/example/jobs/:jobId', (ctx) => runDetail(app, ctx)),
    route('GET', '/api/example/jobs/:jobId/statement', (ctx) => runStatement(app, ctx)),
  ];
}
