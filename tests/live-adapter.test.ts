import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import { AnthropicAdapter, costMicros } from '../src/adapters/anthropic.ts';
import { LIVE_TOOLS } from '../src/adapters/live-tools.ts';
import { exampleRegistry, registerLiveProvider } from '../src/adapters/registry.ts';
import { providerExposureMicros } from '../src/adapters/spend-cap.ts';
import { ConfigError, LIVE_ACK, type LiveConfig, readLiveConfig } from '../src/config.ts';
import { LIVE_NOTICE } from '../src/core/export.ts';
import { reconcileOnce } from '../src/worker/reconciler.ts';
import { NOW, openDb } from './helpers.ts';
import { type Client, key, startApp, team, Visitor } from './http-helpers.ts';

// Level of these tests: local integration. The real SDK talks HTTP to a stand-in on loopback that answers the way
// the Messages API does. No request leaves the machine and no real credential exists here.

const db = openDb();
after(() => db.end());

const MODEL = 'claude-opus-5-5';
const PRICES = { inputMicrosPerMTok: 4_000_000n, outputMicrosPerMTok: 20_000_000n, checkedOn: '2026-12-20' };
// Built at run time so no key-shaped literal sits in the repository.
const FAKE_KEY = ['test', 'key', 'not', 'real'].join('-');
const TOOL = 'budget-brief';
const COUNTED = 100;
// 100 counted tokens, padded by 5 percent and 64 tokens, plus the full 1024-token output cap.
const CEILING = costMicros(PRICES, 169n, BigInt(LIVE_TOOLS[TOOL]!.maxOutputTokens));

type Script = 'ok' | 'server_error' | 'unauthorized' | 'rate_limited' | 'bad_request' | 'overbill';

interface Upstream {
  url: string;
  script: Script;
  countFails: boolean;
  messages: { headers: Record<string, unknown>; body: Record<string, unknown> }[];
  counts: number;
  close(): Promise<void>;
}

/** Stands in for api.anthropic.com. It records what arrived, so a test can prove a request was or was not sent. */
async function upstream(): Promise<Upstream> {
  const state: Upstream = { url: '', script: 'ok', countFails: false, messages: [], counts: 0, close: async () => {} };
  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const send = (status: number, json: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json', 'request-id': `req_test_${state.messages.length}` });
        res.end(JSON.stringify(json));
      };
      const failure = (status: number, type: string) => send(status, { type: 'error', error: { type, message: 'scripted failure' } });
      if (req.url === '/v1/messages/count_tokens') {
        state.counts += 1;
        return state.countFails ? failure(500, 'api_error') : send(200, { input_tokens: COUNTED });
      }
      if (req.url !== '/v1/messages') return failure(404, 'not_found_error');
      state.messages.push({ headers: req.headers, body: JSON.parse(raw) });
      if (state.script === 'server_error') return failure(500, 'api_error');
      if (state.script === 'unauthorized') return failure(401, 'authentication_error');
      if (state.script === 'rate_limited') return failure(429, 'rate_limit_error');
      if (state.script === 'bad_request') return failure(400, 'invalid_request_error');
      send(200, {
        id: `msg_test_${state.messages.length}`,
        type: 'message',
        role: 'assistant',
        model: MODEL,
        content: [{ type: 'text', text: 'A scripted reply.' }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: state.script === 'overbill' ? 900_000 : 98, output_tokens: 300 },
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.close = () => new Promise((resolve) => server.close(() => resolve()));
  return state;
}

const sdk = (up: Upstream) => new Anthropic({ apiKey: FAKE_KEY, baseURL: up.url, maxRetries: 0, timeout: 5000 });
const liveConfig = (spendCapMicros: bigint): LiveConfig => ({
  provider: 'anthropic',
  apiKey: FAKE_KEY,
  model: MODEL,
  effort: 'low',
  prices: PRICES,
  spendCapMicros,
  timeoutMs: 5000,
});

/** A server with the live provider switched on and pointed at the stand-in. Other suites share the database, so the cap sits above what they left. */
async function liveApp(t: { after(fn: () => Promise<void>): void }, capAboveExistingMicros = 1_000_000n) {
  const up = await upstream();
  const existing = await providerExposureMicros(db, 'anthropic');
  const registry = registerLiveProvider(exampleRegistry(), db, liveConfig(existing + capAboveExistingMicros), sdk(up));
  const app = await startApp(db, { registry });
  t.after(async () => {
    await app.close();
    await up.close();
  });
  const people = await team(db, app);
  return { up, app, ...people };
}

const liveJob = async (operator: Client, limitMicros = '100000') => {
  const created = await operator.post('/v1/jobs', { policyId: 'live-model-brief', clientRef: 'client-live', limitMicros });
  assert.equal(created.status, 201, created.text);
  return created.json;
};
const send = (operator: Client, jobId: string, k = key()) =>
  operator.post(`/v1/jobs/${jobId}/operations`, { provider: 'anthropic', tool: TOOL, label: 'Budget brief' }, k);

test('the quote is a ceiling: padded input plus the whole output cap, and no count means no ceiling', async (t) => {
  const up = await upstream();
  t.after(() => up.close());
  const adapter = new AnthropicAdapter({ name: 'anthropic', client: sdk(up), model: MODEL, prices: PRICES, tools: LIVE_TOOLS });

  const quote = await adapter.quote(TOOL, NOW);
  assert.equal(quote?.maxMicros, CEILING);
  assert.equal(CEILING, 21_156n);
  assert.equal(quote?.expiresAt.getTime(), NOW.getTime() + 5 * 60_000);
  await adapter.quote(TOOL, NOW);
  assert.equal(up.counts, 1, 'the fixed prompt is counted once');
  assert.equal(await adapter.quote('write-anything', NOW), null, 'an unlisted tool is not offered');
  assert.equal(up.messages.length, 0, 'quoting sends no billable request');

  up.countFails = true;
  const blind = new AnthropicAdapter({ name: 'anthropic', client: sdk(up), model: MODEL, prices: PRICES, tools: LIVE_TOOLS });
  assert.equal((await blind.quote(TOOL, NOW))?.maxMicros, null);
  assert.equal(await blind.lookup(), null, 'there is no per-request lookup');
});

test('cost arithmetic rounds up to a whole microdollar and never down', () => {
  assert.equal(costMicros(PRICES, 0n, 0n), 0n);
  assert.equal(costMicros(PRICES, 1n, 0n), 4n);
  assert.equal(costMicros({ inputMicrosPerMTok: 100_000n, outputMicrosPerMTok: 500_000n }, 1n, 1n), 1n, '0.6 microdollars becomes 1');
  assert.equal(costMicros(PRICES, 98n, 300n), 6_392n);
});

test('a live job: one real-shaped request, charged from reported usage, on a statement marked live', async (t) => {
  const { up, app, operator } = await liveApp(t);
  const job = await liveJob(operator);
  assert.equal(job.mode, 'live');

  const k = key();
  const first = await send(operator, job.jobId, k);
  assert.equal(first.status, 200, first.text);
  assert.deepEqual(
    [first.json.outcome, first.json.state, first.json.maximumMicros, first.json.confirmedMicros, first.json.releasedMicros],
    ['settled', 'settled', CEILING.toString(), '6392', (CEILING - 6392n).toString()],
  );
  assert.deepEqual([first.json.destination.kind, first.json.destination.provider], ['live', 'anthropic']);
  assert.match(first.json.destination.description, /api\.anthropic\.com.*leaves this server/);

  // What reached the provider: the fixed prompt, the output cap, low effort, and nothing that could change the price.
  assert.equal(up.messages.length, 1);
  const sent = up.messages[0]!;
  assert.deepEqual(
    [sent.body.model, sent.body.max_tokens, sent.body.system, sent.body.output_config],
    [MODEL, LIVE_TOOLS[TOOL]!.maxOutputTokens, LIVE_TOOLS[TOOL]!.system, { effort: 'low' }],
  );
  assert.deepEqual(sent.body.messages, [{ role: 'user', content: LIVE_TOOLS[TOOL]!.prompt }]);
  for (const field of ['fallbacks', 'tools', 'cache_control', 'speed', 'stream']) assert.equal(field in sent.body, false, `${field} is not sent`);
  // The credential travels in a request header to the provider and appears nowhere else.
  assert.ok([sent.headers.authorization, sent.headers['x-api-key']].some((value) => String(value ?? '').includes(FAKE_KEY)));
  assert.doesNotMatch(JSON.stringify(app.log), new RegExp(FAKE_KEY), 'the request log never holds the key');

  // A retry with the same key returns the stored decision and sends nothing.
  const again = await send(operator, job.jobId, k);
  assert.deepEqual([again.json.operationId, again.json.confirmedMicros], [first.json.operationId, '6392']);
  assert.equal(up.messages.length, 1);

  const statement = await operator.get(`/v1/jobs/${job.jobId}/statement`);
  assert.deepEqual([statement.json.mode, statement.json.notice], ['live', LIVE_NOTICE]);
  assert.equal(statement.json.totals.confirmedMicros, '6392');
  assert.doesNotMatch(statement.text, new RegExp(`${FAKE_KEY}|scripted reply|hard spending limit`), 'no key, output or prompt in the export');
  const csv = await operator.get(`/v1/jobs/${job.jobId}/statement?format=csv`);
  assert.ok(
    csv.text
      .split('\n')
      .slice(1)
      .filter(Boolean)
      .every((row) => row.includes('live')),
    'every CSV row repeats the mode',
  );
});

test('a limit below the ceiling blocks the live request before anything is sent', async (t) => {
  const { up, operator } = await liveApp(t);
  const job = await liveJob(operator, (CEILING - 1n).toString());
  const blocked = await send(operator, job.jobId);
  assert.deepEqual([blocked.json.decision, blocked.json.reason, blocked.json.confirmedMicros], ['blocked', 'over_limit', null]);
  assert.equal(up.messages.length, 0);
});

test('a server error is sent once, never retried, and stays on hold because the provider has no lookup', async (t) => {
  const { up, operator } = await liveApp(t);
  up.script = 'server_error';
  const job = await liveJob(operator);
  const lost = await send(operator, job.jobId);
  assert.deepEqual([lost.json.outcome, lost.json.state, lost.json.heldMicros], ['unknown', 'unknown', CEILING.toString()]);
  assert.equal(up.messages.length, 1, 'no automatic retry');

  const asked = await operator.post(`/v1/jobs/${job.jobId}/operations/${lost.json.operationId}/reconcile`, {});
  assert.deepEqual([asked.json.state, asked.json.heldMicros], ['unknown', CEILING.toString()]);
  assert.equal(up.messages.length, 1, 'reconciling never sends the request again');
});

test('rejections before processing release the hold with a reason and no charge', async (t) => {
  const { up, operator } = await liveApp(t);
  const job = await liveJob(operator);
  const cases: [Script, string][] = [
    ['unauthorized', 'provider_auth_failed'],
    ['rate_limited', 'provider_rate_limited'],
    ['bad_request', 'provider_rejected'],
  ];
  for (const [script, reason] of cases) {
    up.script = script;
    const result = await send(operator, job.jobId);
    assert.deepEqual([result.json.outcome, result.json.reason, result.json.confirmedMicros, result.json.heldMicros], ['released', reason, null, '0'], script);
  }
  assert.equal(up.messages.length, 3, 'each was sent exactly once');
  const statement = await operator.get(`/v1/jobs/${job.jobId}/statement`);
  assert.equal(statement.json.totals.confirmedMicros, '0');
});

test('usage above the quoted ceiling is recorded in full and freezes the job', async (t) => {
  const { up, operator } = await liveApp(t);
  up.script = 'overbill';
  const job = await liveJob(operator);
  const over = await send(operator, job.jobId);
  assert.deepEqual([over.json.outcome, over.json.reason], ['frozen', 'overcharge']);
  assert.equal(over.json.confirmedMicros, costMicros(PRICES, 900_000n, 300n).toString());
  up.script = 'ok';
  const next = await send(operator, job.jobId);
  assert.deepEqual([next.json.decision, next.json.reason], ['blocked', 'job_frozen']);
  assert.equal(up.messages.length, 1);
});

test('the provider spend cap stops a request that every job limit would allow', async (t) => {
  // Room for one ceiling above what is already on the books, not two.
  const { up, operator } = await liveApp(t, CEILING + 6391n);
  const job = await liveJob(operator);
  const first = await send(operator, job.jobId);
  assert.equal(first.json.outcome, 'settled');
  // Confirmed 6392 plus a new hold of one ceiling is above the cap.
  const second = await send(operator, job.jobId);
  assert.deepEqual([second.json.outcome, second.json.reason, second.json.confirmedMicros], ['released', 'provider_spend_cap_reached', null]);
  assert.equal(up.messages.length, 1, 'the capped request never reached the provider');
});

test('the public example never reaches the live provider, and simulated jobs cannot name it', async (t) => {
  const { up, app, operator } = await liveApp(t);
  const visitor = new Visitor(app);
  await visitor.open();
  const run = await visitor.run('530000');
  assert.equal(run.status, 201, run.text);
  assert.equal(run.json.mode, 'simulated');
  const review = await visitor.review();
  assert.equal(review.status, 201, review.text);

  const simulatedJob = await operator.job('1000000');
  const crossed = await send(operator, simulatedJob);
  assert.deepEqual([crossed.json.decision, crossed.json.reason], ['blocked', 'provider_not_approved']);
  assert.equal(up.messages.length, 0);

  const status = await (await fetch(`${app.url}/status`)).json();
  assert.equal(status.mode, 'simulated-and-live');
  assert.deepEqual(status.testedLiveIntegrations, [], 'enabling a provider is not a tested integration');
  assert.ok(status.providers.some((p: { name: string; kind: string }) => p.name === 'anthropic' && p.kind === 'live'));
  assert.match(status.limitations.join(' '), /not checked against an invoice/);
});

test('without the opt-in the live policy cannot create a job', async (t) => {
  const app = await startApp(db);
  t.after(() => app.close());
  const { operator } = await team(db, app);
  const refused = await operator.post('/v1/jobs', { policyId: 'live-model-brief', clientRef: 'c', limitMicros: '100000' });
  assert.deepEqual([refused.status, refused.json.error.code], [422, 'policy_unavailable']);
  const status = await (await fetch(`${app.url}/status`)).json();
  assert.equal(status.mode, 'simulated');
});

test('the reconciler leaves a lost live request on hold', async (t) => {
  const { up, operator } = await liveApp(t);
  up.script = 'server_error';
  const job = await liveJob(operator);
  const lost = await send(operator, job.jobId);
  const registry = registerLiveProvider(exampleRegistry(), db, liveConfig(10n ** 12n), sdk(up));
  await reconcileOnce(db, registry, { now: new Date(NOW.getTime() + 10 * 60_000), staleAfterMs: 0 });
  const after = await operator.get(`/v1/jobs/${job.jobId}/statement`);
  assert.equal(after.json.totals.heldMicros, CEILING.toString());
  assert.equal(lost.json.state, 'unknown');
  assert.equal(up.messages.length, 1);
});

test('live calls need the whole opt-in, and a configuration error never repeats a value', () => {
  const SECRET = ['sentinel', 'value', '7731'].join('-');
  const full = {
    LIVE_PROVIDER: 'anthropic',
    LIVE_PROVIDER_ACK: LIVE_ACK,
    ANTHROPIC_API_KEY: SECRET,
    LIVE_PRICE_INPUT_USD_PER_MTOK: '4',
    LIVE_PRICE_OUTPUT_USD_PER_MTOK: '20',
    LIVE_PRICE_CHECKED_ON: '2026-12-20',
    LIVE_SPEND_CAP_USD: '2.50',
  };
  assert.equal(readLiveConfig({}), null, 'off by default');
  assert.equal(readLiveConfig({ ANTHROPIC_API_KEY: SECRET }), null, 'a key alone enables nothing');

  const config = readLiveConfig(full)!;
  assert.deepEqual(
    [config.model, config.effort, config.spendCapMicros, config.prices.inputMicrosPerMTok, config.prices.outputMicrosPerMTok, config.timeoutMs],
    ['claude-opus-5-5', 'low', 2_500_000n, 4_000_000n, 20_000_000n, 60_000],
  );

  const broken: [Record<string, string | undefined>, RegExp][] = [
    [{ ...full, LIVE_PROVIDER: 'other' }, /LIVE_PROVIDER must be/],
    [{ ...full, LIVE_PROVIDER_ACK: 'yes' }, /LIVE_PROVIDER_ACK must be exactly/],
    [{ ...full, LIVE_PROVIDER_ACK: undefined }, /LIVE_PROVIDER_ACK/],
    [{ ...full, ANTHROPIC_API_KEY: ' ' }, /ANTHROPIC_API_KEY is required/],
    [{ ...full, LIVE_PRICE_INPUT_USD_PER_MTOK: undefined }, /LIVE_PRICE_INPUT_USD_PER_MTOK is required/],
    [{ ...full, LIVE_PRICE_OUTPUT_USD_PER_MTOK: 'twenty' }, /LIVE_PRICE_OUTPUT_USD_PER_MTOK must be a positive decimal/],
    [{ ...full, LIVE_PRICE_CHECKED_ON: 'yesterday' }, /LIVE_PRICE_CHECKED_ON must be a date/],
    [{ ...full, LIVE_SPEND_CAP_USD: '0' }, /LIVE_SPEND_CAP_USD must be above zero/],
    [{ ...full, LIVE_SPEND_CAP_USD: undefined }, /LIVE_SPEND_CAP_USD is required/],
    [{ ...full, LIVE_SPEND_CAP_USD: '1.0000001' }, /LIVE_SPEND_CAP_USD must be a positive decimal/],
    [{ ...full, LIVE_EFFORT: 'max' }, /LIVE_EFFORT must be/],
    [{ ...full, LIVE_TIMEOUT_MS: '5' }, /LIVE_TIMEOUT_MS/],
  ];
  for (const [env, message] of broken) {
    assert.throws(
      () => readLiveConfig(env),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, message);
        assert.doesNotMatch(error.message, new RegExp(SECRET));
        return true;
      },
    );
  }
});

test('only an owner can close a lost live request by hand, once, and the statement shows the outcome', async (t) => {
  const { up, owner, operator } = await liveApp(t);
  up.script = 'server_error';
  const job = await liveJob(operator);
  const lost = await send(operator, job.jobId);
  const other = await send(operator, job.jobId);
  const path = (operationId: string) => `/v1/jobs/${job.jobId}/operations/${operationId}/resolution`;

  const byOperator = await operator.post(path(lost.json.operationId), { outcome: 'no_charge' });
  assert.deepEqual([byOperator.status, byOperator.json.error.code], [403, 'owner_required']);
  for (const body of [
    { outcome: 'charged' },
    { outcome: 'no_charge', chargedMicros: '1' },
    { outcome: 'maybe' },
    { outcome: 'charged', chargedMicros: '1', providerRequestId: 'has spaces' },
  ]) {
    assert.equal((await owner.post(path(lost.json.operationId), body)).status, 400, JSON.stringify(body));
  }

  // The owner read 7,000 microdollars off the provider's usage page for the first request and nothing for the second.
  const charged = await owner.post(path(lost.json.operationId), { outcome: 'charged', chargedMicros: '7000', providerRequestId: 'msg_from_console' });
  assert.deepEqual([charged.status, charged.json.state, charged.json.confirmedMicros, charged.json.heldMicros], [200, 'settled', '7000', '0']);
  const free = await owner.post(path(other.json.operationId), { outcome: 'no_charge' });
  assert.deepEqual([free.json.state, free.json.reason, free.json.confirmedMicros], ['released', 'resolved_by_owner', null]);

  const twice = await owner.post(path(lost.json.operationId), { outcome: 'no_charge' });
  assert.deepEqual([twice.status, twice.json.error.code], [409, 'not_unknown']);

  const statement = await operator.get(`/v1/jobs/${job.jobId}/statement`);
  assert.deepEqual([statement.json.totals.confirmedMicros, statement.json.totals.heldMicros], ['7000', '0']);
  const actors = await db.query("SELECT type, actor_id FROM events WHERE job_id = $1 AND type IN ('operation.settled', 'operation.released') ORDER BY seq", [
    job.jobId,
  ]);
  assert.deepEqual(actors.rows, [
    { type: 'operation.settled', actor_id: 'owner-1' },
    { type: 'operation.released', actor_id: 'owner-1' },
  ]);
  assert.equal(up.messages.length, 2, 'resolving by hand sends nothing');
});
