import LIVE_RUN from '../../evidence/live-run.json' with { type: 'json' };
import { SIMULATED_NOTICE } from '../core/export.ts';
import { fromStoredMode } from '../ledger/ledger.ts';
import { RETENTION_DAYS } from '../ledger/retention.ts';
import type { AppState } from './app.ts';
import { type Context, type Reply, type Route, route } from './http.ts';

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

const DESCRIPTIONS: Record<string, string> = {
  'GET /api': 'This list.',
  'GET /status': 'Mode, build, schema version, database check and limitations. Sends the page to a browser and JSON to everything else.',
  'GET /api/proof': 'The recorded acceptance checks for the build being served.',
  'GET /api/live-run': 'The record of one paid request to a real provider, run once on a local ledger.',
  'GET /api/example/ledger':
    'Totals read from the ledger tables for the example jobs of this deployment: jobs, operations by state, journal size and two invariant counts.',
  'POST /v1/workspaces': 'Opens a workspace and returns an owner token and an operator token, each shown once.',
  'GET /v1/workspace': 'The workspace and role behind the token.',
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
  [/^\/v1\/workspaces$/, selfServe ? 'Open.' : 'Switched off on this server. Workspaces are created with the admin command.'],
  [
    /^\/v1\//,
    selfServe
      ? 'A workspace token, sent as a bearer token. Open a workspace with POST /v1/workspaces.'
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
    .filter((r) => r.template === '/status' || r.template.startsWith('/api') || r.template.startsWith('/v1/'))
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
      console: '/app',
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
    route('GET', '/api/live-run', liveRun),
    route('GET', '/api/example/ledger', (ctx) => ledger(app, ctx)),
  ];
}
