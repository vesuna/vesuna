import assert from 'node:assert/strict';
import { test } from 'node:test';
import { request } from '../scripts/frameworks/budget.ts';
import { asset, network } from '../scripts/octio.ts';
import { recipient, research, terms } from '../scripts/zolva.ts';
import { openDb } from './helpers.ts';
import { startApp } from './http-helpers.ts';

function quote(url: string, patch: object = {}) {
  const accepted = {
    asset,
    network,
    amount: url.endsWith('scan') ? '20000' : '30000',
    payTo: recipient,
    maxTimeoutSeconds: 300,
    extra: { name: 'Global Dollar', version: '1' },
    scheme: 'exact',
    ...patch,
  };
  return new Response(null, {
    status: 402,
    headers: { 'payment-required': Buffer.from(JSON.stringify({ x402Version: 2, resource: { url }, accepts: [accepted] })).toString('base64') },
  });
}
test('Zolva rejects changed asset, network, recipient or price before payment', async () => {
  for (const patch of [{ network: 'eip155:1' }, { asset: recipient }, { payTo: asset }, { amount: '30001' }, { maxTimeoutSeconds: 0 }]) {
    await assert.rejects(
      terms('NVDA', async (url) => quote(String(url), patch)),
      /terms/,
    );
  }
});
test('Zolva uses a single budget and never signs the third backtest with a simulated seller', async (t) => {
  const db = openDb();
  const app = await startApp(db, { selfServe: true });
  const origin = app.url;
  t.after(async () => {
    await app.close();
    await db.end();
  });
  const w = await fetch(origin + '/v1/workspaces', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Automated check: Zolva' }),
  });
  const token = (await w.json()).tokens.operator;
  const {
    data: { jobId },
  } = await request(origin, token, '', { policyId: 'caller-reported', providers: 'zolva', limitMicros: '100000', clientRef: 'zolva-test' });
  const quotes: string[] = [],
    paid: string[] = [],
    signed: string[] = [],
    verified: string[] = [];
  const http: typeof fetch = async (url, init) => {
    const signature = new Headers(init?.headers).get('payment-signature');
    const symbol = init?.body ? JSON.parse(String(init.body)).markets[0] : 'scan';
    assert.equal(init?.method, symbol === 'scan' ? 'GET' : 'POST');
    if (!signature) {
      quotes.push(symbol);
      return quote(String(url));
    }
    paid.push(symbol);
    const transaction = '0x' + String(paid.length).repeat(64);
    return Response.json(
      symbol === 'scan'
        ? {
            markets: [
              { symbol: 'BTC', zscore48h: -1 },
              { symbol: 'ETH', zscore48h: -2 },
              { symbol: 'NVDA', zscore48h: -3 },
            ],
          }
        : { result: { returnPct: 1 } },
      { headers: { 'payment-response': Buffer.from(JSON.stringify({ transaction, network, success: true })).toString('base64') } },
    );
  };
  await research(
    { jobId, origin, token },
    asset,
    async (label, typed) => {
      assert.equal(typed.message.to, recipient);
      signed.push(label);
      return '0x' + '11'.repeat(65);
    },
    http,
    async (_hash, _from, amount) => {
      verified.push(amount);
    },
  );
  assert.deepEqual(quotes, ['scan', 'NVDA', 'ETH', 'BTC']);
  assert.deepEqual(paid, quotes.slice(0, 3));
  assert.deepEqual(signed, ['Market scan', 'Backtest NVDA', 'Backtest ETH']);
  assert.deepEqual(verified, ['20000', '30000', '30000']);
  const { data } = await request(origin, token, '/' + jobId + '/statement');
  assert.equal(data.totals.confirmedMicros, '80000');
  assert.equal(data.totals.availableMicros, '20000');
  assert.equal(data.operations[3].reason, 'over_limit');
  assert.equal(data.operations[3].dispatches, 0);
});
