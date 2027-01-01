import assert from 'node:assert/strict';
import { test } from 'node:test';
import { request } from '../scripts/frameworks/budget.ts';
import { asset, network, quote, reserve, seller, url } from '../scripts/octio.ts';
import { openDb } from './helpers.ts';
import { startApp } from './http-helpers.ts';

const entry = { asset, network, scheme: 'exact', payTo: seller, amount: '5813', maxTimeoutSeconds: 65, extra: { name: 'Global Dollar', version: '1' } };
function offer(patch: object = {}) {
  const accepts = [
    { ...entry, network: 'eip155:8453', amount: '3000' },
    { ...entry, ...patch },
  ];
  return new Response(null, {
    status: 402,
    headers: { 'payment-required': Buffer.from(JSON.stringify({ x402Version: 2, resource: { url }, accepts })).toString('base64') },
  });
}
test('Octio rejects other networks, payees, assets, expired offers and higher prices', async () => {
  for (const patch of [{ network: 'eip155:8453' }, { amount: '5814' }, { asset: seller }, { payTo: asset }, { maxTimeoutSeconds: 0 }]) {
    await assert.rejects(quote(async () => offer(patch)));
  }
});
for (const code of [200, 503])
  test(`Octio with a simulated provider response ${code}`, async (t) => {
    const db = openDb();
    const app = await startApp(db, { selfServe: true });
    t.after(async () => {
      await app.close();
      await db.end();
    });
    const origin = app.url;
    const w = await fetch(`${origin}/v1/workspaces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Octio test' }),
    });
    const token = (await w.json()).tokens.operator;
    const {
      data: { jobId },
    } = await request(origin, token, '', { policyId: 'caller-reported', providers: 'octio', limitMicros: '10000', clientRef: 'octio-test' });
    let quotes = 0,
      paid = 0;
    const http: typeof fetch = async (_, init) => {
      const signature = new Headers(init?.headers).get('payment-signature');
      if (!signature) {
        quotes++;
        return offer();
      }
      paid++;
      assert.equal(JSON.parse(Buffer.from(signature, 'base64').toString()).accepted.network, network);
      return new Response(null, { status: code });
    };
    const first = await reserve({ origin, token, jobId }, 'octio-first', http);
    assert.ok(!first.blocked);
    const pay = () =>
      first.pay(
        asset,
        async () => `0x${'12'.repeat(65)}`,
        async () => `0x${'34'.repeat(32)}`,
      );
    if (code === 200) await pay();
    else await assert.rejects(pay(), /503/);
    await assert.rejects(pay(), /Already used/);
    const next = await reserve({ origin, token, jobId }, 'octio-second', http);
    assert.equal(next.blocked, code === 200);
    if (!next.blocked) await next.release();
    const { data } = await request(origin, token, `/${jobId}/statement`);
    assert.equal(data.totals.confirmedMicros, code === 200 ? '5813' : '0');
    assert.equal(data.totals.heldMicros, '0');
    if (code === 200) assert.equal(data.operations[1].dispatches, 0);
    assert.equal(quotes, 2);
    assert.equal(paid, 1);
  });

import { checkTransfer } from '../scripts/octio.ts';

test('Octio settlement requires exactly one matching USDG transfer by the payer', () => {
  const hash = `0x${'34'.repeat(32)}`;
  const topic = (a: string) => `0x${a.slice(2).padStart(64, '0')}`;
  const log = { address: asset, topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', topic(asset), topic(seller)], data: '0x16b5' };
  const receipt = { status: '0x1', transactionHash: hash, logs: [log] };
  checkTransfer(receipt, hash, asset, '5813');
  assert.throws(() => checkTransfer(receipt, hash, asset, '3000'));
  assert.throws(() => checkTransfer(receipt, hash, seller, '5813'));
  assert.throws(() => checkTransfer({ ...receipt, logs: [log, log] }, hash, asset, '5813'));
});
