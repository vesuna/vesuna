// Load check for an isolated server: node scripts/load-check.ts http://127.0.0.1:8794 [--workspaces 10] [--jobs 4] [--agents 5] [--requests 20] [--retries 0]
// It opens workspaces, runs caller-reported jobs from many agents at once, compares every statement with what the
// agents were told, then deletes the workspaces. With --retries N a request the service refuses as busy (503 with code
// "overloaded") is sent again after the wait the answer names, up to N more times, the way a careful caller would. The target needs raised caps: SIGNUPS_PER_HOUR_PER_ADDRESS,
// SIGNUPS_PER_DAY and V1_REQUESTS_PER_MINUTE. It never runs against the public address.
import { parseArgs } from 'node:util';

const PRODUCTION_HOSTS = new Set(['vesuna.app', 'www.vesuna.app']);
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    workspaces: { type: 'string', default: '10' },
    jobs: { type: 'string', default: '4' },
    agents: { type: 'string', default: '5' },
    requests: { type: 'string', default: '20' },
    retries: { type: 'string', default: '0' },
    // A host other than loopback is accepted only when it is named a second time here, so a pasted address is not enough.
    'isolated-host': { type: 'string' },
  },
});
const given = positionals[0] ?? '';
let target: URL;
try {
  target = new URL(given);
} catch {
  console.error('Usage: node scripts/load-check.ts <address of an isolated server> [--workspaces N] [--jobs N] [--agents N] [--requests N] [--retries N]');
  process.exit(2);
}
if (PRODUCTION_HOSTS.has(target.hostname)) {
  console.error('Refused: this is the public address. A load check runs against an isolated server only.');
  process.exit(2);
}
if (!LOOPBACK.has(target.hostname) && values['isolated-host'] !== target.hostname) {
  console.error(`Refused: ${target.hostname} is not loopback. Pass --isolated-host ${target.hostname} to confirm it is an isolated environment.`);
  process.exit(2);
}
const base = target.origin;
const size = (name: 'workspaces' | 'jobs' | 'agents' | 'requests'): number => {
  const value = Number(values[name]);
  if (!Number.isInteger(value) || value < 1 || value > 1000) {
    console.error(`--${name} must be a whole number from 1 to 1000.`);
    process.exit(2);
  }
  return value;
};
const WORKSPACES = size('workspaces');
const JOBS = size('jobs');
const AGENTS = size('agents');
const REQUESTS = size('requests');
const RETRIES = Number(values.retries);
if (!Number.isInteger(RETRIES) || RETRIES < 0 || RETRIES > 20) {
  console.error('--retries must be a whole number from 0 to 20.');
  process.exit(2);
}

// biome-ignore lint/suspicious/noExplicitAny: this script reads arbitrary response fields.
type Body = any;
const timings = new Map<string, number[]>();
const statuses = new Map<string, number>();
const problems: string[] = [];
// Counted by kind, so thousands of refused requests cannot hide one job above its limit.
const problemKinds = new Map<string, number>();
const problem = (text: string) => {
  const kind = text.replace(/\d+/g, (digits) => (digits.length > 3 ? 'N' : digits));
  problemKinds.set(kind, (problemKinds.get(kind) ?? 0) + 1);
  if (problems.length < 20) problems.push(text);
};

interface Answer {
  status: number;
  body: Body;
  waitSeconds: number;
  busy: boolean;
}
// A 5xx that is not the service's own busy answer came from somewhere else; its first lines say where.
const strangers = new Map<string, number>();
const retried = { refusedOnce: 0, repeats: 0, gotThrough: 0, gaveUp: 0 };

async function attempt(kind: string, method: string, path: string, token: string | null, body?: unknown, key?: string): Promise<Answer> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  if (key) headers['idempotency-key'] = key;
  const started = performance.now();
  let status = 0;
  let parsed: Body = null;
  let waitSeconds = 0;
  let busy = false;
  try {
    const response = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    status = response.status;
    waitSeconds = Number(response.headers.get('retry-after')) || 0;
    let text = '';
    try {
      text = await response.text();
    } catch (error) {
      text = `(the answer's body could not be read: ${error instanceof Error ? (error.cause instanceof Error ? error.cause.message : error.message) : 'unknown'}; retry-after ${response.headers.get('retry-after') ?? 'absent'})`;
    }
    try {
      parsed = JSON.parse(text);
    } catch {}
    // Under load the busy answer's body sometimes fails to arrive whole, so the status and the wait header decide.
    busy = status === 503 && (parsed?.error?.code === 'overloaded' || waitSeconds > 0);
    if (status >= 500 && !busy) {
      const seen = `${status} ${response.headers.get('content-type') ?? 'no content type'}: ${text.slice(0, 160).replace(/\s+/g, ' ')}`;
      strangers.set(seen, (strangers.get(seen) ?? 0) + 1);
    }
  } catch {}
  const list = timings.get(kind) ?? [];
  list.push(performance.now() - started);
  timings.set(kind, list);
  statuses.set(`${kind} ${status}`, (statuses.get(`${kind} ${status}`) ?? 0) + 1);
  return { status, body: parsed, waitSeconds, busy };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Only the busy answer (503 with code "overloaded" or a retry-after header) is repeated: it says the request was not processed, so a repeat cannot act twice even
// where no Idempotency-Key is sent. A request with no answer at all is not repeated, because it may have been processed.
async function call(kind: string, method: string, path: string, token: string | null, body?: unknown, key?: string): Promise<Answer> {
  let answer = await attempt(kind, method, path, token, body, key);
  let repeats = 0;
  while (repeats < RETRIES && answer.busy) {
    repeats += 1;
    // The named wait grows with each repeat, with up to one second added at random so refused callers do not return together.
    await pause(Math.max(1, answer.waitSeconds) * repeats * 1000 + Math.random() * 1000);
    answer = await attempt(kind, method, path, token, body, key);
  }
  if (repeats > 0) {
    retried.refusedOnce += 1;
    retried.repeats += repeats;
    if (answer.status === 503) retried.gaveUp += 1;
    else retried.gotThrough += 1;
  }
  const { status } = answer;
  if (status === 0) problem(`${kind}: no answer`);
  else if (status >= 500) problem(RETRIES > 0 && repeats === RETRIES ? `${kind}: ${status} after ${RETRIES} repeat(s)` : `${kind}: ${status}`);
  else if (status === 429) problem(`${kind}: 429. Raise the caps on the target, see the top of this file.`);
  return answer;
}

const status = await call('status', 'GET', '/status', null);
if (status.body?.workspaces?.signUp !== 'open') {
  console.error('The target does not have open sign-up, so nothing can be measured.');
  process.exit(1);
}
console.log(`Target ${base}, build ${status.body?.build}, schema version ${status.body?.schemaVersion}`);
console.log(`${WORKSPACES} workspaces x ${JOBS} jobs x ${AGENTS} agents x ${REQUESTS} requests each, ${RETRIES} repeats allowed after a busy answer\n`);

interface Tally {
  jobId: string;
  token: string;
  limit: bigint;
  confirmed: bigint;
  blocked: number;
  lines: number;
}
interface Team {
  id: string;
  owner: string;
  operator: string;
  tallies: Tally[];
}

// Each agent asks for $0.01 to $0.05. The limit is set so that roughly a third of the asks cannot fit.
const LIMIT = BigInt(AGENTS * REQUESTS) * 20_000n;
const teams: Team[] = [];
const started = performance.now();
for (let w = 0; w < WORKSPACES; w += 1) {
  const created = await call('sign-up', 'POST', '/v1/workspaces', null, { name: `Load check ${w + 1}` });
  if (created.status !== 201) continue;
  const team: Team = { id: created.body.workspaceId, owner: created.body.tokens.owner, operator: created.body.tokens.operator, tallies: [] };
  for (let j = 0; j < JOBS; j += 1) {
    const job = await call('create job', 'POST', '/v1/jobs', team.operator, {
      policyId: 'caller-reported',
      clientRef: `load-${j}`,
      limitMicros: LIMIT.toString(),
    });
    if (job.status === 201) team.tallies.push({ jobId: job.body.jobId, token: team.operator, limit: LIMIT, confirmed: 0n, blocked: 0, lines: 0 });
  }
  teams.push(team);
}

async function agent(tally: Tally, seed: number): Promise<void> {
  for (let n = 0; n < REQUESTS; n += 1) {
    const max = BigInt(10_000 + ((seed * 7919 + n * 104_729) % 40_001));
    const key = `load-${crypto.randomUUID()}`;
    const ask = () =>
      call(
        'reserve',
        'POST',
        `/v1/jobs/${tally.jobId}/reservations`,
        tally.token,
        { label: 'Load request', provider: 'example-model', maxMicros: max.toString() },
        key,
      );
    // One ask in ten is sent twice at once under one key, the way a retrying client would.
    const [first, twin] = n % 10 === 0 ? await Promise.all([ask(), ask()]) : [await ask()];
    // A refused copy carries no operation, so the two are compared only when both were answered.
    if (twin && twin.status < 300 && first.status < 300 && twin.body?.operationId !== first.body?.operationId) problem('one key produced two operations');
    if (first.status !== 200 && first.status !== 201) continue;
    tally.lines += 1;
    if (first.body.decision === 'blocked') {
      tally.blocked += 1;
      continue;
    }
    const path = `/v1/jobs/${tally.jobId}/operations/${first.body.operationId}`;
    if (n % 7 === 3) {
      await call('release', 'POST', `${path}/release`, tally.token, {});
      continue;
    }
    const charged = (max * BigInt(60 + ((seed + n) % 41))) / 100n;
    const settled = await call('settle', 'POST', `${path}/settlement`, tally.token, { chargedMicros: charged.toString() });
    if (settled.status === 200) tally.confirmed += charged;
  }
}

const loadStarted = performance.now();
await Promise.all(teams.flatMap((team) => team.tallies.flatMap((tally, j) => Array.from({ length: AGENTS }, (_, a) => agent(tally, j * 31 + a)))));
const loadSeconds = (performance.now() - loadStarted) / 1000;
const loadRequests = ['reserve', 'settle', 'release'].reduce((sum, kind) => sum + (timings.get(kind)?.length ?? 0), 0);

let jobsChecked = 0;
for (const team of teams) {
  for (const tally of team.tallies) {
    const statement = await call('statement', 'GET', `/v1/jobs/${tally.jobId}/statement`, tally.token);
    const totals = statement.body?.totals;
    if (!totals) {
      problem('a statement could not be read');
      continue;
    }
    jobsChecked += 1;
    const confirmed = BigInt(totals.confirmedMicros);
    const held = BigInt(totals.heldMicros);
    if (confirmed + held > tally.limit) problem(`job above its limit: ${confirmed + held} of ${tally.limit}`);
    if (confirmed !== tally.confirmed) problem(`statement confirmed ${confirmed}, agents were told ${tally.confirmed}`);
    if (held !== 0n) problem(`statement still holds ${held}`);
    if (totals.rejectedCount !== tally.blocked) problem(`statement blocked ${totals.rejectedCount}, agents saw ${tally.blocked}`);
    if (statement.body.operations.length !== tally.lines) problem(`statement has ${statement.body.operations.length} lines, agents made ${tally.lines}`);
    if (BigInt(totals.availableMicros) !== tally.limit - confirmed) problem('statement available does not equal limit minus confirmed');
  }
}

let rowsRemoved = 0;
for (const team of teams) {
  const removed = await call('delete workspace', 'POST', '/v1/workspace/deletion', team.owner, { confirmWorkspaceId: team.id });
  if (removed.status !== 200) problem(`workspace deletion answered ${removed.status}`);
  else rowsRemoved += removed.body.removed.events + removed.body.removed.operations + removed.body.removed.jobs;
  const after = await call('after deletion', 'GET', '/v1/workspace', team.owner);
  if (after.status !== 401) problem(`a deleted workspace's token answered ${after.status}`);
}

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))]!;
console.log('request            count    p50 ms    p95 ms    p99 ms    max ms');
for (const [kind, list] of timings) {
  const sorted = [...list].sort((a, b) => a - b);
  const cells = [50, 95, 99].map((p) => percentile(sorted, p).toFixed(1).padStart(10)).join('');
  console.log(`${kind.padEnd(16)}${String(sorted.length).padStart(8)}${cells}${sorted.at(-1)!.toFixed(1).padStart(10)}`);
}
console.log(`\nAnswers: ${[...statuses].map(([name, count]) => `${name}: ${count}`).join(', ')}`);
console.log(
  `Load phase: ${loadRequests} requests from ${teams.reduce((sum, team) => sum + team.tallies.length, 0) * AGENTS} agents in ${loadSeconds.toFixed(1)} s, ${(loadRequests / loadSeconds).toFixed(0)} requests a second`,
);
if (RETRIES > 0) {
  console.log(
    `Busy answers: ${retried.refusedOnce} requests were refused at least once; ${retried.gotThrough} got through after waiting, ${retried.gaveUp} were still refused after ${RETRIES} repeat(s); ${retried.repeats} repeats sent`,
  );
}
console.log(`Statements compared with the agents' own totals: ${jobsChecked} jobs`);
console.log(`Workspaces deleted: ${teams.length}, rows removed: ${rowsRemoved}`);
console.log(`Whole run: ${((performance.now() - started) / 1000).toFixed(1)} s`);

if (problems.length) {
  const total = [...problemKinds.values()].reduce((sum, count) => sum + count, 0);
  const kinds = [...problemKinds].sort((a, b) => b[1] - a[1]).map(([kind, count]) => `${count} x ${kind}`);
  console.error(`\n${total} problem(s) by kind:\n- ${kinds.join('\n- ')}`);
  if (strangers.size) {
    const shown = [...strangers].sort((a, b) => b[1] - a[1]).slice(0, 5);
    console.error(`\nServer errors that were not the busy answer, so were not repeated:\n- ${shown.map(([seen, count]) => `${count} x ${seen}`).join('\n- ')}`);
  }
  process.exit(1);
}
console.log(
  retried.refusedOnce > 0
    ? '\nNo job went above its limit, every statement matched, and every request refused as busy got through on a repeat.'
    : '\nNo job went above its limit, every statement matched, and no request failed.',
);
