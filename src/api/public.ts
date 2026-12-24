import LIVE_RUN from '../../evidence/live-run.json' with { type: 'json' };
import { SANDBOX_NOTICE } from '../core/export.ts';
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

/**
 * Totals read from the ledger tables at request time. No job, session or actor identifier leaves here,
 * so one visitor's sandbox runs stay unreachable to another.
 */
async function ledger(app: AppState, ctx: Context): Promise<Reply> {
  app.limiter.take(`sandbox:${ctx.ip}`, app.limits.sandboxRequestsPerMinute, 60_000, ctx.now);
  const jobs = await app.db.query('SELECT mode, COUNT(*) AS n, COALESCE(SUM(limit_micros), 0) AS limits FROM jobs GROUP BY mode ORDER BY mode');
  const operations = await app.db.query(
    `SELECT state, COUNT(*) AS n,
            COALESCE(SUM(quote_max_micros), 0) AS quoted,
            COALESCE(SUM(confirmed_micros), 0) AS confirmed,
            COALESCE(SUM(released_micros), 0) AS released,
            COALESCE(SUM(dispatch_attempts), 0) AS dispatches
       FROM operations GROUP BY state ORDER BY state`,
  );
  const events = await app.db.query('SELECT type, COUNT(*) AS n FROM events GROUP BY type ORDER BY type');
  const journal = await app.db.query('SELECT COUNT(*) AS n, MAX(seq) AS last_seq, MAX(created_at) AS last_at FROM events');
  const deniedSent = await app.db.query("SELECT COUNT(*) AS n FROM operations WHERE state = 'denied' AND dispatch_attempts > 0");
  const overLimit = await app.db.query(
    `SELECT COUNT(*) AS n FROM jobs j
      WHERE j.limit_micros < (
        SELECT COALESCE(SUM(CASE WHEN o.state = 'settled' THEN o.confirmed_micros
                                 WHEN o.state IN ('reserved', 'dispatching', 'unknown') THEN o.reserved_micros
                                 ELSE 0 END), 0)
          FROM operations o WHERE o.job_id = j.id)`,
  );

  return {
    status: 200,
    json: {
      mode: 'sandbox',
      notice: SANDBOX_NOTICE,
      build: app.build,
      schemaVersion: app.schemaVersion,
      readAt: ctx.now.toISOString(),
      storage: 'SQLite. Amounts are integer microdollars. The events table is append-only: triggers abort any update or delete.',
      scope: 'Every job stored by this deployment. Sandbox jobs run on simulated prices and in-process test doubles.',
      jobs: jobs.rows.map((row) => ({ mode: row.mode, count: count(row.n), limitMicros: micros(row.limits) })),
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
  'GET /api/sandbox/ledger': 'Totals read from the ledger tables of this deployment: jobs, operations by state, journal size and two invariant counts.',
  'GET /api/sandbox/scenario': 'The steps and quoted prices the sandbox job will try.',
  'GET /api/sandbox/session': 'Opens an anonymous sandbox session. Sets a cookie and returns a CSRF token.',
  'POST /api/sandbox/jobs': 'Runs the scenario under a limit. Needs the session cookie, X-CSRF-Token and Idempotency-Key.',
  'GET /api/sandbox/jobs/:jobId': 'The result of one sandbox run. Only for the session that made it.',
  'GET /api/sandbox/jobs/:jobId/statement': 'The ledger statement of one sandbox run, as JSON or CSV. Only for the session that made it.',
};

const ACCESS: [RegExp, string][] = [
  [/^\/v1\//, 'A workspace token. This deployment issues none, so these answer 401 here. They are for a self-hosted install.'],
  [/^\/api\/sandbox\/(jobs|reviews)/, 'The sandbox session cookie.'],
  [/./, 'Open.'],
];

function index(app: AppState, routes: () => Route[]): Reply {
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
      mode: 'sandbox',
      notice: SANDBOX_NOTICE,
      build: app.build,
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
    route('GET', '/api/sandbox/ledger', (ctx) => ledger(app, ctx)),
  ];
}
