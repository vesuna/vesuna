import assert from 'node:assert/strict';
import test from 'node:test';
import type { StatementExport } from '../src/core/export.ts';
import { compare, interval, readPrice, refresh, runs } from '../src/provider-costs.ts';

const publication = [...runs.keys()][0]!;
const operations = runs.get(publication)!.map((providerRequestId) => ({
  providerRequestId,
  provider: providerRequestId.includes('-') ? 'deepgram' : 'replicate',
  state: 'settled',
  dispatches: 1,
  confirmedMicros: 3000n,
}));
const job = { mode: 'live', currency: 'USD', operations, totals: { confirmedMicros: 9000n, heldMicros: 0n } } as StatementExport;
const model = 'black-forest-labs/flux-schnell';
const rate =
  '<script type="application/json">' +
  JSON.stringify({
    modelName: model,
    billingConfig: {
      current_tiers: [{ criteria: [], prices: [{ metric: 'image_output_count', price: '$3', title: 'per thousand output images', type: 'per-unit' }] }],
    },
  }) +
  '</script>';
const access = { DG_USAGE: 'test', DG_PROJECT: 'project', REPLICATE_READ: 'read' };
function provider(cost: number, removed = false): typeof fetch {
  return async (url, init) => {
    const path = String(url);
    const id = path.split('/').at(-1);
    assert.equal(init?.method ?? 'GET', 'GET');
    if (path.startsWith('https://replicate.com/')) {
      assert.equal(new Headers(init?.headers).has('authorization'), false);
      return new Response(rate);
    }
    if (path.includes('api.deepgram.com'))
      return Response.json({ request_id: id, project_uuid: 'project', path: '/v1/speak?model=test', response: { code: 200, details: { usd: cost } } });
    return Response.json({
      id,
      model,
      created_at: '2026-12-27T14:00:00Z',
      status: 'succeeded',
      output: removed ? null : ['https://example.org/image'],
      data_removed: removed,
    });
  };
}
test('cost comparison checks individual charges, job totals, dispatches and freshness', async () => {
  const snapshot = await refresh(access, undefined, provider(0.003));
  const check = (data: StatementExport) => compare(publication, data, snapshot, snapshot.checkedAt)?.status;
  assert.equal(check(job), 'match');
  assert.equal(compare(publication, job, snapshot, snapshot.checkedAt + 2 * interval + 1)?.status, 'stale');
  assert.equal(compare('unknown', job, snapshot, Date.now()), undefined);
  assert.equal(check({ ...job, totals: { ...job.totals, confirmedMicros: 0n } }), 'incomplete');
  assert.equal(check({ ...job, operations: job.operations.map((op) => ({ ...op, dispatches: 2 })) }), 'incomplete');
  assert.equal(check({ ...job, operations: job.operations.map((op) => ({ ...op, providerRequestId: 'unknown' })) }), 'incomplete');
  const changed = await refresh(access, snapshot, provider(0.004, true));
  const result = compare(publication, job, changed, Date.now());
  assert.equal(result?.status, 'different');
  assert.equal(result?.rows[1]?.archived, true);
});
test('permission failures, unexpected pricing and fractional micros never produce a match', async () => {
  const snapshot = await refresh(access, undefined, async () => new Response(null, { status: 403 }));
  assert.equal(compare(publication, job, snapshot, Date.now())?.status, 'incomplete');
  assert.equal(readPrice(rate.replace('per thousand', 'per million')), null);
  assert.equal(readPrice(rate.replace('$3', '$4.12')), 4120);
  assert.equal(readPrice(''), null);
  const fractional = await refresh(access, undefined, provider(0.0030001));
  assert.equal(compare(publication, job, fractional, Date.now())?.status, 'incomplete');
});

test('usage-only responses require successful Aura-2 logs and a matching price unit', async () => {
  const run = async (price: string) =>
    refresh(access, undefined, async (url, init) => {
      const path = String(url);
      if (path === 'https://deepgram.com/pricing') {
        assert.equal(new Headers(init?.headers).has('authorization'), false);
        return new Response('<tr><td>Aura-2</td><td>$0.030 /1k ' + price + '</td></tr>');
      }
      if (path.includes('api.deepgram.com'))
        return Response.json({
          request_id: path.split('/').at(-1),
          project_uuid: 'project',
          path: '/v1/speak?model=aura-2-thalia-en',
          response: { code: 200, details: {}, tts_details: { speech_segments: [{ characters: 30 }, { characters: 70 }] } },
        });
      return provider(0.003)(url, init);
    });
  const result = compare(publication, job, await run('characters'), Date.now());
  assert.equal(result?.status, 'match');
  assert.equal(result?.rows[0]?.characters, 100);
  assert.equal(result?.rows[0]?.costMicros, 3000);
  assert.equal(compare(publication, job, await run('seconds'), Date.now())?.status, 'incomplete');
});

test('cloud collector skips fresh data, retries missing results and never persists credentials', async (t) => {
  const collector = (await import('../src/cloudflare/cost-sync.ts')).default;
  const get = t.mock.method(globalThis, 'fetch', provider(0.003));
  let writes = 0;
  let data: import('../src/provider-costs.ts').Snapshot | null = null;
  const env = {
    ...access,
    REPLICATE_READ: 'private-sentinel',
    VESUNA_COSTS: {
      async get() {
        return data;
      },
      async put(key: string, value: string) {
        assert.equal(key, 'cloud-v1');
        assert.ok(!value.includes('private-sentinel'));
        writes++;
        data = JSON.parse(value);
      },
    },
  };
  const trigger = async (minutes: number) => collector.scheduled({ scheduledTime: 1000000 + minutes * 60000 }, env);
  await trigger(0);
  await trigger(5);
  assert.equal(writes, 1);
  get.mock.mockImplementation(async () => new Response(null, { status: 403 }));
  await trigger(15);
  assert.equal(writes, 2);
  get.mock.mockImplementation(provider(0.003));
  await trigger(20);
  assert.equal(writes, 3);
  assert.equal(compare(publication, job, (await env.VESUNA_COSTS.get()) ?? undefined, Date.now())?.status, 'match');
});

test('draft rates stay separate from direct charges and cannot cover future predictions', async () => {
  const snapshot = await refresh(access, undefined, provider(0.003, true));
  const now = Date.parse('2026-12-28T00:00:00Z');
  snapshot.checkedAt = now;
  snapshot.invoice = { unit: 4000, draft: true, downloadedAt: now - 1 };
  const result = compare(publication, job, snapshot, now)!;
  assert.equal(result.status, 'different');
  assert.equal(result.rows[0]?.source, 'request_log');
  assert.equal(result.rows[1]?.source, 'invoice_rate');
  assert.equal(result.rows[1]?.costMicros, 4000);
  snapshot.invoice.downloadedAt = Date.parse('2026-12-27T12:00:00Z');
  assert.equal(compare(publication, job, snapshot, now)?.rows[1]?.source, 'public_rate');
  snapshot.invoice.downloadedAt = now - 7200001;
  assert.equal(compare(publication, job, snapshot, now)?.rows[1]?.source, 'public_rate');
  snapshot.invoice.downloadedAt = now + 1;
  assert.equal(compare(publication, job, snapshot, now)?.rows[1]?.source, 'public_rate');
});

test('statement model estimate survives missing invoices and stays distinct from final rates', async () => {
  const snapshot = await refresh(access, undefined, provider(0.003, true));
  const now = Date.parse('2026-12-28T00:00:00Z');
  snapshot.checkedAt = now;
  const result = () => compare(publication, job, snapshot, now)!;
  assert.equal(result().replicateEstimate?.estimatedMicros, 6000);
  assert.equal(result().replicateEstimate?.archivedImages, 2);
  assert.equal(result().replicateEstimate?.invoiceComparison, 'unavailable');
  snapshot.invoice = { unit: 4000, draft: false, downloadedAt: now - 100 };
  assert.equal(result().replicateEstimate?.invoiceComparison, 'different');
  assert.equal(result().replicateEstimate?.estimatedMicros, 6000);
  assert.equal(result().status, 'different');
  snapshot.unitMicros = null;
  assert.equal(result().replicateEstimate, undefined);
});
