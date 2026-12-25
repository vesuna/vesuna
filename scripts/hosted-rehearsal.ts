// Rollback rehearsal against an isolated deployment, one phase per run:
//   node scripts/hosted-rehearsal.ts <address> <seed|upgraded|rolled-back|forward> --state <file> --isolated-host <host>
// Deploy the released build, run `seed`. Deploy the candidate, run `upgraded`. Roll the platform back, run
// `rolled-back`. Deploy the candidate again, run `forward`. The state file carries the workspace tokens between
// phases, so keep it outside the repository and delete it afterwards. It never runs against the public address.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { state: { type: 'string' }, 'isolated-host': { type: 'string' } },
});
const PHASES = ['seed', 'upgraded', 'rolled-back', 'forward'] as const;
type Phase = (typeof PHASES)[number];
const phase = positionals[1] as Phase;
let target: URL;
try {
  target = new URL(positionals[0] ?? '');
} catch {
  console.error('Usage: node scripts/hosted-rehearsal.ts <address> <seed|upgraded|rolled-back|forward> --state <file> --isolated-host <host>');
  process.exit(2);
}
if (!PHASES.includes(phase) || !values.state) {
  console.error('Give a phase (seed, upgraded, rolled-back, forward) and --state <file>.');
  process.exit(2);
}
if (target.hostname === 'vesuna.app' || target.hostname === 'www.vesuna.app') {
  console.error('Refused: this is the public address. The rehearsal runs against an isolated deployment only.');
  process.exit(2);
}
if (values['isolated-host'] !== target.hostname) {
  console.error(`Refused: pass --isolated-host ${target.hostname} to confirm it is an isolated environment.`);
  process.exit(2);
}
const base = target.origin;
const root = fileURLToPath(new URL('../', import.meta.url));

const failures: string[] = [];
const expect = (what: string, actual: unknown, wanted: unknown) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}: ${JSON.stringify(actual)}`);
  if (!ok) failures.push(`${what}: got ${JSON.stringify(actual)}, wanted ${JSON.stringify(wanted)}`);
};
const observe = (what: string, value: unknown) => console.log(`note ${what}: ${JSON.stringify(value)}`);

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
/** The workspace check that ships with the version being served, so each version is judged by its own script. */
const flow = (): boolean => {
  try {
    execFileSync(process.execPath, ['scripts/workspace-check.ts', base], { cwd: root, stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
};
/**
 * The parts of a statement that must read the same under either version. A hold left open for two minutes on a
 * provider name the server knows is relabelled `unknown` by housekeeping, with the same amount, so both count as held.
 */
const line = (row: Body) => [row.operationId, row.state === 'unknown' ? 'held' : row.state, row.confirmedMicros, row.heldMicros, row.releasedMicros];
const money = (statement: Body) => ({
  limitMicros: statement?.limitMicros,
  totals: statement?.totals,
  incidents: statement?.incidents,
  operations: statement?.operations?.map(line),
});
/** The same comparison after later phases added holds of their own: only the lines that existed then, and the money already confirmed. */
const settledPart = (statement: Body, then: Body) => {
  const known = new Set((then?.operations ?? []).map((row: Body) => row[0]));
  const rows = (statement?.operations ?? []).map((row: Body) => (Array.isArray(row) ? row : line(row)));
  return {
    limitMicros: statement?.limitMicros,
    confirmedMicros: statement?.totals?.confirmedMicros,
    incidents: statement?.incidents,
    operations: rows.filter((row: Body) => known.has(row[0])),
  };
};

type State = {
  owner: string;
  operator: string;
  workspaceId: string;
  steady: string;
  frozen: string;
  openHold: string;
  doomedOwner?: string;
  money: { steady: Body; frozen: Body };
};
const load = (): State => JSON.parse(readFileSync(values.state as string, 'utf8'));
const save = (state: State) => writeFileSync(values.state as string, JSON.stringify(state), { mode: 0o600 });

const status = (await call('GET', '/status', null)).body;
console.log(`Phase ${phase}. Build ${status?.build}, schema version ${status?.schemaVersion}, database ${status?.database}\n`);
expect('database', status?.database, 'ok');

const reserve = (operator: string, jobId: string, maxMicros: string) =>
  call('POST', `/v1/jobs/${jobId}/reservations`, operator, { label: 'Rehearsal request', provider: 'example-model', maxMicros }, key());
const settle = (operator: string, jobId: string, operationId: string, chargedMicros: string) =>
  call('POST', `/v1/jobs/${jobId}/operations/${operationId}/settlement`, operator, { chargedMicros });
const statement = async (operator: string, jobId: string) => (await call('GET', `/v1/jobs/${jobId}/statement`, operator)).body;

if (phase === 'seed') {
  const team = (await call('POST', '/v1/workspaces', null, { name: 'Rollback rehearsal' })).body;
  const { owner, operator } = team.tokens;
  const job = async (limitMicros: string): Promise<string> =>
    (await call('POST', '/v1/jobs', operator, { policyId: 'caller-reported', clientRef: 'rehearsal', limitMicros })).body.jobId;
  const steady = await job('500000');
  await settle(operator, steady, (await reserve(operator, steady, '200000')).body.operationId, '180000');
  const openHold = (await reserve(operator, steady, '100000')).body.operationId;
  const frozen = await job('500000');
  await settle(operator, frozen, (await reserve(operator, frozen, '100000')).body.operationId, '130000');
  expect('a job frozen under the released code', (await statement(operator, frozen)).status, 'frozen');
  save({
    owner,
    operator,
    workspaceId: team.workspaceId,
    steady,
    frozen,
    openHold,
    money: { steady: money(await statement(operator, steady)), frozen: money(await statement(operator, frozen)) },
  });
  expect('workspace flow', flow(), true);
}

if (phase === 'upgraded') {
  const state = load();
  expect('statement of the steady job reads the same', money(await statement(state.operator, state.steady)), state.money.steady);
  expect('statement of the frozen job reads the same', money(await statement(state.operator, state.frozen)), state.money.frozen);
  expect('the hold made before the upgrade settles', (await settle(state.operator, state.steady, state.openHold, '90000')).body?.state, 'settled');
  const resumed = await call('POST', `/v1/jobs/${state.frozen}/resume`, state.owner, { acknowledgedIncidents: 1 });
  expect('the job frozen before the upgrade is reopened by its owner', [resumed.status, resumed.body?.applied], [200, true]);
  expect('reopened job takes a request', (await reserve(state.operator, state.frozen, '50000')).body?.decision, 'allowed');
  const doomed = (await call('POST', '/v1/workspaces', null, { name: 'Rollback rehearsal, deleted' })).body;
  expect('a workspace is deleted', (await call('POST', '/v1/workspace/deletion', doomed.tokens.owner, { confirmWorkspaceId: doomed.workspaceId })).status, 200);
  expect('workspace flow', flow(), true);
  save({
    ...state,
    doomedOwner: doomed.tokens.owner,
    money: { steady: money(await statement(state.operator, state.steady)), frozen: money(await statement(state.operator, state.frozen)) },
  });
}

if (phase === 'rolled-back') {
  const state = load();
  expect(
    'statement of the steady job reads the same',
    settledPart(await statement(state.operator, state.steady), state.money.steady),
    settledPart(state.money.steady, state.money.steady),
  );
  expect(
    'money on the reopened job reads the same',
    settledPart(await statement(state.operator, state.frozen), state.money.frozen),
    settledPart(state.money.frozen, state.money.frozen),
  );
  const listed = (await call('GET', '/v1/jobs', state.operator)).body?.jobs?.find((row: Body) => row.jobId === state.frozen);
  expect('the reopened job is open in the job list', listed?.status, 'open');
  observe('status on the released statement of the reopened job', (await statement(state.operator, state.frozen)).status);
  expect('the reopened job still takes a request', (await reserve(state.operator, state.frozen, '10000')).body?.decision, 'allowed');
  expect('the deleted workspace stays deleted', (await call('GET', '/v1/workspace', state.doomedOwner ?? '')).status, 401);
  expect('workspace flow', flow(), true);
}

if (phase === 'forward') {
  const state = load();
  const final = await statement(state.operator, state.frozen);
  expect('reopened job', [final.status, final.incidentsAwaitingReview, final.incidents.length], ['open', 0, 1]);
  expect('charge above the hold is still recorded in full', final.operations[0].confirmedMicros, '130000');
  expect('workspace flow', flow(), true);
  expect(
    'deletion is refused while holds are open',
    (await call('POST', '/v1/workspace/deletion', state.owner, { confirmWorkspaceId: state.workspaceId })).status,
    409,
  );
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`\nAll ${phase} checks passed.`);
