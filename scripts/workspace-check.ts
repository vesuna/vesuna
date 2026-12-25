// Check of a running server with open sign-up, local or hosted: node scripts/workspace-check.ts https://example.com
// It opens a real workspace, runs one caller-reported job through allow, settle, block, release and limit approval,
// and compares each balance with the arithmetic. It then freezes a second job with a charge above its hold, has the
// owner reopen it, and deletes both workspaces it opened, so a passing run leaves only two deletion records behind.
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

const newOperator: string = replaced.body?.token ?? '';
const second = await call('POST', '/v1/jobs', newOperator, { policyId: 'caller-reported', clientRef: 'check-overcharge', limitMicros: '300000' });
const frozenId: string = second.body?.jobId;
const ask = (maxMicros: string) =>
  call('POST', `/v1/jobs/${frozenId}/reservations`, newOperator, { label: 'Check request', provider: 'example-model', maxMicros }, key());
const hold = await ask('100000');
const over = await call('POST', `/v1/jobs/${frozenId}/operations/${hold.body?.operationId}/settlement`, newOperator, { chargedMicros: '130000' });
expect('charge above the hold freezes the job', over.body?.jobStatus, 'frozen');
expect('frozen job blocks the next request', (await ask('10000')).body?.reason, 'job_frozen');
const resume = (token: string, acknowledgedIncidents: number) => call('POST', `/v1/jobs/${frozenId}/resume`, token, { acknowledgedIncidents });
expect('operator cannot reopen', (await resume(newOperator, 1)).status, 403);
expect('a wrong overcharge count is refused', (await resume(owner, 2)).status, 409);
const reopened = await resume(owner, 1);
expect('owner reopens', reopened.body?.applied, true);
expect('the full charge stays, left', reopened.body?.budget?.availableMicros, '170000');
expect('a repeated reopen changes nothing', (await resume(owner, 1)).body?.applied, false);
const afterReview = await ask('100000');
expect('request after the review', afterReview.body?.decision, 'allowed');
const reviewed = await call('GET', `/v1/jobs/${frozenId}/statement`, newOperator);
expect('statement keeps the overcharge', reviewed.body?.incidents?.length, 1);
expect('statement shows it was reviewed', reviewed.body?.incidentsAwaitingReview, 0);

const remove = (token: string, confirmWorkspaceId: unknown) => call('POST', '/v1/workspace/deletion', token, { confirmWorkspaceId });
expect('operator cannot delete the workspace', (await remove(newOperator, created.body?.workspaceId)).status, 403);
expect('deletion needs the workspace id', (await remove(owner, stranger.body?.workspaceId)).status, 400);
expect('deletion waits for open holds', (await remove(owner, created.body?.workspaceId)).status, 409);
await call('POST', `/v1/jobs/${frozenId}/operations/${afterReview.body?.operationId}/release`, newOperator, {});
const removed = await remove(owner, created.body?.workspaceId);
expect('workspace deleted', removed.status, 200);
expect('jobs removed', removed.body?.removed?.jobs, 2);
expect('owner token stops working', (await call('GET', '/v1/workspace', owner)).status, 401);
expect('second workspace deleted', (await remove(stranger.body?.tokens?.owner, stranger.body?.workspaceId)).status, 200);

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('\nAll checks passed.');
