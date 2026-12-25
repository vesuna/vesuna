// Point-in-time recovery rehearsal against an isolated deployment that has RECOVERY_KEY set:
//   RECOVERY_KEY=... node scripts/recovery-rehearsal.ts <address> --isolated-host <host>
// It writes data, takes a bookmark, changes and deletes data, restores, and checks what came back. Then it restores
// by clock time, and finally undoes a restore. It never runs against the public address.
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { 'isolated-host': { type: 'string' } } });
const recoveryKey = process.env.RECOVERY_KEY ?? '';
let target: URL;
try {
  target = new URL(positionals[0] ?? '');
} catch {
  console.error('Usage: RECOVERY_KEY=... node scripts/recovery-rehearsal.ts <address> --isolated-host <host>');
  process.exit(2);
}
if (target.hostname === 'vesuna.app' || target.hostname === 'www.vesuna.app') {
  console.error('Refused: this is the public address. A restore rehearsal runs against an isolated deployment only.');
  process.exit(2);
}
if (values['isolated-host'] !== target.hostname || !recoveryKey) {
  console.error(`Refused: pass --isolated-host ${target.hostname} and set RECOVERY_KEY.`);
  process.exit(2);
}
const base = target.origin;

const failures: string[] = [];
const expect = (what: string, actual: unknown, wanted: unknown) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}: ${JSON.stringify(actual)}`);
  if (!ok) failures.push(`${what}: got ${JSON.stringify(actual)}, wanted ${JSON.stringify(wanted)}`);
};
const observe = (what: string, value: unknown) => console.log(`note ${what}: ${JSON.stringify(value)}`);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// biome-ignore lint/suspicious/noExplicitAny: this script reads arbitrary response fields.
type Body = any;
async function call(method: string, path: string, token: string | null, body?: unknown, key?: string): Promise<{ status: number; body: Body }> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  if (key) headers['idempotency-key'] = key;
  try {
    const response = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    try {
      return { status: response.status, body: JSON.parse(text) };
    } catch {
      return { status: response.status, body: null };
    }
  } catch {
    return { status: 0, body: null };
  }
}
const open = async (name: string) => (await call('POST', '/v1/workspaces', null, { name })).body;
const spend = async (operator: string, jobId: string, micros: string) => {
  const held = await call(
    'POST',
    `/v1/jobs/${jobId}/reservations`,
    operator,
    { label: 'Recovery request', provider: 'example-model', maxMicros: micros },
    `recovery-${crypto.randomUUID()}`,
  );
  return call('POST', `/v1/jobs/${jobId}/operations/${held.body.operationId}/settlement`, operator, { chargedMicros: micros });
};
const confirmed = async (operator: string, jobId: string) => (await call('GET', `/v1/jobs/${jobId}/statement`, operator)).body?.totals?.confirmedMicros;
const events = async () => (await call('GET', '/api/example/ledger', null)).body;

/** Asks for a restore, then waits until the service answers again. Returns the undo bookmark and what the wait looked like. */
async function restore(bookmark: string): Promise<string> {
  const started = performance.now();
  const asked = await call('POST', '/_recovery/restore', recoveryKey, { bookmark });
  expect('restore accepted', asked.status, 202);
  const seen = new Map<number, number>();
  // The object ends shortly after it answers. Poll until three answers in a row are healthy.
  let healthy = 0;
  await pause(300);
  while (healthy < 3 && performance.now() - started < 60_000) {
    const status = await call('GET', '/status', null);
    seen.set(status.status, (seen.get(status.status) ?? 0) + 1);
    healthy = status.status === 200 && status.body?.database === 'ok' ? healthy + 1 : 0;
    await pause(200);
  }
  observe('answers while waiting for the restore', Object.fromEntries(seen));
  observe('milliseconds from the restore call to three healthy answers', Math.round(performance.now() - started));
  return asked.body?.undoBookmark;
}

const status = (await call('GET', '/status', null)).body;
console.log(`Build ${status?.build}, schema version ${status?.schemaVersion}\n`);

console.log('1. Write data and take a bookmark');
const kept = await open('Recovery rehearsal, kept');
const doomed = await open('Recovery rehearsal, deleted later');
const jobId: string = (await call('POST', '/v1/jobs', kept.tokens.operator, { policyId: 'caller-reported', clientRef: 'recovery', limitMicros: '900000' })).body
  .jobId;
await spend(kept.tokens.operator, jobId, '180000');
expect('confirmed before the bookmark', await confirmed(kept.tokens.operator, jobId), '180000');
const first = (await call('GET', '/_recovery/bookmark', recoveryKey)).body;
observe('bookmark taken at', first?.at);

console.log('\n2. Change and delete data after the bookmark');
await spend(kept.tokens.operator, jobId, '50000');
expect('confirmed after a second charge', await confirmed(kept.tokens.operator, jobId), '230000');
expect('a workspace is deleted', (await call('POST', '/v1/workspace/deletion', doomed.tokens.owner, { confirmWorkspaceId: doomed.workspaceId })).status, 200);
expect('its token is refused', (await call('GET', '/v1/workspace', doomed.tokens.owner)).status, 401);
const late = await open('Recovery rehearsal, opened after the bookmark');
expect('a workspace opened after the bookmark works', (await call('GET', '/v1/workspace', late.tokens.owner)).status, 200);

console.log('\n3. Restore to the bookmark');
const undoFirst = await restore(first.bookmark);
expect('confirmed is back to the bookmark', await confirmed(kept.tokens.operator, jobId), '180000');
expect('the deleted workspace is back', (await call('GET', '/v1/workspace', doomed.tokens.owner)).status, 200);
expect('the workspace opened after the bookmark is gone', (await call('GET', '/v1/workspace', late.tokens.owner)).status, 401);
expect('the service takes new work', (await spend(kept.tokens.operator, jobId, '20000')).body?.state, 'settled');
expect('confirmed after new work', await confirmed(kept.tokens.operator, jobId), '200000');

console.log('\n4. Restore by clock time');
// The platform resolves a time to a bookmark "approximately", so leave a clear gap on both sides of it.
await pause(20_000);
const moment = new Date();
await pause(20_000);
await spend(kept.tokens.operator, jobId, '70000');
expect('confirmed after a charge made past the chosen time', await confirmed(kept.tokens.operator, jobId), '270000');
const byTime = (await call('GET', `/_recovery/bookmark?at=${encodeURIComponent(moment.toISOString())}`, recoveryKey)).body;
observe('time asked for', moment.toISOString());
const undoSecond = await restore(byTime.bookmark);
expect('confirmed is back to the chosen time', await confirmed(kept.tokens.operator, jobId), '200000');

console.log('\n5. Undo that restore');
await restore(undoSecond);
expect('the charge made past the chosen time is back', await confirmed(kept.tokens.operator, jobId), '270000');
observe('undo bookmark of the first restore was also returned', typeof undoFirst === 'string' && undoFirst.length > 0);

console.log('\n6. After the restores');
const after = (await call('GET', '/status', null)).body;
expect('database', after?.database, 'ok');
expect('schema version', after?.schemaVersion, status?.schemaVersion);
const ledger = await events();
expect('no denied request was dispatched', ledger?.checks?.deniedOperationsThatWereDispatched, 0);
expect('no job is above its limit', ledger?.checks?.jobsCommittedAboveTheirLimit, 0);

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('\nAll recovery rehearsal checks passed.');
