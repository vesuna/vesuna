import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { connect, migrate } from '../src/ledger/db.ts';

// Starts a throwaway Postgres on a free local port, applies migrations, runs the given command with
// DATABASE_URL set, then deletes the data directory. With --hold it stays up until interrupted.

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('No port.'))));
    });
  });
}

const args = process.argv.slice(2);
const hold = args[0] === '--hold';
if (!hold && args.length === 0) {
  console.error('Usage: node scripts/with-db.ts <command> [args...]  or  node scripts/with-db.ts --hold');
  process.exit(2);
}

const dir = await mkdtemp(join(tmpdir(), 'job-budget-db-'));
const port = await freePort();
// The database lives for one command, so its password is made up each time and never written down.
const databasePassword = randomBytes(18).toString('hex');
const server = new EmbeddedPostgres({
  databaseDir: join(dir, 'data'),
  user: 'postgres',
  password: databasePassword,
  port,
  persistent: false,
  onLog: () => {},
  onError: () => {},
});

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await server.stop().catch(() => {});
  await rm(dir, { recursive: true, force: true });
}

let code = 1;
try {
  await server.initialise();
  await server.start();
  await server.createDatabase('job_budget');
  const databaseUrl = `postgres://postgres:${databasePassword}@127.0.0.1:${port}/job_budget`;
  const db = connect(databaseUrl, 1);
  await migrate(db);
  await db.end();

  if (hold) {
    console.log(`DATABASE_URL=${databaseUrl}`);
    console.log('Disposable database is running. Press Ctrl+C to stop and delete it.');
    await new Promise<void>((resolve) => {
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    });
    code = 0;
  } else {
    const child = spawn(args[0]!, args.slice(1), { stdio: 'inherit', env: { ...process.env, DATABASE_URL: databaseUrl } });
    code = await new Promise<number>((resolve) => {
      child.once('error', () => resolve(1));
      child.once('exit', (exitCode) => resolve(exitCode ?? 1));
    });
  }
} finally {
  await stop();
}
// Not process.exit: the database library's shutdown hook is asynchronous and must be allowed to finish.
process.exitCode = code;
