// Rollback rehearsal in the local Workers runtime: node scripts/rollback-rehearsal.ts [--from <released commit>]
// One Durable Object database is served by the released commit, then by this tree, then by the released commit
// again, then by this tree again. It checks that each version can read and extend what the other wrote.
// Nothing is deployed and no account is used. It does not run the platform's own rollback command.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { from: { type: 'string', default: '7a3b9292db15' } } });
const root = fileURLToPath(new URL('../', import.meta.url));
const wrangler = join(root, 'node_modules/.bin/wrangler');
const work = mkdtempSync(join(tmpdir(), 'vesuna-rollback-'));
const state = join(work, 'state');
const released = join(work, 'released');
const PORT = 8796;
const base = `http://127.0.0.1:${PORT}`;

const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
const releasedId = git('rev-parse', '--short=12', values.from).toString().trim();
const currentId = execFileSync(process.execPath, ['scripts/cloudflare-build.ts'], { cwd: root }).toString().trim();

// The released tree, without touching this checkout: its files from Git, this checkout's installed packages.
mkdirSync(released);
const archive = join(work, 'released.tar');
git('archive', '-o', archive, releasedId);
execFileSync('tar', ['-x', '-f', archive, '-C', released]);
symlinkSync(join(root, 'node_modules'), join(released, 'node_modules'));
cpSync(join(released, 'web'), join(released, 'dist/cloudflare/assets'), { recursive: true });

const failures: string[] = [];
const expect = (what: string, actual: unknown, wanted: unknown) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}: ${JSON.stringify(actual)}`);
  if (!ok) failures.push(`${what}: got ${JSON.stringify(actual)}, wanted ${JSON.stringify(wanted)}`);
};
const observe = (what: string, value: unknown) => console.log(`note ${what}: ${JSON.stringify(value)}`);

let running: ChildProcess | null = null;
async function stop(): Promise<void> {
  const child = running;
  running = null;
  if (!child || child.exitCode !== null) return;
  const gone = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await gone;
}

async function serve(cwd: string, build: string): Promise<void> {
  await stop();
  const local = `127.0.0.1:${PORT}`;
  const args = [
    'dev',
    '--port',
    String(PORT),
    '--ip',
    '127.0.0.1',
    '--persist-to',
    state,
    '--var',
    `BUILD_ID:${build}`,
    '--var',
    `PUBLIC_ORIGIN:http://${local}`,
  ];
  const child = spawn(wrangler, [...args, '--var', 'SIGNUPS_PER_HOUR_PER_ADDRESS:1000', '--local-upstream', local], {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' },
  });
  running = child;
  let output = '';
  child.stdout?.on('data', (chunk) => (output += chunk));
  child.stderr?.on('data', (chunk) => (output += chunk));
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`The local runtime stopped early.\n${output}`);
    if (output.includes('Ready on')) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`The local runtime did not start within 60 s.\n${output}`);
}

// biome-ignore lint/suspicious/noExplicitAny: this script reads arbitrary response fields.
type Body = any;
async function call(method: string, path: string, token: string | null, body?: unknown, key?: string): Promise<{ status: number; body: Body }> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  if (key) headers['idempotency-key'] = key;
  const response = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  try {
    return { status: response.status, body: JSON.parse(text) };
  } catch {
    return { status: response.status, body: null };
  }
}
const key = () => `rehearsal-${crypto.randomUUID()}`;
const flow = (cwd: string): boolean => {
  try {
    execFileSync(process.execPath, ['scripts/workspace-check.ts', base], { cwd, stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
};

/** The parts of a statement that must read the same under either version. The build and the read time differ by design. */
const money = (statement: Body) => ({
  limitMicros: statement?.limitMicros,
  totals: statement?.totals,
  incidents: statement?.incidents,
  operations: statement?.operations?.map((line: Body) => [line.operationId, line.state, line.confirmedMicros, line.heldMicros, line.releasedMicros]),
});

try {
  console.log(`Released ${releasedId}, this tree ${currentId}. Database kept in ${state}\n`);

  console.log(`1. Released code ${releasedId} on a new database`);
  await serve(released, releasedId);
  expect('schema version', (await call('GET', '/status', null)).body?.schemaVersion, 1);
  const team = (await call('POST', '/v1/workspaces', null, { name: 'Rollback rehearsal' })).body;
  const owner: string = team.tokens.owner;
  const operator: string = team.tokens.operator;
  const job = async (limitMicros: string): Promise<string> =>
    (await call('POST', '/v1/jobs', operator, { policyId: 'caller-reported', clientRef: 'rehearsal', limitMicros })).body.jobId;
  const reserve = (jobId: string, maxMicros: string) =>
    call('POST', `/v1/jobs/${jobId}/reservations`, operator, { label: 'Rehearsal request', provider: 'example-model', maxMicros }, key());
  const settle = (jobId: string, operationId: string, chargedMicros: string) =>
    call('POST', `/v1/jobs/${jobId}/operations/${operationId}/settlement`, operator, { chargedMicros });
  const statement = async (jobId: string) => (await call('GET', `/v1/jobs/${jobId}/statement`, operator)).body;

  const steady = await job('500000');
  await settle(steady, (await reserve(steady, '200000')).body.operationId, '180000');
  const openHold = (await reserve(steady, '100000')).body.operationId;
  const frozen = await job('500000');
  await settle(frozen, (await reserve(frozen, '100000')).body.operationId, '130000');
  expect('a job frozen under the released code', (await statement(frozen)).status, 'frozen');
  const before = { steady: money(await statement(steady)), frozen: money(await statement(frozen)) };
  expect('workspace flow, released code', flow(released), true);

  console.log(`\n2. Upgrade: this tree ${currentId} on the same database`);
  await serve(root, currentId);
  const upgraded = (await call('GET', '/status', null)).body;
  expect('schema version', upgraded?.schemaVersion, 2);
  expect('database', upgraded?.database, 'ok');
  expect('statement of the steady job reads the same', money(await statement(steady)), before.steady);
  expect('statement of the frozen job reads the same', money(await statement(frozen)), before.frozen);
  expect('the hold made before the upgrade settles', (await settle(steady, openHold, '90000')).body?.state, 'settled');
  const resumed = await call('POST', `/v1/jobs/${frozen}/resume`, owner, { acknowledgedIncidents: 1 });
  expect('the job frozen before the upgrade is reopened by its owner', [resumed.status, resumed.body?.applied], [200, true]);
  expect('reopened job takes a request', (await reserve(frozen, '50000')).body?.decision, 'allowed');
  const doomed = (await call('POST', '/v1/workspaces', null, { name: 'Rollback rehearsal, deleted' })).body;
  expect(
    'a workspace is deleted under this tree',
    (await call('POST', '/v1/workspace/deletion', doomed.tokens.owner, { confirmWorkspaceId: doomed.workspaceId })).status,
    200,
  );
  expect('workspace flow, this tree', flow(root), true);
  const after = { steady: money(await statement(steady)), frozen: money(await statement(frozen)) };

  console.log(`\n3. Rollback: released code ${releasedId} on the database this tree wrote to`);
  await serve(released, releasedId);
  const rolledBack = (await call('GET', '/status', null)).body;
  expect('database', rolledBack?.database, 'ok');
  observe('schema version the released code reports', rolledBack?.schemaVersion);
  expect('statement of the steady job reads the same', money(await statement(steady)), after.steady);
  expect('money on the reopened job reads the same', money(await statement(frozen)), after.frozen);
  const listed = (await call('GET', '/v1/jobs', operator)).body?.jobs?.find((row: Body) => row.jobId === frozen);
  expect('the reopened job is open in the job list', listed?.status, 'open');
  // The released code does not know the reopening entry in the journal, so its statement still says frozen.
  observe('status on the released statement of the reopened job', (await statement(frozen)).status);
  expect('the reopened job still takes a request', (await reserve(frozen, '10000')).body?.decision, 'allowed');
  expect('the deleted workspace stays deleted', (await call('GET', '/v1/workspace', doomed.tokens.owner)).status, 401);
  expect('workspace flow, released code after rollback', flow(released), true);

  console.log(`\n4. Roll forward: this tree ${currentId} again`);
  await serve(root, currentId);
  expect('schema version', (await call('GET', '/status', null)).body?.schemaVersion, 2);
  const final = await statement(frozen);
  expect('reopened job on this tree', [final.status, final.incidentsAwaitingReview, final.incidents.length], ['open', 0, 1]);
  expect('charge above the hold is still recorded in full', final.operations[0].confirmedMicros, '130000');
  expect('workspace flow, this tree after roll forward', flow(root), true);
  // Two holds were left open on purpose, so this also shows the deletion rule on data both versions wrote.
  expect(
    'deletion is refused while holds are open',
    (await call('POST', '/v1/workspace/deletion', owner, { confirmWorkspaceId: team.workspaceId })).status,
    409,
  );
} catch (error) {
  failures.push(String(error instanceof Error ? error.message : error));
} finally {
  await stop();
  rmSync(work, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('\nAll rollback rehearsal checks passed.');
