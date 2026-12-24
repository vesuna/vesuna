// Check of a running server with open sign-up, local or hosted: node scripts/workspace-check.ts https://example.com
// It opens a real workspace, runs one caller-reported job through allow, settle, block, release and limit approval,
// and compares each balance with the arithmetic. The workspace it creates stays in the database, named as a check.
const given = process.argv[2] ?? '';
const base = given.endsWith('/') ? given.slice(0, -1) : given;
if (!base.startsWith('http://') && !base.startsWith('https://')) {
  console.error('Usage: node scripts/workspace-check.ts <address of a running server>');
  process.exit(2);
}

const failures: string[] = [];
const expect = (what: string, actual: unknown, wanted: unknown) => {
  const ok = actual === wanted;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}: ${String(actual)}`);
  if (!ok) failures.push(`${what}: got ${String(actual)}, wanted ${String(wanted)}`);
};

// biome-ignore lint/suspicious/noExplicitAny: this script reads arbitrary response fields.
type Body = any;
async function call(method: string, path: string, token: string | null, body?: unknown, key?: string): Promise<{ status: number; body: Body }> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  if (key) headers['idempotency-key'] = key;
  const response = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let parsed: Body = null;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return { status: response.status, body: parsed };
}
const key = () => `check-${crypto.randomUUID()}`;

const status = await call('GET', '/status', null);
expect('sign-up', status.body?.workspaces?.signUp, 'open');
console.log(`     build ${status.body?.build}`);

const created = await call('POST', '/v1/workspaces', null, { name: 'Automated check' });
expect('workspace code', created.status, 201);
const owner: string = created.body?.tokens?.owner ?? '';
const operator: string = created.body?.tokens?.operator ?? '';
if (!owner || !operator) {
  console.error('\nNo workspace was opened, so nothing else can be checked.');
  process.exit(1);
}
expect('operator role', (await call('GET', '/v1/workspace', operator)).body?.role, 'operator');
expect('no token is refused', (await call('GET', '/v1/workspace', null)).status, 401);

const job = await call('POST', '/v1/jobs', operator, { policyId: 'caller-reported', clientRef: 'check-brief', limitMicros: '500000' });
expect('job code', job.status, 201);
const jobId: string = job.body?.jobId;
const reserve = (maxMicros: string, k = key()) =>
  call('POST', `/v1/jobs/${jobId}/reservations`, operator, { label: 'Check request', provider: 'example-model', maxMicros }, k);
const settle = (operationId: string, chargedMicros: string) =>
  call('POST', `/v1/jobs/${jobId}/operations/${operationId}/settlement`, operator, { chargedMicros, providerRequestId: 'check-1' });

const first = await reserve('200000');
expect('$0.20 decision', first.body?.decision, 'allowed');
expect('$0.20 held', first.body?.heldMicros, '200000');
const firstSettled = await settle(first.body?.operationId, '180000');
expect('charged $0.18, left', firstSettled.body?.balance?.availableMicros, '320000');

const repeatKey = key();
const [a, b] = await Promise.all([reserve('250000', repeatKey), reserve('250000', repeatKey)]);
expect('one key sent twice is one request', a.body?.operationId === b.body?.operationId, true);
expect('charged $0.25, left', (await settle(a.body?.operationId, '250000')).body?.balance?.availableMicros, '70000');

const blocked = await reserve('100000');
expect('$0.10 with $0.07 left', blocked.body?.decision, 'blocked');
expect('block reason', blocked.body?.reason, 'over_limit');
expect('nothing held for a block', blocked.body?.heldMicros, '0');

const failed = await reserve('50000');
expect('$0.05 decision', failed.body?.decision, 'allowed');
const released = await call('POST', `/v1/jobs/${jobId}/operations/${failed.body?.operationId}/release`, operator, {});
expect('failed request returns its hold', released.body?.balance?.availableMicros, '70000');

const asked = await call('POST', `/v1/jobs/${jobId}/amendments`, operator, { limitMicros: '530000' });
expect('limit request code', asked.status, 201);
const approval = { amendmentId: asked.body?.amendmentId, decision: 'approve', expectedPolicyVersion: asked.body?.policyVersion };
expect('operator cannot approve', (await call('POST', `/v1/jobs/${jobId}/approvals`, operator, approval)).status, 403);
expect('owner approves', (await call('POST', `/v1/jobs/${jobId}/approvals`, owner, approval)).body?.applied, true);
const retry = await reserve('100000');
expect('$0.10 after approval', retry.body?.decision, 'allowed');
expect('left after it settles', (await settle(retry.body?.operationId, '100000')).body?.balance?.availableMicros, '0');

const statement = await call('GET', `/v1/jobs/${jobId}/statement`, operator);
expect('statement confirmed', statement.body?.totals?.confirmedMicros, '530000');
expect('statement blocked count', statement.body?.totals?.rejectedCount, 1);
expect('statement says who reported', String(statement.body?.notice).startsWith('Caller-reported.'), true);

const stranger = await call('POST', '/v1/workspaces', null, { name: 'Automated check, second' });
expect('another workspace cannot read the job', (await call('GET', `/v1/jobs/${jobId}/statement`, stranger.body?.tokens?.operator)).status, 404);

const replaced = await call('POST', '/v1/tokens', owner, { role: 'operator' });
expect('replacement token code', replaced.status, 201);
expect('old operator token stops working', (await call('GET', '/v1/workspace', operator)).status, 401);
expect('new operator token works', (await call('GET', '/v1/workspace', replaced.body?.token)).status, 200);

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('\nAll checks passed.');
