import assert from 'node:assert/strict';
import { test } from 'node:test';
import { estimate, summarize } from '../examples/moth/summary.ts';
import { request } from '../scripts/frameworks/budget.ts';
import { openDb } from './helpers.ts';
import { startApp } from './http-helpers.ts';

function catalog() {
  return Response.json({ data: [{ id: 'claude-sonnet-4.6', status: 'available', pricing: { input_usd_per_mtok: '1.350000', output_usd_per_mtok: '6.750000' } }] });
}

test('Moth quotes round up and reject unavailable models', async () => {
  assert.equal(await estimate(50, async () => catalog()), '1688');
  await assert.rejects(estimate(50, async () => Response.json({ data: [] })));
  await assert.rejects(estimate(501));
});

for (const charge of ['941', null, '-1', '1689', '0']) {
  test('Moth summary with charge ' + charge, async (t) => {
    const db = openDb();
    const app = await startApp(db, { selfServe: true });
    t.after(async () => { await app.close(); await db.end(); });
    const origin = app.url;
    const w = await fetch(origin + '/v1/workspaces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Moth SDK test' }) });
    const token = (await w.json()).tokens.operator;
    const { data: { jobId } } = await request(origin, token, '', { policyId: 'caller-reported', providers: 'moth', limitMicros: '1725', clientRef: 'summary-test' });
    let calls = 0;
    const mock: typeof fetch = async (url, init) => {
      if (String(url).endsWith('/models')) return catalog();
      calls++;
      const body = JSON.parse(String(init?.body));
      assert.equal(body.stream, false);
      assert.equal(body.max_tokens, 50);
      return Response.json({ id: 'completion-test', choices: [{ message: { content: 'Closed.' } }] }, { headers: charge === null ? {} : { 'moth-charged-micros': charge } });
    };
    const job = { origin, token, jobId, requestId: 'summary-short' };
    assert.equal((await summarize({ ...job, requestId: 'summary-long' }, 'mock', 500, mock)).decision, 'blocked');
    assert.equal(calls, 0);
    const run = () => summarize(job, 'mock', 50, mock);
    const valid = charge === '941' || charge === '0';
    if (valid) assert.equal((await run()).chargedMicros, charge);
    else await assert.rejects(run(), /Check job/);
    assert.equal((await run()).decision, 'replayed');
    assert.equal(calls, 1);
    const { data } = await request(origin, token, '/' + jobId + '/statement');
    assert.equal(data.totals.confirmedMicros, valid ? charge : '0');
    assert.equal(data.totals.availableMicros, valid ? String(1725 - Number(charge)) : '37');
  });
}
