import LIVE_RUN from '../../evidence/live-run.json' with { type: 'json' };
import { buildExport, SIMULATED_NOTICE } from '../core/export.ts';
import { findPublication, fromStoredMode, getJob, getStatement, listPublications, systemActor } from '../ledger/ledger.ts';
import { RETENTION_DAYS } from '../ledger/retention.ts';
import { CALLER_REPORTED } from '../policies.ts';
import { compare, runs } from '../provider-costs.ts';
import type { AppState } from './app.ts';
import { type Context, HttpError, type Reply, type Route, route } from './http.ts';

import { adapters, npmDownloads, tagFor } from './sdk.ts';

const micros = (value: unknown): string => BigInt((value as number | bigint | null) ?? 0).toString();
const count = (value: unknown): number => Number(value ?? 0);
const instant = (value: unknown): string | null => (value instanceof Date ? value.toISOString() : typeof value === 'string' ? value : null);

/** Short form for the status and proof answers, so a reader of either finds the record without knowing its address. */
export const LIVE_RUN_SUMMARY = {
  runs: LIVE_RUN.runs,
  provider: LIVE_RUN.provider.name,
  model: LIVE_RUN.provider.model,
  recordedAt: LIVE_RUN.recordedAt,
  where: LIVE_RUN.where,
  url: '/api/live-run',
};

async function liveRun(): Promise<Reply> {
  return { status: 200, json: LIVE_RUN };
}

const EXAMPLE_JOBS = "(SELECT id FROM jobs WHERE mode = 'sandbox')";

/**
 * Totals read from the ledger tables at request time. No job, session or actor identifier leaves here,
 * so one visitor's example runs stay unreachable to another. Workspace jobs are left out: their totals belong
 * to their workspaces, and a reported overcharge there is a recorded fact, not a broken invariant.
 */
async function ledger(app: AppState, ctx: Context): Promise<Reply> {
  app.limiter.take(`example:${ctx.ip}`, app.limits.exampleRequestsPerMinute, 60_000, ctx.now);
  const jobs = await app.db.query(
    "SELECT mode, COUNT(*) AS n, COALESCE(SUM(limit_micros), 0) AS limits FROM jobs WHERE mode = 'sandbox' GROUP BY mode ORDER BY mode",
  );
  const operations = await app.db.query(
    `SELECT state, COUNT(*) AS n,
            COALESCE(SUM(quote_max_micros), 0) AS quoted,
            COALESCE(SUM(confirmed_micros), 0) AS confirmed,
            COALESCE(SUM(released_micros), 0) AS released,
            COALESCE(SUM(dispatch_attempts), 0) AS dispatches
       FROM operations WHERE job_id IN ${EXAMPLE_JOBS} GROUP BY state ORDER BY state`,
  );
  const events = await app.db.query(`SELECT type, COUNT(*) AS n FROM events WHERE job_id IN ${EXAMPLE_JOBS} GROUP BY type ORDER BY type`);
  const journal = await app.db.query(`SELECT COUNT(*) AS n, MAX(seq) AS last_seq, MAX(created_at) AS last_at FROM events WHERE job_id IN ${EXAMPLE_JOBS}`);
  const deniedSent = await app.db.query(`SELECT COUNT(*) AS n FROM operations WHERE state = 'denied' AND dispatch_attempts > 0 AND job_id IN ${EXAMPLE_JOBS}`);
  const overLimit = await app.db.query(
    `SELECT COUNT(*) AS n FROM jobs j
      WHERE j.mode = 'sandbox' AND j.limit_micros < (
        SELECT COALESCE(SUM(CASE WHEN o.state = 'settled' THEN o.confirmed_micros
                                 WHEN o.state IN ('reserved', 'dispatching', 'unknown') THEN o.reserved_micros
                                 ELSE 0 END), 0)
          FROM operations o WHERE o.job_id = j.id)`,
  );

  return {
    status: 200,
    json: {
      mode: 'simulated',
      notice: SIMULATED_NOTICE,
      build: app.build,
      schemaVersion: app.schemaVersion,
      readAt: ctx.now.toISOString(),
      storage:
        'SQLite. Amounts are integer microdollars. The events table is append-only: triggers abort any update, and any delete except the whole journal of a removed workspace.',
      scope: `Every example job stored by this deployment. They run on simulated prices and in-process test doubles, and each is removed ${RETENTION_DAYS} days after it ran. Workspace jobs are not counted here.`,
      jobs: jobs.rows.map((row) => ({ mode: fromStoredMode(row.mode), count: count(row.n), limitMicros: micros(row.limits) })),
      operations: operations.rows.map((row) => ({
        state: row.state,
        count: count(row.n),
        quotedMaxMicros: micros(row.quoted),
        confirmedMicros: micros(row.confirmed),
        releasedMicros: micros(row.released),
        dispatches: count(row.dispatches),
      })),
      events: {
        count: count(journal.rows[0]?.n),
        lastSeq: count(journal.rows[0]?.last_seq),
        lastAt: instant(journal.rows[0]?.last_at),
        byType: events.rows.map((row) => ({ type: row.type, count: count(row.n) })),
      },
      // Both should read zero. They are counted from the rows, not asserted.
      checks: {
        deniedOperationsThatWereDispatched: count(deniedSent.rows[0]?.n),
        jobsCommittedAboveTheirLimit: count(overLimit.rows[0]?.n),
      },
    },
  };
}

const CHECK_NAME = 'Automated check%';

/**
 * Totals for the jobs that workspaces run with their own provider calls. Nothing here names a workspace or a job.
 * The project's own check script opens workspaces whose names start with "Automated check", so those are counted apart
 * and never read as somebody's use of the service.
 */
async function usage(app: AppState, ctx: Context): Promise<Reply> {
  app.limiter.take(`example:${ctx.ip}`, app.limits.exampleRequestsPerMinute, 60_000, ctx.now);
  const source = `CASE WHEN w.name LIKE '${CHECK_NAME}' THEN 'automated-check' ELSE 'other' END`;
  const workspaces = await app.db.query(`SELECT ${source} AS source, COUNT(*) AS n FROM workspaces w WHERE w.id LIKE 'ws-%' GROUP BY source ORDER BY source`);
  const jobs = await app.db.query(
    `SELECT ${source} AS source, COUNT(*) AS n, COALESCE(SUM(j.limit_micros), 0) AS limits
       FROM jobs j JOIN workspaces w ON w.id = j.workspace_id
      WHERE j.policy_id = $1 GROUP BY source ORDER BY source`,
    [CALLER_REPORTED],
  );
  const operations = await app.db.query(
    `SELECT ${source} AS source, o.state, COUNT(*) AS n,
            COALESCE(SUM(o.quote_max_micros), 0) AS quoted,
            COALESCE(SUM(o.confirmed_micros), 0) AS confirmed
       FROM operations o JOIN jobs j ON j.id = o.job_id JOIN workspaces w ON w.id = j.workspace_id
      WHERE j.policy_id = $1 GROUP BY source, o.state ORDER BY source, o.state`,
    [CALLER_REPORTED],
  );
  const last = await app.db.query(
    `SELECT MAX(e.created_at) AS last_at FROM events e JOIN jobs j ON j.id = e.job_id JOIN workspaces w ON w.id = j.workspace_id
      WHERE j.policy_id = $1 AND w.name NOT LIKE '${CHECK_NAME}'`,
    [CALLER_REPORTED],
  );
  const activity = await app.db.query(
    `SELECT cohort, COUNT(*) AS started, SUM(charged) AS charged, SUM(enforced) AS enforced, SUM(repeated) AS repeated
     FROM (
       SELECT cohort, workspace_id, MAX(paid) AS charged, MAX(paid * blocked) AS enforced,
              CASE WHEN SUM(paid) >= 2 THEN 1 ELSE 0 END AS repeated
       FROM (
         SELECT CASE WHEN w.name LIKE '${CHECK_NAME}' THEN 'checks' WHEN w.name LIKE 'Vesuna team%' THEN 'team' ELSE 'unclassified' END AS cohort,
                w.id AS workspace_id, j.id AS job_id,
                MAX(CASE WHEN o.state = 'settled' AND o.confirmed_micros > 0 THEN 1 ELSE 0 END) AS paid,
                MAX(CASE WHEN o.state = 'denied' AND o.reason = 'over_limit' THEN 1 ELSE 0 END) AS blocked
         FROM jobs j JOIN workspaces w ON j.workspace_id = w.id JOIN operations o ON o.job_id = j.id
         WHERE j.policy_id = $1 GROUP BY w.id, w.name, j.id
       ) per_job GROUP BY cohort, workspace_id
     ) per_workspace GROUP BY cohort`,
    [CALLER_REPORTED],
  );
  const since = new Date(ctx.now.getTime() - 30 * 86400000);
  const tagged = await app.db.query(
    `SELECT json_extract(e.payload, '$.sdk') AS sdk,
            CASE WHEN w.name LIKE '${CHECK_NAME}' THEN 'checks' WHEN w.name LIKE 'Vesuna team%' THEN 'team'
                 WHEN j.client_ref = 'vesuna-sdk-example' OR w.name LIKE 'SDK example%' THEN 'examples' ELSE 'unclassified' END AS cohort,
            COUNT(DISTINCT w.id) AS workspaces, COUNT(DISTINCT j.id) AS jobs, COUNT(*) AS requests,
            COUNT(DISTINCT CASE WHEN o.state = 'settled' THEN w.id END) AS activated,
            SUM(CASE WHEN o.state = 'settled' THEN 1 ELSE 0 END) AS settled,
            SUM(CASE WHEN o.state = 'denied' AND o.reason = 'over_limit' THEN 1 ELSE 0 END) AS blocked
       FROM events e JOIN operations o ON o.id = e.operation_id JOIN jobs j ON j.id = o.job_id JOIN workspaces w ON w.id = j.workspace_id
      WHERE e.type IN ('operation.reserved','operation.denied') AND e.created_at >= $1 AND j.policy_id = $2
        AND json_extract(e.payload, '$.sdk') IS NOT NULL
      GROUP BY 1, 2`,
    [since, CALLER_REPORTED],
  );
  const packages = adapters.map((name) => {
    const group = (cohort: string) => {
      const r = tagged.rows.find((row) => row.sdk === tagFor(name) && row.cohort === cohort);
      return {
        workspaces: count(r?.workspaces),
        activated: count(r?.activated),
        jobs: count(r?.jobs),
        requests: count(r?.requests),
        settled: count(r?.settled),
        blocked: count(r?.blocked),
      };
    };
    return { name, unclassified: group('unclassified'), team: group('team'), checks: group('checks'), examples: group('examples') };
  });
  const metrics = (group: string) => {
    const row = activity.rows.find((item) => item.cohort === group);
    return {
      requested: count(row?.started),
      reportedCost: count(row?.charged),
      costAndBlockOnSameJob: count(row?.enforced),
      multipleJobsWithCost: count(row?.repeated),
    };
  };
  const published = await listPublications(app.db);
  const of = (name: string) => {
    const mine = operations.rows.filter((row) => row.source === name);
    const state = (wanted: string) => mine.find((row) => row.state === wanted);
    return {
      workspaces: count(workspaces.rows.find((row) => row.source === name)?.n),
      jobs: count(jobs.rows.find((row) => row.source === name)?.n),
      jobLimitsMicros: micros(jobs.rows.find((row) => row.source === name)?.limits),
      requestsAllowed: mine.filter((row) => row.state !== 'denied').reduce((sum, row) => sum + count(row.n), 0),
      requestsBlocked: count(state('denied')?.n),
      blockedQuotedMicros: micros(state('denied')?.quoted),
      chargesReported: count(state('settled')?.n),
      reportedChargesMicros: micros(state('settled')?.confirmed),
    };
  };
  return {
    status: 200,
    json: {
      build: app.build,
      readAt: ctx.now.toISOString(),
      scope: 'Jobs on the caller-reported policy in workspaces opened on this deployment, counted from the ledger tables at request time.',
      limits: [
        'Charges are the amounts callers reported. This service does not contact providers or check invoices.',
        'A workspace needs no identity, so a count of workspaces is not a count of people or companies.',
        'The "other" group is everything except the automated check, which includes the project team\'s own use.',
      ],
      sdkUsage: {
        since: since.toISOString(),
        packages,
        scope:
          'Rolling 30 days of retained caller-reported reservations tagged by SDK 0.1.1. First decision per operation only. Activated means at least one settlement. Blocked counts budget denials only. Workspace name prefixes separate Vesuna team, Automated check and SDK example. Jobs with clientRef vesuna-sdk-example count as examples outside team and check workspaces. Tags and names are self-reported. Unclassified can include internal use.',
      },
      activity: {
        scope:
          'Distinct workspaces with reservations, grouped by workspace name prefix. Automated check and Vesuna team labels are self-declared. Unclassified workspaces can include internal tests. No identity or invoice verification.',
        checks: metrics('checks'),
        team: metrics('team'),
        unclassified: metrics('unclassified'),
      },
      automatedCheck: of('automated-check'),
      other: { ...of('other'), lastActivityAt: instant(last.rows[0]?.last_at) },
      publishedStatements: published.length,
      statements: '/api/statements',
    },
    headers: { 'cache-control': 'no-store' },
  };
}

async function statements(app: AppState): Promise<Reply> {
  const published = await listPublications(app.db);
  return {
    status: 200,
    json: {
      about: 'Statements a workspace owner chose to make public. Each one is read from the ledger at request time.',
      statements: published.map((p) => ({
        publicId: p.publicId,
        publishedAt: p.publishedAt,
        url: `/api/statements/${p.publicId}`,
        ...(p.jobId === 'c3943215-abc2-48e9-ac36-938f060f8d46' ? { example: 'zolva-research' } : {}),
      })),
    },
    headers: { 'cache-control': 'no-store' },
  };
}

async function publishedStatement(app: AppState, ctx: Context): Promise<Reply> {
  app.limiter.take(`example:${ctx.ip}`, app.limits.exampleRequestsPerMinute, 60_000, ctx.now);
  const publicId = ctx.params.publicId!;
  const found = /^[0-9a-f]{32}$/.test(publicId) ? await findPublication(app.db, publicId) : null;
  if (!found) throw new HttpError(404, 'statement_not_found', 'No public statement has this id.');
  const reader = systemActor(found.workspaceId);
  const job = await getJob(app.db, reader, found.jobId);
  const workspace = await app.db.query('SELECT name FROM workspaces WHERE id = $1', [found.workspaceId]);
  const data = buildExport(await getStatement(app.db, reader, job.id), {
    generatedAt: ctx.now,
    build: app.build,
    schemaVersion: app.schemaVersion,
    callerReported: job.policyId === CALLER_REPORTED,
  });
  const billing = runs.has(publicId) ? compare(publicId, data, await app.providerSnapshot?.(), Date.now()) : undefined;
  return {
    status: 200,
    json: {
      publication: {
        publicId,
        publishedAt: found.publishedAt,
        publishedBy: 'The owner of the workspace. The owner can withdraw it at any time.',
        workspaceName: workspace.rows[0]?.name ?? null,
      },
      ...data,
      ...(billing ? { billing, notice: 'The app reported the ledger amounts. The separate billing check compares usage without changing those amounts.' } : {}),
    },
    headers: { 'cache-control': 'no-store' },
  };
}

const DESCRIPTIONS: Record<string, string> = {
  'GET /api': 'This list.',
  'GET /status': 'Mode, build, schema version, database check and limitations. Sends the page to a browser and JSON to everything else.',
  'GET /api/proof': 'The recorded acceptance checks for the build being served.',
  'GET /api/live-run': 'The record of one paid request to a real provider, run once on a local ledger.',
  'GET /api/example/ledger':
    'Totals read from the ledger tables for the example jobs of this deployment: jobs, operations by state, journal size and two invariant counts.',
  'GET /v1': 'This list again, for a caller that starts at the workspace API.',
  'GET /api/npm-downloads': 'Public npm download counts for Vesuna SDKs. An unavailable reporting window returns null.',
  'GET /api/usage': 'Totals for workspace jobs on this deployment: workspaces, jobs, requests allowed and blocked, charges reported. No names or ids.',
  'GET /api/statements': 'Statements their owners made public.',
  'GET /api/statements/:publicId': 'One public statement, read from the ledger at request time.',
  'POST /v1/jobs/:jobId/publication': 'Owner only. Makes the statement of one job public and returns its public address.',
  'POST /v1/jobs/:jobId/publication/withdrawal': 'Owner only. Takes a public statement back.',
  'POST /v1/workspaces': 'Opens a workspace and returns an owner token and an operator token, each shown once.',
  'GET /v1/workspace': 'The workspace and role behind the token.',
  'POST /v1/wallet/challenges': 'Returns a sign-in text for one account address. It expires after ten minutes and works once.',
  'POST /v1/wallet/sessions': 'Trades the signed text for a wallet session. Sets a cookie and returns a CSRF token.',
  'GET /v1/wallet/session': 'Whether this browser has a wallet session.',
  'POST /v1/wallet/sign-out': 'Ends the wallet session.',
  'GET /v1/wallet/links': 'The workspaces linked to the signed-in wallet.',
  'POST /v1/wallet/links': "Links a workspace to the signed-in wallet. Needs that workspace's owner token as well.",
  'POST /v1/wallet/links/:workspaceId/removal': 'Removes the link between the signed-in wallet and one workspace.',
  'POST /v1/tokens': 'Owner only. Replaces every token of one role with a new one.',
  'GET /v1/jobs': 'The newest jobs of the workspace with their budgets.',
  'POST /v1/jobs': 'Creates a job with a limit. The caller-reported policy is the one for your own provider calls.',
  'POST /v1/jobs/:jobId/reservations': 'Ask before a paid request. Holds the maximum or blocks it. Needs Idempotency-Key.',
  'POST /v1/jobs/:jobId/operations/:operationId/settlement': 'Report what the request cost. The unused part of the hold is freed.',
  'POST /v1/jobs/:jobId/operations/:operationId/release': 'Report that the request cost nothing. The whole hold is freed.',
  'POST /v1/jobs/:jobId/cancel': 'Owner only. The job refuses every new reservation.',
  'POST /v1/jobs/:jobId/resume': 'Owner only. Reopens a job frozen by a charge above its hold. The charge stays recorded.',
  'POST /v1/workspace/deletion': 'Owner only and final. Removes the workspace with its jobs, journal and tokens.',
  'GET /v1/jobs/:jobId/statement': 'The ledger statement of one job, as JSON or CSV.',
  'GET /api/example/scenario': 'The steps and quoted prices the example job will try.',
  'GET /api/example/session': 'Opens an anonymous session for the example job. Sets a cookie and returns a CSRF token.',
  'POST /api/example/jobs': 'Runs the scenario under a limit. Needs the session cookie, X-CSRF-Token and Idempotency-Key.',
  'GET /api/example/jobs/:jobId': 'The result of one simulated run. Only for the session that made it.',
  'GET /api/example/jobs/:jobId/statement': 'The ledger statement of one simulated run, as JSON or CSV. Only for the session that made it.',
};

const access = (selfServe: boolean): [RegExp, string][] => [
  [/^\/v1$/, 'Open.'],
  [/^\/api\/statements\/:/, 'Open, with a public id from GET /api/statements.'],
  [/^\/v1\/workspaces$/, selfServe ? 'Open.' : 'Switched off on this server. Workspaces are created with the admin command.'],
  [/^\/v1\/wallet\/(challenges|sessions|session)$/, 'Open.'],
  [/^\/v1\/wallet\//, 'The wallet session cookie and X-CSRF-Token.'],
  [
    /^\/v1\//,
    selfServe
      ? 'A workspace token, sent as a bearer token. Open a workspace with POST /v1/workspaces. A browser signed in with a linked wallet can send X-Workspace-Id and X-CSRF-Token in place of the token.'
      : 'A workspace token. This deployment issues none, so these answer 401 here. They are for a self-hosted install.',
  ],
  [/^\/api\/example\/(jobs|reviews)/, 'The session cookie.'],
  [/./, 'Open.'],
];
const WORKSPACE_NOTICE =
  'Routes under /v1 keep real budgets from the charges a workspace reports. Routes under /api/example replay a fixed job on simulated prices.';

function index(app: AppState, routes: () => Route[]): Reply {
  const ACCESS = access(app.selfServe === true);
  const listed = routes()
    .filter((r) => r.template === '/status' || r.template.startsWith('/api') || r.template.startsWith('/v1'))
    .map((r) => {
      const key = `${r.method} ${r.template}`;
      return {
        method: r.method,
        path: r.template,
        access: ACCESS.find(([pattern]) => pattern.test(r.template))![1],
        ...(DESCRIPTIONS[key] ? { about: DESCRIPTIONS[key] } : {}),
      };
    });
  return {
    status: 200,
    json: {
      mode: app.selfServe ? 'workspaces-and-examples' : 'simulated',
      notice: app.selfServe ? WORKSPACE_NOTICE : SIMULATED_NOTICE,
      build: app.build,
      console: '/dashboard',
      usage: '/api/usage',
      statements: '/api/statements',
      docs: '/docs',
      source: 'https://github.com/vesuna/vesuna',
      routes: listed,
    },
  };
}

/** Read-only routes that need no session. The route list is passed as a function because the index lists the routes it sits among. */
export function publicRoutes(app: AppState, routes: () => Route[]): Route[] {
  return [
    route('GET', '/api', async () => index(app, routes)),
    route('GET', '/v1', async () => index(app, routes)),
    route('GET', '/api/npm-downloads', async () => ({
      status: 200,
      json: { packages: await npmDownloads() },
      headers: { 'cache-control': 'public, max-age=300' },
    })),
    route('GET', '/api/usage', (ctx) => usage(app, ctx)),
    route('GET', '/api/statements', () => statements(app)),
    route('GET', '/api/statements/:publicId', (ctx) => publishedStatement(app, ctx)),
    route('GET', '/api/live-run', liveRun),
    route('GET', '/api/example/ledger', (ctx) => ledger(app, ctx)),
  ];
}
