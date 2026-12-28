import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateNano, syncModels, tierRange, tiers, usage } from '../src/model-usage.ts';

const model = 'test/image';
const prices = [{ criteria: [], prices: [{ type: 'per-unit', price: '$3', title: 'per thousand output images', metric: 'image_output_count' }] }];
const now = Date.parse('2026-12-28T00:00:00Z');
const snapshot = { checkedAt: now, records: {}, unitMicros: null };
const incoming = {
  id: 'prediction123',
  model,
  created_at: '2026-12-27T23:00:00Z',
  input: { prompt: 'private-input' },
  output: ['https://example.org/private-output'],
  status: 'succeeded',
};
function store() {
  const data = new Map<string, string>();
  return {
    data,
    async get(k: string) {
      return data.get(k) ?? null;
    },
    async put(k: string, v: string) {
      data.set(k, v);
    },
  };
}

test('model estimates retain output counts without saving inputs, URLs or credentials', async () => {
  const kv = store();
  let removed = false;
  const api: typeof fetch = async (url, opts) => {
    assert.equal(opts?.redirect, 'manual');
    if (String(url).startsWith('https://api.replicate.com/')) {
      assert.equal(new Headers(opts?.headers).get('authorization'), 'Bearer secret-token');
      return Response.json({
        results: [
          { ...incoming, output: removed ? null : incoming.output },
          { ...incoming, id: 'failed123', status: 'failed' },
        ],
      });
    }
    assert.equal(new Headers(opts?.headers).has('authorization'), false);
    return new Response(`<script type="application/json">${JSON.stringify({ modelName: model, billingConfig: { current_tiers: prices } })}</script>`);
  };
  for (removed of [false, true]) {
    const stats = await syncModels(kv, 'secret-token', snapshot, api);
    assert.equal(stats.predictions, 1);
    assert.equal(stats.priced, 1);
    assert.equal(JSON.parse(kv.data.get('estimates:2026-12')!).results[0].estimatedNanoUSD, 3000000);
    assert.doesNotMatch([...kv.data.values()].join(''), /secret-token|private-input|private-output/);
  }
});

test('missing counts, ambiguous tiers and unrecognized pricing stay unpriced', () => {
  assert.equal(estimateNano({ model }, prices), null);
  assert.equal(estimateNano({ model, images: 1 }, [...prices, ...prices]), null);
  assert.equal(estimateNano({ model, images: 1 }, [{ criteria: [], prices: [{ ...prices[0]!.prices[0]!, title: 'per second' }] }]), null);
  assert.equal(usage({ ...incoming, status: 'canceled' }), undefined);
  const tier = { criteria: [{ title: 'target resolution', type: 'equals', value: '1K' }], prices: prices[0]!.prices };
  assert.equal(estimateNano({ model, images: 2 }, [tier]), null);
  assert.equal(estimateNano({ model, images: 2, resolution: '1K' }, [tier]), 6000000);
});
test('pagination never sends a Replicate token outside the list endpoint', async () => {
  let requests = 0;
  await assert.rejects(
    syncModels(store(), 'secret', snapshot, async () => {
      requests++;
      return Response.json({ results: [], next: 'https://example.org/predictions' });
    }),
    /pagination/,
  );
  assert.equal(requests, 1);
});

test('a large account resumes pagination on the next scheduled check and deduplicates retries', async () => {
  const kv = store();
  const api: typeof fetch = async (url) => {
    if (new URL(String(url)).hostname === 'replicate.com') return new Response('', { status: 404 });
    const index = Number(new URL(String(url)).searchParams.get('cursor') ?? 0);
    return Response.json({ results: [{ ...incoming, id: 'record' + index }, incoming], next: index < 12 ? '?cursor=' + (index + 1) : null });
  };
  assert.equal((await syncModels(kv, 'token', snapshot, api)).truncated, true);
  const result = await syncModels(kv, 'token', snapshot, api);
  assert.equal(result.truncated, false);
  assert.equal(result.predictions, 14);
  assert.equal(result.priced, 0);
});

test('time rates use output duration, including fractions, never generation latency', () => {
  const audio = [
    { criteria: [], prices: [{ metric: 'audio_output_duration_seconds', title: 'per thousand seconds of output audio', type: 'per-unit', price: '$8.30' }] },
  ];
  const sample = usage({ ...incoming, metrics: { predict_time: 5, audio_output_duration_seconds: 30.5 } })!;
  assert.equal(estimateNano(sample, audio), 253150000);
  assert.equal(estimateNano(usage({ ...incoming, metrics: { predict_time: 5 } })!, audio), null);
});
test('fixed run plus input and output megapixels require complete quantities', () => {
  const card = [
    {
      criteria: [],
      prices: [
        { metric: 'run_count', type: 'fixed', title: 'per run', price: '$0.015' },
        { metric: 'image_input_megapixel_count', type: 'per-unit', title: 'per input image megapixel', price: '$0.015' },
        { metric: 'image_output_megapixel_count', type: 'per-unit', title: 'per output image megapixel', price: '$0.015' },
      ],
    },
  ];
  const measures = { image_output_megapixel_count: 1 };
  assert.equal(estimateNano({ model, measures }, card), null);
  assert.equal(estimateNano({ model, measures: { ...measures, image_input_megapixel_count: 0 } }, card), 30000000);
});
test('multiple tier dimensions must all match and character counts do not use token counts', () => {
  const video = [
    {
      criteria: [
        { title: 'model variant', type: 'equals', value: 'with_audio' },
        { title: 'target resolution', type: 'equals', value: '720p' },
      ],
      prices: [{ metric: 'video_output_duration_seconds', title: 'per second of output video', type: 'per-unit', price: '$0.07' }],
    },
  ];
  const sample = { model, resolution: '720p', measures: { video_output_duration_seconds: 5 } };
  assert.equal(estimateNano(sample, video), null);
  assert.equal(estimateNano({ ...sample, variant: 'with_audio' }, video), 350000000);
  const voice = [{ criteria: [], prices: [{ metric: 'character_input_count', type: 'per-unit', title: 'per thousand input characters', price: '$0.10' }] }];
  assert.equal(estimateNano({ model, input: 4 }, voice), null);
  const v = usage({ ...incoming, model: 'elevenlabs/v3', input: { text: 'ab😀' } })!;
  assert.equal(estimateNano(v, voice), 300000);
  assert.doesNotMatch(JSON.stringify(v), /ab😀/);
});
test('uncertain resolution is separated from point estimates and incomplete ranges are rejected', () => {
  const cards = ['1K', '4K'].map((value, i) => ({
    criteria: [{ type: 'equals', title: 'target resolution', value }],
    prices: [{ ...prices[0]!.prices[0]!, price: i ? '$6' : '$3' }],
  }));
  const row = { model, images: 2 };
  assert.equal(estimateNano(row, cards), null);
  assert.deepEqual(tierRange(row, cards), { low: 6000000, high: 12000000 });
  assert.equal(tierRange({ model }, cards), null);
  assert.equal(tierRange(row, [...cards, { criteria: [], prices: [] }]), null);
});

test('the provider resolution survives removal of inputs and selects only the published tier', () => {
  const observed = usage({ ...incoming, input: null, output: null, metrics: { resolution_target: '2K', image_output_count: 1, random_field: 1234 } })!;
  const saved = usage({ ...incoming, input: null, output: null, metrics: {} }, observed)!;
  const cards = ['1K', '2K'].map((value, i) => ({
    criteria: [{ type: 'equals', title: 'target resolution', value }],
    prices: [{ ...prices[0]!.prices[0]!, price: i ? '$6' : '$3' }],
  }));
  assert.equal(estimateNano(saved, cards), 6000000);
  assert.equal(saved.measures?.random_field, undefined);
});
test('hardware pricing requires an explicit rate for the same public model and ignores startup time', () => {
  const data = {
    model: { visibility: 'public', owner: 'test', name: 'image' },
    billingConfig: null,
    hardware: 'GPU',
    price: '$0.0014 per second',
    p50price: '$0.036',
  };
  const html = '<script type="application/json">' + JSON.stringify({ ...data, modelName: model }) + '</script>';
  const card = tiers(html, model);
  assert.equal(estimateNano(usage({ ...incoming, metrics: { predict_time: 33.04, total_time: 45 } })!, card), 47600000);
  assert.equal(estimateNano(usage({ ...incoming, metrics: { total_time: 45 } })!, card), null);
  assert.deepEqual(tiers(html.replace('public', 'private'), model), []);
  assert.deepEqual(tiers(html.replace('$0.0014 per second', '$0.0014'), model), []);
});
test('an archived FLUX count must match the prediction ID', async () => {
  const kv = store();
  kv.data.set('archived-flux:2026-12', JSON.stringify({ [incoming.id]: 1 }));
  const flux = 'black-forest-labs/flux-schnell';
  const run = { ...incoming, model: flux, output: null };
  const api: typeof fetch = async (url) =>
    String(url).includes('api.replicate.com')
      ? Response.json({ results: [run, { ...run, id: 'another123' }] })
      : new Response('<script type="application/json">' + JSON.stringify({ modelName: flux, billingConfig: { current_tiers: prices } }) + '</script>');
  const stats = await syncModels(kv, 'token', snapshot, api);
  assert.equal(stats.priced, 1);
  assert.equal(stats.predictions, 2);
});
