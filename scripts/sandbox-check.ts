// Signed-out check of a running sandbox, local or hosted: node scripts/sandbox-check.ts https://example.com
// It runs the four budgets a visitor is invited to try and compares each answer with the fixture's known result.
const given = process.argv[2] ?? '';
const base = given.endsWith('/') ? given.slice(0, -1) : given;
if (!base.startsWith('http://') && !base.startsWith('https://')) {
  console.error('Usage: node scripts/sandbox-check.ts <address of a running sandbox>');
  process.exit(2);
}

const failures: string[] = [];
const expect = (what: string, actual: unknown, wanted: unknown) => {
  const ok = actual === wanted;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}: ${String(actual)}`);
  if (!ok) failures.push(`${what}: got ${String(actual)}, wanted ${String(wanted)}`);
};

const status = await fetch(`${base}/status`, { headers: { accept: 'application/json' } });
const statusBody = await status.json();
expect('status code', status.status, 200);
expect('mode', statusBody.mode, 'sandbox');
expect('database', statusBody.database, 'ok');
console.log(`     build ${statusBody.build}, schema version ${statusBody.schemaVersion}`);

expect('page answers HEAD', (await fetch(`${base}/`, { method: 'HEAD' })).status, 200);

const opened = await fetch(`${base}/api/sandbox/session`);
const cookie = (opened.headers.getSetCookie()[0] ?? '').split(';')[0] ?? '';
const { csrfToken } = await opened.json();
expect('session code', opened.status, 201);

const run = (limitMicros: string, key: string) =>
  fetch(`${base}/api/sandbox/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrfToken, 'idempotency-key': key, origin: base },
    body: JSON.stringify({ scenarioId: 'market-brief', limitMicros }),
  });

const budgets = [
  { limit: '500000', status: 'blocked', available: '70000', third: 0 },
  { limit: '530000', status: 'completed', available: '0', third: 1 },
  { limit: '440000', status: 'blocked', available: '10000', third: 0 },
  { limit: '600000', status: 'completed', available: '70000', third: 1 },
];
const jobs = new Set<string>();
for (const want of budgets) {
  const response = await run(want.limit, `check-${crypto.randomUUID()}`);
  const body = await response.json();
  const label = `$${(Number(want.limit) / 1_000_000).toFixed(2)}`;
  expect(`${label} code`, response.status, 201);
  expect(`${label} decision`, body.decision?.status, want.status);
  expect(`${label} left over`, body.totals?.availableMicros, want.available);
  expect(`${label} third request sent`, body.operations?.[2]?.dispatches, want.third);
  jobs.add(body.jobId);
}
expect('separate jobs', jobs.size, 4);

// The same key sent twice at once must give one job, not two.
const shared = `check-${crypto.randomUUID()}`;
const pair = await Promise.all([run('530000', shared), run('530000', shared)]);
const made = new Set<string>();
for (const response of pair) if (response.ok) made.add((await response.json()).jobId);
expect('jobs made by one key sent twice at once', made.size, 1);
console.log(`     answers: ${pair.map((response) => response.status).join(', ')}`);

const stranger = await fetch(`${base}/api/sandbox/jobs/${[...jobs][0]}/statement`);
expect('a visitor without the session is refused the statement', stranger.status === 401 || stranger.status === 404, true);

const ledger = await (await fetch(`${base}/api/sandbox/ledger`)).json();
const sandboxJobs = ledger.jobs?.find((row: { mode: string }) => row.mode === 'sandbox')?.count ?? 0;
expect('ledger totals count at least the jobs made here', sandboxJobs >= jobs.size, true);
expect('denied operations that were dispatched', ledger.checks?.deniedOperationsThatWereDispatched, 0);
expect('jobs committed above their limit', ledger.checks?.jobsCommittedAboveTheirLimit, 0);
console.log(`     ${sandboxJobs} sandbox jobs, ${ledger.events?.count} journal events`);

const detail = await fetch(`${base}/api/sandbox/jobs/${[...jobs][0]}`, { headers: { cookie } });
expect('a run reads back for its own session', detail.status, 200);
const index = await (await fetch(`${base}/api`)).json();
expect(
  'the route index lists the ledger totals',
  index.routes?.some((r: { path: string }) => r.path === '/api/sandbox/ledger'),
  true,
);
expect('recorded live runs', (await (await fetch(`${base}/api/live-run`)).json()).runs, 1);

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n${failures.join('\n')}`);
  process.exit(1);
}
console.log('\nAll checks passed.');
