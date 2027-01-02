import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { request } from './frameworks/budget.ts';
import { terms } from './zolva.ts';

if (process.argv[2] !== '--publish-hold-test') throw Error('Pass --publish-hold-test for a no-payment reservation check.');
const origin = 'https://vesuna.app';
const symbols = [undefined, 'NVDA', 'ETH', 'BTC'];
const quotes = await Promise.all(symbols.map((symbol) => terms(symbol)));
const workspace = await fetch(`${origin}/v1/workspaces`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'Vesuna team: Zolva quote test (no payment)' }),
});
assert.ok(workspace.ok);
const { tokens } = await workspace.json();
const {
  data: { jobId },
} = await request(origin, tokens.operator, '', { policyId: 'caller-reported', clientRef: 'zolva-quotes', providers: 'zolva', limitMicros: '100000' });
writeFileSync(`${process.env.HOME}/.config/vesuna/zolva-${jobId}.json`, JSON.stringify({ jobId, tokens }), { mode: 0o600, flag: 'wx' });
const path = `/${jobId}`;
const holds: string[] = [];
try {
  for (const [index, q] of quotes.entries()) {
    const symbol = symbols[index];
    const { data: op } = await request(
      origin,
      tokens.operator,
      `${path}/reservations`,
      {
        provider: 'zolva',
        label: symbol ? `Backtest ${symbol}` : 'Market scan',
        tool: symbol ? 'backtest' : 'scan',
        maxMicros: q.amount,
        expiresInSeconds: Math.floor(q.expires - Date.now() / 1000),
      },
      `zolva-quote-${index}`,
    );
    if (op.decision === 'allowed') holds.push(op.operationId);
    assert.equal(op.decision, index === 3 ? 'blocked' : 'allowed');
    if (index === 3) assert.equal(op.reason, 'over_limit');
  }
} finally {
  for (const id of holds) await request(origin, tokens.operator, `${path}/operations/${id}/release`, {});
}
const { data } = await request(origin, tokens.operator, `${path}/statement`);
assert.deepEqual(
  data.operations.map((o: { state: string }) => o.state),
  ['released', 'released', 'released', 'denied'],
);
assert.equal(data.operations[3].dispatches, 0);
assert.equal(data.totals.confirmedMicros, '0');
assert.equal(data.totals.releasedMicros, '80000');
const { data: pub } = await request(origin, tokens.owner, `${path}/publication`, {});
console.log(pub.url);
