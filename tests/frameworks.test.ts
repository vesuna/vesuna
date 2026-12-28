import assert from 'node:assert/strict';
import test from 'node:test';
import { request, withBudget } from '../scripts/frameworks/budget.ts';
import { names, runExample } from '../scripts/frameworks/demo.ts';
import { openDb } from './helpers.ts';
import { startApp } from './http-helpers.ts';

async function fixture(t: test.TestContext) {
  const db = openDb();
  const app = await startApp(db, { selfServe: true });
  t.after(async () => {
    await app.close();
    await db.end();
  });
  const { tokens } = await (
    await fetch(app.url + '/v1/workspaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Automated check SDK' }),
    })
  ).json();
  return { origin: app.url, token: String(tokens.operator) };
}
for (const name of names)
  test(name + ' uses a native tool to settle once and stop a second call', async (t) => {
    const { origin, token } = await fixture(t);
    const result = await runExample(
      name,
      origin,
      token,
      async (ticket) => {
        assert.equal(ticket, 'My invoice is missing.');
        return { providerRequestId: 'local-123', chargedMicros: '51', output: 'Billing' };
      },
      () => {},
    );
    assert.equal(result.calls, 1);
    assert.match(JSON.stringify(result.first), /"decision":"settled"/);
    assert.match(JSON.stringify(result.second), /"decision":"blocked"/);
    assert.ok(!JSON.stringify(result).includes(token));
  });

test('replays, uncertain outcomes and concurrent reservations cannot trigger an extra provider call', async (t) => {
  const { origin, token } = await fixture(t);
  const { data } = await request(origin, token, '', { policyId: 'caller-reported', providers: 'example', limitMicros: '1000', clientRef: 'concurrency' });
  const budget = {
    origin,
    token,
    jobId: data.jobId,
    provider: 'example',
    requestId: 'step-1234',
    label: 'classification',
    tool: 'classify',
    maxMicros: '1000',
  };
  let calls = 0;
  const invoke = async () => {
    calls++;
    throw Error('sensitive provider details');
  };
  const results = await Promise.allSettled([withBudget(budget, invoke), withBudget({ ...budget, requestId: 'step-5678' }, invoke)]);
  assert.equal(results.filter((x) => x.status === 'rejected').length, 1);
  const failure = results.find((x) => x.status === 'rejected');
  assert.match(failure?.reason.message, /Check job/);
  assert.doesNotMatch(failure?.reason.message, /sensitive/);
  const again = await Promise.all(['step-1234', 'step-5678'].map((requestId) => withBudget({ ...budget, requestId }, invoke)));
  assert.deepEqual(again.map((r) => r.decision).sort(), ['blocked', 'replayed']);
  assert.equal(calls, 1);
  assert.equal((await request(origin, token, '/' + data.jobId + '/statement')).data.totals.heldMicros, '1000');
  await assert.rejects(withBudget({ ...budget, origin: 'https://example.org' }, invoke), /Invalid Vesuna/);
});
