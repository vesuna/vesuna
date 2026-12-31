import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb } from './helpers.ts';
import { key, startApp, Visitor } from './http-helpers.ts';

test('Concurrent simulations reserve against one job, report actual dispatches and isolate statements', async (t) => {
  const db = openDb();
  const app = await startApp(db);
  t.after(async () => {
    await app.close();
    await db.end();
  });
  const visitor = new Visitor(app);
  const other = new Visitor(app);
  await visitor.open();
  await other.open();
  const run = (scenarioId: string, limit: string, id = key()) => visitor.run(limit, id, { body: { scenarioId } });
  for (const [scenario, limit, calls, available] of [
    ['parallel-brief', '500000', 2, '70000'],
    ['parallel-brief', '530000', 3, '0'],
    ['parallel-brief', '440000', 1, '260000'],
    ['worker-race', '100000', 1, '0'],
    ['worker-race', '90000', 0, '90000'],
    ['worker-race', '200000', 2, '0'],
  ] as const) {
    const id = key();
    const response = await run(scenario, limit, id);
    assert.equal(response.status, 201, response.text);
    const j = response.json;
    assert.equal(j.scenario.id, scenario);
    assert.equal(j.totals.availableMicros, available);
    assert.equal(j.totals.heldMicros, '0');
    assert.equal(
      j.operations.reduce((sum: number, o: { dispatches: number }) => sum + o.dispatches, 0),
      calls,
    );
    assert.equal(j.events.filter((e: { type: string }) => e.type === 'settled').length, calls);
    if (scenario === 'worker-race' && calls === 1)
      assert.deepEqual(
        j.events.map((e: { type: string }) => e.type),
        ['reserved', 'denied', 'settled'],
      );
    assert.deepEqual((await run(scenario, limit, id)).json, j);
    assert.equal((await run('market-brief', limit, id)).status, 409);
    assert.equal((await fetch(app.url + j.statementUrl, { headers: { cookie: other.cookie } })).status, 404);
  }
});
