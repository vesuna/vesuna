import { DurableObject } from 'cloudflare:workers';
import { exampleRegistry, registerLiveProvider } from '../adapters/registry.ts';
import { createApp } from '../api/app.ts';
import { purgeExpiredExamples } from '../api/example.ts';
import type { Files } from '../api/static.ts';
import { purgeWalletRecords } from '../api/wallet.ts';
import { purgeSignupRecords } from '../api/workspaces.ts';
import { readLimits, readLiveConfig } from '../config.ts';
import { draftKey, finalKey, selectInvoice } from '../invoice-state.ts';
import { applyMigrations, createDb, type Db } from '../ledger/db.ts';
import { retentionSchedule } from '../ledger/retention.ts';
import { reconcileOnce } from '../worker/reconciler.ts';
import { respond } from './bridge.ts';
import { forward } from './overload.ts';
import { recovery } from './recovery.ts';
import { storageDriver } from './storage.ts';

export interface Env {
  VESUNA_COSTS?: { get<T>(key: string, type: 'json'): Promise<T | null> };
  LEDGER: DurableNamespace;
  ASSETS: Fetcher;
  /** Commit this deployment was built from. Set by the deploy command. */
  BUILD_ID?: string;
  /** Public address, scheme and host only. */
  PUBLIC_ORIGIN?: string;
  /** "on" lets anyone open a workspace over HTTP. */
  SELF_SERVE?: string;
  /** Secret. While it is set, the operator can restore the database to an earlier point. See docs/rollback.md. */
  RECOVERY_KEY?: string;
  [name: string]: unknown;
}

const HOUSEKEEPING_MS = 30_000;
const ALARM_MS = 15 * 60_000;
const IDLE_ALARM_MS = 24 * 60 * 60_000;

/** Files uploaded with the deployment. Every request reaches the Worker first, so this is the only way to them. */
function assetFiles(assets: Fetcher): Files {
  return {
    async read(name) {
      const response = await assets.fetch(new Request(`https://assets.local/${name}`));
      if (!response.ok) throw new Error(`Asset ${name} is missing from the deployment.`);
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}

function strings(env: Env): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(env)) if (typeof value === 'string') out[name] = value;
  return out;
}

/**
 * The whole service lives in one Durable Object: the ledger database and the request handler that is its only user.
 * The object handles one event at a time and owns its SQLite database, which is what serializes balance decisions.
 * One object also means one region and one queue of requests, which is the capacity limit of this deployment.
 */
export class Ledger extends DurableObject<Env> {
  private readonly db: Db;
  private readonly registry = exampleRegistry();
  private readonly handler: ReturnType<typeof createApp>;
  private lastHousekeeping = 0;
  private readonly retention: () => Promise<void>;

  constructor(ctx: DurableState, env: Env) {
    super(ctx, env);
    const driver = storageDriver(ctx.storage);
    // Synchronous, so no request can be handled before the schema is in place.
    const schemaVersion = applyMigrations(driver);
    this.db = createDb(driver);

    // A half-configured live provider throws here and the object refuses every request, which is the intended failure.
    const live = readLiveConfig(strings(env));
    if (live) registerLiveProvider(this.registry, this.db, live);

    this.retention = retentionSchedule(this.db, (entry) => console.log(JSON.stringify(entry)));

    const build = env.BUILD_ID ?? 'unstamped';
    const files = assetFiles(env.ASSETS);
    this.handler = createApp({
      db: this.db,
      providerSnapshot: async () => {
        const store = env.VESUNA_COSTS;
        if (!store) return;
        try {
          const [snapshot, draft, final] = await Promise.all([
            store.get<import('../provider-costs.ts').Snapshot>('cloud-v1', 'json'),
            store.get<import('../provider-costs.ts').InvoiceRate>(draftKey, 'json').catch(() => null),
            store.get<import('../provider-costs.ts').InvoiceRate>(finalKey, 'json'),
          ]);
          return snapshot ? { ...snapshot, invoice: selectInvoice(draft, final) } : undefined;
        } catch {
          return undefined;
        }
      },
      registry: this.registry,
      files,
      build,
      schemaVersion,
      secureCookies: true,
      selfServe: env.SELF_SERVE === 'on',
      limits: readLimits(strings(env)),
      publicOrigin: env.PUBLIC_ORIGIN,
      allowedOrigins: env.PUBLIC_ORIGIN ? [env.PUBLIC_ORIGIN.replace(/\/$/, '')] : undefined,
      readEvidence: async () => {
        const response = await env.ASSETS.fetch(new Request('https://assets.local/_evidence/latest.json'));
        return response.ok ? response.text() : null;
      },
      log: (entry) => console.log(JSON.stringify(entry)),
    });
  }

  private async housekeeping(): Promise<void> {
    this.lastHousekeeping = Date.now();
    await Promise.all([
      reconcileOnce(this.db, this.registry),
      purgeExpiredExamples({ db: this.db }),
      purgeSignupRecords({ db: this.db }),
      purgeWalletRecords({ db: this.db }),
      this.retention(),
    ]).catch((error) => console.error(JSON.stringify({ housekeeping: 'failed', error: String(error?.name) })));
  }

  async fetch(request: Request): Promise<Response> {
    const restored = await recovery(request, this.ctx.storage, () => this.ctx.abort('point-in-time recovery'), this.env.RECOVERY_KEY);
    if (restored) return restored;
    if (Date.now() - this.lastHousekeeping > HOUSEKEEPING_MS) this.ctx.waitUntil(this.housekeeping());
    // Expired sessions, sign-up records and data past its retention time must go even when nobody visits, so one
    // later wake-up is always booked.
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
    // The platform sets this header itself and overwrites any value a client sends.
    return respond(this.handler, request, request.headers.get('cf-connecting-ip') ?? 'unknown');
  }

  async alarm(): Promise<void> {
    await this.housekeeping();
    const left = await this.db.query('SELECT 1 FROM sandbox_sessions UNION ALL SELECT 1 FROM signups LIMIT 1');
    // Short-lived records need a wake-up soon. Otherwise one a day is enough for the 30-day removals.
    await this.ctx.storage.setAlarm(Date.now() + (left.rowCount ? ALARM_MS : IDLE_ALARM_MS));
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    // The www name only forwards to the public address. It never reaches the ledger.
    const url = new URL(request.url);
    if (env.PUBLIC_ORIGIN && url.hostname === `www.${new URL(env.PUBLIC_ORIGIN).hostname}`) {
      return Promise.resolve(Response.redirect(`${env.PUBLIC_ORIGIN.replace(/\/$/, '')}${url.pathname}${url.search}`, 301));
    }
    return forward(() => env.LEDGER.getByName('main').fetch(request));
  },
};
