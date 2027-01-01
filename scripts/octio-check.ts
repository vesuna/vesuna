import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { request } from './frameworks/budget.ts';
import { reserve } from './octio.ts';

if (process.argv[2] !== '--publish-hold-test') throw Error('Pass --publish-hold-test to publish a zero-payment check.');
const origin = 'https://vesuna.app';
const workspace = await fetch(`${origin}/v1/workspaces`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'Vesuna team: Octio reservation test (no payment)' }),
});
assert.ok(workspace.ok);
const { tokens } = await workspace.json();
const {
  data: { jobId },
} = await request(origin, tokens.operator, '', { policyId: 'caller-reported', clientRef: 'octio-hold-test', providers: 'octio', limitMicros: '10000' });
writeFileSync(`${process.env.HOME}/.config/vesuna/octio-${jobId}.json`, JSON.stringify({ tokens, jobId }), { mode: 0o600, flag: 'wx' });
const job = { jobId, origin, token: tokens.operator };
const first = await reserve(job, 'octio-first');
assert.ok(!first.blocked);
try {
  const next = await reserve(job, 'octio-second');
  if (!next.blocked) {
    await next.release();
    throw Error('Both fit');
  }
} finally {
  await first.release();
}
const { data } = await request(origin, tokens.operator, `/${jobId}/statement`);
assert.deepEqual(
  data.operations.map((o: { state: string; dispatches: number }) => [o.state, o.dispatches]),
  [
    ['released', 1],
    ['denied', 0],
  ],
);
const { data: pub } = await request(origin, tokens.owner, `/${jobId}/publication`, {});
console.log(pub.url);
