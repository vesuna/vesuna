import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import test from 'node:test';
import worker from '../src/cloudflare/replicate-capture.ts';
import { type ModelStore, syncModels, usage } from '../src/model-usage.ts';

const model = 'black-forest-labs/flux-schnell';
const secret = randomBytes(32);
const now = Date.now();
const created = new Date(now - 2000).toISOString();
const sample = {
  id: 'pred123456',
  model,
  created_at: created,
  status: 'succeeded',
  input: { prompt: 'a private prompt' },
  output: ['https://example.org/private-output'],
  logs: 'private-log',
};
function request(payload: unknown, age = 0, tamper = false) {
  const body = JSON.stringify(payload);
  const id = 'msg_123';
  const time = String(Math.floor(Date.now() / 1000) - age);
  const signature = createHmac('sha256', secret)
    .update(id + '.' + time + '.' + body)
    .digest('base64');
  return new Request('https://hooks.vesuna.app/replicate', {
    method: 'POST',
    body: body + (tamper ? ' ' : ''),
    headers: { 'webhook-id': id, 'webhook-timestamp': time, 'webhook-signature': 'v2,ignored v1,' + signature },
  });
}
function setup() {
  const data = new Map<string, string>();
  const keys: Awaited<ReturnType<NonNullable<ModelStore['list']>>>['keys'] = [];
  const kv: ModelStore = {
    async get(k) {
      return data.get(k) ?? null;
    },
    async put(k, v, options) {
      data.set(k, v);
      if (options.metadata) keys.push({ name: k, metadata: options.metadata });
    },
    async list({ prefix }) {
      return { keys: keys.filter((k) => k.name.startsWith(prefix)), list_complete: true };
    },
  };
  data.set(
    'rates:' + model,
    JSON.stringify([{ criteria: [], prices: [{ metric: 'image_output_count', title: 'per thousand output images', price: '$3', type: 'per-unit' }] }]),
  );
  const env = { VESUNA_MODEL_USAGE: kv, REPLICATE_SIGNING_KEY: 'whsec_' + secret.toString('base64') };
  return { env, data, keys, kv };
}
test('signed completion survives provider deletion, webhook retry and scheduled reconciliation', async () => {
  const { env, data, keys, kv } = setup();
  const send = () => worker.fetch(request(sample), env);
  assert.equal((await send()).status, 204);
  assert.equal((await send()).status, 204);
  assert.equal(keys.length, 1);
  const event = JSON.parse(data.get(keys[0]!.name)!);
  assert.equal(event.estimatedNanoUSD, 3000000);
  assert.equal(event.facts.images, 1);
  assert.equal(event.facts.audio, undefined);
  const proof = { checkedAt: Date.parse(created) + 1, records: {}, unitMicros: null };
  for (const rows of [[], [{ ...sample, output: null, input: null, data_removed: true }]]) {
    const stats = await syncModels(kv, 'test-secret', proof, async () => Response.json({ results: rows }));
    assert.equal(stats.predictions, 1);
    assert.equal(stats.captured, 1);
    assert.equal(stats.priced, 1);
    assert.equal(JSON.parse(data.get('estimates:' + created.slice(0, 7))!).results[0].estimatedNanoUSD, 3000000);
  }
  assert.doesNotMatch(JSON.stringify([...data.values(), keys]), /private|whsec_|test-secret/);
});
test('tampering, stale timestamps and unsigned calls cannot persist a prediction', async () => {
  const { env, keys } = setup();
  for (const req of [
    request(sample, 0, true),
    request(sample, 360),
    request(sample, -360),
    new Request('https://hooks.vesuna.app/replicate', { method: 'POST' }),
  ]) {
    assert.equal((await worker.fetch(req, env)).status, 401);
  }
  for (const status of ['failed', 'canceled', 'processing']) assert.equal((await worker.fetch(request({ ...sample, status }), env)).status, 204);
  assert.equal(keys.length, 0);
});
test('a failed durable write asks Replicate to retry and never acknowledges success', async () => {
  const { kv, env } = setup();
  kv.put = async () => {
    throw Error('offline');
  };
  assert.equal((await worker.fetch(request(sample), env)).status, 503);
});
test('only explicit provider token counters are retained', () => {
  const tokenRow = usage({ ...sample, model: 'vendor/text', output: 'private response', metrics: { usage: { prompt_tokens: 45, completion_tokens: 3 } } })!;
  assert.equal(tokenRow.input, 45);
  assert.equal(tokenRow.output, 3);
  assert.equal(usage({ ...sample, output: 'private' })?.output, undefined);
});

test('audio, video and language callbacks use distinct billing units and preserve missing token counts', async () => {
  const { env, kv, data } = setup();
  const samples = [
    {
      model: 'elevenlabs/v3',
      input: { prompt: 'Budget approved.' },
      metrics: { character_input_count: 16 },
      rate: [['character_input_count', 'per thousand input characters', '$0.10']],
      expected: 1600000,
    },
    {
      model: 'xai/grok-imagine-video',
      input: { duration: 1 },
      metrics: { resolution_target: '480p', video_output_duration_seconds: 1.042, predict_time: 31.46 },
      rate: [['video_output_duration_seconds', 'per second of output video', '$0.05']],
      expected: 52100000,
    },
    {
      model: 'meta/meta-llama-3-8b-instruct',
      metrics: { input_token_count: 26, output_token_count: 3 },
      rate: [
        ['token_input_count', 'per million input tokens', '$0.05'],
        ['token_output_count', 'per million output tokens', '$0.25'],
      ],
      expected: 2050,
    },
    {
      model: 'openai/gpt-5.6-luna',
      metrics: { predict_time: 1.7 },
      rate: [
        ['token_input_count', 'per million input tokens', '$1'],
        ['token_output_count', 'per million output tokens', '$6'],
      ],
      expected: null,
    },
  ];
  for (const [index, item] of samples.entries()) {
    const id = 'testRun' + index;
    const criteria = index === 1 ? [{ title: 'target resolution', type: 'equals', value: '480p' }] : [];
    data.set(
      'rates:' + item.model,
      JSON.stringify([{ criteria, prices: item.rate.map(([metric, title, price]) => ({ metric, title, price, type: 'per-unit' })) }]),
    );
    const payload = {
      id,
      created_at: created,
      status: 'succeeded',
      model: item.model,
      metrics: item.metrics,
      input: item.input,
      output: index < 2 ? 'https://example.org/private-output' : 'private result',
    };
    assert.equal((await worker.fetch(request(payload), env)).status, 204);
    const record = JSON.parse(data.get('capture:' + created.slice(0, 7) + ':' + id)!);
    assert.equal(record.estimatedNanoUSD, item.expected);
    assert.doesNotMatch(JSON.stringify(record), /Budget approved|private/);
  }
  const stats = await syncModels(kv, 'secret', { checkedAt: Date.parse(created) + 1, records: {}, unitMicros: null }, async () =>
    Response.json({ results: [] }),
  );
  assert.equal(stats.captured, 4);
  assert.equal(stats.capturedPriced, 3);
  assert.equal(stats.priced, 3);
  assert.equal(usage({ model: 'elevenlabs/v3', status: 'succeeded', input: { prompt: 'A😀' } })?.measures?.character_input_count, 2);
});
