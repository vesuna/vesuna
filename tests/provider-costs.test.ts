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
    return Response.json({ id, model, status: 'succeeded', output: removed ? null : ['https://example.org/image'], data_removed: removed });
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
