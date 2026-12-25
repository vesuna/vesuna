import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { exampleRegistry, registerLiveProvider } from '../adapters/registry.ts';
import { ConfigError, type LimitOverrides, readLimits, readLiveConfig } from '../config.ts';
import { connect } from '../ledger/node-db.ts';
import { retentionSchedule } from '../ledger/retention.ts';
import { reconcileOnce } from '../worker/reconciler.ts';
import { createApp } from './app.ts';
import { purgeExpiredExamples } from './example.ts';
import { evidenceFile, webFiles } from './node-files.ts';
import { purgeWalletRecords } from './wallet.ts';
import { purgeSignupRecords } from './workspaces.ts';

/** A tree with uncommitted changes is not the commit it sits on, so it gets a name no evidence file can match. */
function buildId(): string {
  // A container image has no Git checkout. Its build is stamped at image build time.
  if (process.env.BUILD_ID) return process.env.BUILD_ID;
  const git = (...args: string[]) =>
    execFileSync('git', args, { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  try {
    const commit = git('rev-parse', '--short=12', 'HEAD');
    return git('status', '--porcelain') ? `${commit}-modified` : commit;
  } catch {
    return 'uncommitted';
  }
}

const databasePath = process.env.DATABASE_PATH;
if (!databasePath) {
  console.error('DATABASE_PATH is not set. Use "npm run dev", which keeps a throwaway database in memory, or point it at a file.');
  process.exit(2);
}

const { db, schemaVersion } = connect(databasePath);
const registry = exampleRegistry();
let limits: LimitOverrides = {};
try {
  limits = readLimits(process.env);
  const live = readLiveConfig(process.env);
  if (live) {
    registerLiveProvider(registry, db, live);
    // The key itself is never logged. This line exists so an operator can see that real charges are possible.
    console.log(
      JSON.stringify({
        liveProvider: live.provider,
        model: live.model,
        spendCapMicros: live.spendCapMicros.toString(),
        pricesCheckedOn: live.prices.checkedOn,
      }),
    );
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(error.message);
  process.exit(2);
}
const port = Number(process.env.PORT ?? 8787);
const trustedProxyHops = Number(process.env.TRUSTED_PROXY_HOPS ?? 0);
if (!Number.isInteger(trustedProxyHops) || trustedProxyHops < 0 || trustedProxyHops > 5) {
  console.error('TRUSTED_PROXY_HOPS must be a whole number from 0 to 5.');
  process.exit(2);
}
// Loopback unless told otherwise. Binding wider is a deployment decision, not a default.
const host = process.env.HOST ?? '127.0.0.1';

const server = createServer(
  createApp({
    db,
    registry,
    build: buildId(),
    schemaVersion,
    secureCookies: process.env.SECURE_COOKIES === '1',
    selfServe: process.env.SELF_SERVE === 'on',
    currentBuild: buildId,
    publicOrigin: process.env.PUBLIC_ORIGIN,
    // With a public address configured, state-changing calls are accepted from that origin only.
    allowedOrigins: process.env.PUBLIC_ORIGIN ? [process.env.PUBLIC_ORIGIN.replace(/\/$/, '')] : undefined,
    trustedProxyHops,
    limits,
    files: webFiles,
    readEvidence: evidenceFile(process.env.EVIDENCE_PATH ?? fileURLToPath(new URL('../../artifacts/evidence/latest.json', import.meta.url))),
    log: (entry) => console.log(JSON.stringify(entry)),
  }),
);
server.requestTimeout = 15_000;
server.headersTimeout = 10_000;

const retention = retentionSchedule(db, (entry) => console.log(JSON.stringify(entry)));
const housekeeping = setInterval(() => {
  Promise.all([reconcileOnce(db, registry), purgeExpiredExamples({ db }), purgeSignupRecords({ db }), purgeWalletRecords({ db }), retention()]).catch((error) =>
    console.error(JSON.stringify({ housekeeping: 'failed', error: String(error?.name) })),
  );
}, 30_000);

server.listen(port, host, () =>
  console.log(
    JSON.stringify({ listening: `http://${host}:${port}`, mode: [...registry.values()].some((p) => p.kind === 'live') ? 'simulated-and-live' : 'simulated' }),
  ),
);

const shutdown = () => {
  clearInterval(housekeeping);
  server.close(() => db.end());
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
