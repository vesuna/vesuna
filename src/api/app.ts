import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import CASE_LIST from '../../evidence/cases.json' with { type: 'json' };
import MANIFEST from '../../release-manifest.json' with { type: 'json' };
import type { Registry } from '../adapters/registry.ts';
import { LedgerError } from '../core/errors.ts';
import { toJson } from '../core/export.ts';
import type { Db } from '../ledger/db.ts';
import { type CaseDefinition, evaluateProof } from '../proof.ts';
import { exampleRoutes } from './example.ts';
import { type Context, clientAddress, HttpError, RateLimiter, type Reply, type Route, route } from './http.ts';
import { LIVE_RUN_SUMMARY, publicRoutes } from './public.ts';
import { reviewRoutes } from './review.ts';
import { type Files, staticRoutes, wantsHtml } from './static.ts';
import { v1Routes } from './v1.ts';
import { walletRoutes } from './wallet.ts';
import { workspaceRoutes } from './workspaces.ts';

export interface Limits {
  sessionTtlMs: number;
  sessionsPerMinute: number;
  exampleRequestsPerMinute: number;
  exampleRunsPerSession: number;
  exampleMaxLimitMicros: bigint;
  v1RequestsPerMinute: number;
  /** New workspaces one address may create in an hour. */
  workspacesPerHourPerAddress: number;
  /** New workspaces accepted in any 24 hours, from everyone together. */
  workspacesPerDay: number;
}

const DEFAULT_LIMITS: Limits = {
  sessionTtlMs: 2 * 60 * 60_000,
  sessionsPerMinute: 20,
  exampleRequestsPerMinute: 60,
  exampleRunsPerSession: 50,
  exampleMaxLimitMicros: 10_000_000n,
  v1RequestsPerMinute: 240,
  workspacesPerHourPerAddress: 5,
  workspacesPerDay: 500,
};

export interface RequestLogEntry {
  requestId: string;
  method: string;
  /** Route template, not the raw path, so identifiers and query strings stay out of the log line. */
  route: string;
  status: number;
  durationMs: number;
  [field: string]: unknown;
}

export interface AppOptions {
  readHolderBalance?: (address: string) => Promise<bigint>;
  providerSnapshot?: () => Promise<import('../provider-costs.ts').Snapshot | undefined>;
  db: Db;
  registry: Registry;
  build: string;
  schemaVersion: number;
  clock?: () => Date;
  log?: (entry: RequestLogEntry) => void;
  secureCookies?: boolean;
  allowedOrigins?: string[];
  /** Pages and assets. */
  files: Files;
  /** Text of the file written by the evidence run, or null when there is none. Without it the proof route reports that checks are pending. */
  readEvidence?: () => Promise<string | null>;
  /** Build of the tree as it is right now. Pages are read per request, so the proof must not use a startup value. */
  currentBuild?: () => string;
  /** Public address of this deployment, scheme and host only. Link previews need absolute addresses; without it the pages use paths. */
  publicOrigin?: string;
  /** Number of reverse proxies in front of this process that append to X-Forwarded-For. Zero means none. */
  trustedProxyHops?: number;
  /** Lets anyone create a workspace over HTTP. Off unless the deployment asks for it; a self-hosted server uses the admin command. */
  selfServe?: boolean;
  limits?: Partial<Limits>;
}

export interface AppState extends Omit<AppOptions, 'limits' | 'clock' | 'log'> {
  limits: Limits;
  limiter: RateLimiter;
}

const CASES = CASE_LIST as CaseDefinition[];

const COMMON_LIMITATIONS = [
  'The limit covers requests routed through this service. Calls made with a separate provider key are outside it.',
  'Local-only processing is not available. Jobs under a local-only policy are blocked.',
  'Request rate limits are kept in memory and reset when the service restarts. The sign-up caps are stored and outlast a restart.',
];

/** What the status route says about providers. It follows the registry, so it cannot claim more than is switched on. */
function statusLimitations(live: boolean, selfServe: boolean): string[] {
  const workspaces = selfServe
    ? [
        'Workspaces are open to anyone. A workspace is its two tokens: there is no email and no password. If both tokens are lost, it can be reopened only by a wallet its owner linked beforehand.',
        'Wallet sign-in accepts plain account signatures only. Contract accounts (smart wallets) cannot sign in, and the server never asks a wallet for a transaction.',
        'On a caller-reported job your own code calls the provider and reports the charge. This server does not contact the provider and does not check the charge against an invoice.',
        'A hold that is never reported stays held until it is settled or released.',
        'Deleting a workspace is final and removes its jobs, journal and tokens. A record of the deletion with row counts is kept.',
      ]
    : [];
  const providers = live
    ? [
        'A live provider is enabled for workspace jobs under a live policy. The public example pages never use it.',
        'Live charges are computed from reported usage and a configured price table. They are not checked against an invoice.',
        'A live request whose reply is lost stays on hold. The provider offers no lookup for a single request.',
      ]
    : [
        selfServe
          ? 'The public example pages run on simulated prices, and every provider there is an in-process test double.'
          : 'Every price is simulated and every provider is an in-process test double.',
        'No live provider integration has been tested.',
      ];
  return [...workspaces, ...providers, ...COMMON_LIMITATIONS];
}

const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'cross-origin-resource-policy': 'same-origin',
};

/** Where the example routes lived before they were renamed. Answered with a redirect and listed nowhere. */
const FORMER_EXAMPLE_PATH = /^\/api\/sandbox(\/.*)$/;

const REPOSITORY = 'https://github.com/vesuna/vesuna';

const LEDGER_STATUS = { validation: 400, conflict: 409, not_found: 404, forbidden: 403 } as const;

function failure(error: unknown): { reply: Reply; unexpected: boolean } {
  if (error instanceof HttpError) {
    return { reply: { status: error.status, json: { error: { code: error.code, message: error.message } }, headers: error.headers }, unexpected: false };
  }
  if (error instanceof LedgerError) {
    // Ledger messages are written for callers and never include stored data.
    return { reply: { status: LEDGER_STATUS[error.kind], json: { error: { code: error.reason, message: error.message } } }, unexpected: false };
  }
  return { reply: { status: 500, json: { error: { code: 'internal_error', message: 'Something went wrong on the server.' } } }, unexpected: true };
}

export function createApp(options: AppOptions): (req: IncomingMessage, res: ServerResponse) => void {
  const { limits, clock = () => new Date(), log = () => {}, ...rest } = options;
  const app: AppState = { ...rest, limits: { ...DEFAULT_LIMITS, ...limits }, limiter: new RateLimiter() };

  const status = async (ctx: Context): Promise<Reply> => {
    if (wantsHtml(ctx.req)) return pages.status();
    const live = [...app.registry.values()].some((p) => p.kind === 'live');
    const database = await app.db.query('SELECT 1').then(
      () => 'ok',
      () => 'unavailable',
    );
    return {
      status: database === 'ok' ? 200 : 503,
      json: {
        mode: app.selfServe ? 'workspaces-and-examples' : live ? 'simulated-and-live' : 'simulated',
        build: app.build,
        schemaVersion: app.schemaVersion,
        checkedAt: ctx.now.toISOString(),
        database,
        capabilities: MANIFEST.capabilities,
        testedLiveIntegrations: [],
        recordedLiveRuns: [LIVE_RUN_SUMMARY],
        providers: [...app.registry].filter(([, p]) => !p.unlisted).map(([name, p]) => ({ name, kind: p.kind })),
        workspaces: { signUp: app.selfServe ? 'open' : 'admin-command', callerReportedJobs: true, walletSignIn: app.selfServe === true },
        limitations: statusLimitations(live, app.selfServe === true),
      },
      headers: { 'cache-control': 'no-store', vary: 'accept' },
    };
  };

  const proof = async (): Promise<Reply> => {
    const raw = (await app.readEvidence?.()) ?? null;
    const checks = evaluateProof(raw, app.currentBuild?.() ?? app.build, CASES);
    // Kept apart from the checks: the live run was made once on another machine and says nothing about this build.
    // Addresses a reader can open to compare this answer with the commit and its CI run. Present only for a full commit id.
    const commit = checks.evidence?.commit;
    const source =
      commit && /^[0-9a-f]{40}$/.test(commit)
        ? { repository: REPOSITORY, commit: `${REPOSITORY}/commit/${commit}`, checks: `${REPOSITORY}/commit/${commit}/checks` }
        : null;
    return { status: 200, json: { ...checks, source, recordedLiveRun: LIVE_RUN_SUMMARY }, headers: { 'cache-control': 'no-store' } };
  };

  const pages = staticRoutes(app.files, app.publicOrigin);
  const routes: Route[] = [
    ...pages.routes,
    ...exampleRoutes(app),
    ...reviewRoutes(app),
    ...v1Routes(app),
    ...workspaceRoutes(app),
    ...walletRoutes(app),
    ...publicRoutes(app, () => routes),
    route('GET', '/status', status),
    route('GET', '/api/proof', proof),
  ];

  return (req, res) => {
    const started = performance.now();
    const requestId = randomUUID();
    const notes: Record<string, unknown> = {};
    let template = 'unmatched';

    const send = (reply: Reply) => {
      const body = reply.bytes ?? reply.text ?? toJson(reply.json ?? {});
      res.writeHead(reply.status, {
        ...SECURITY_HEADERS,
        'cache-control': 'no-store',
        'content-type': reply.contentType ?? 'application/json; charset=utf-8',
        'x-request-id': requestId,
        ...reply.headers,
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      log({ requestId, method: req.method ?? '', route: template, status: reply.status, durationMs: Math.round(performance.now() - started), ...notes });
    };

    const run = async (): Promise<Reply> => {
      let url: URL;
      try {
        url = new URL(req.url ?? '/', 'http://local');
      } catch {
        throw new HttpError(400, 'bad_request', 'The request target is not a valid URL.');
      }
      const moved = FORMER_EXAMPLE_PATH.exec(url.pathname);
      if (moved) {
        template = '/api/example (former path)';
        // 308 keeps the method and body, so a client written against the former path still works.
        return { status: 308, json: { moved: `/api/example${moved[1]}` }, headers: { location: `/api/example${moved[1]}${url.search}` } };
      }
      const onPath = routes.filter((r) => r.pattern.test(url.pathname));
      if (onPath.length === 0) throw new HttpError(404, 'not_found', 'No such route.');
      // HEAD is answered for pages and the status only. Some GET routes here create a session, and a probe must not.
      const probe = req.method === 'HEAD';
      const matched = onPath.find((r) => (probe ? r.method === 'GET' && (pages.routes.includes(r) || r.template === '/status') : r.method === req.method));
      if (!matched) throw new HttpError(405, 'method_not_allowed', 'Method not allowed.', { allow: onPath.map((r) => r.method).join(', ') });
      template = matched.template;
      const params = { ...matched.pattern.exec(url.pathname)!.groups };
      return matched.handler({
        req,
        url,
        params,
        now: clock(),
        ip: clientAddress(req, app.trustedProxyHops ?? 0),
        note: (fields) => Object.assign(notes, fields),
      });
    };

    run().then(send, (error) => {
      const { reply, unexpected } = failure(error);
      if (unexpected) notes.error = error instanceof Error ? error.name : 'unknown';
      else notes.code = (reply.json as { error: { code: string } }).error.code;
      send(reply);
    });
  };
}
