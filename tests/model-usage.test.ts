import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateNano, syncModels, usage } from '../src/model-usage.ts';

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
