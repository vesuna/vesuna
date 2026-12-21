import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { getStatement } from '../src/ledger/ledger.ts';
import { runOperation } from '../src/runner.ts';
import { clock, openDb, request, world } from './helpers.ts';

const db = openDb();
after(() => db.end());

const TRIALS = 100;

test(`C07 two workers race for the last 100000: one hold and one dispatch in each of ${TRIALS} trials`, async () => {
  let violations = 0;
  for (let trial = 0; trial < TRIALS; trial += 1) {
    const w = await world(db, 100_000n);
    // Both calls are started before either is awaited, so their steps are interleaved and only the database's one-at-a-time rule keeps them apart.
    const results = await Promise.all([
      runOperation(db, w.operator, w.job.id, request('worker-a', 100_000n), w.model, clock()),
      runOperation(db, w.operator, w.job.id, request('worker-b', 100_000n), w.model, clock()),
    ]);
    const outcomes = results.map((result) => result.outcome).sort();
    const statement = await getStatement(db, w.operator, w.job.id);
    const ok =
      outcomes[0] === 'denied' &&
      outcomes[1] === 'settled' &&
      w.model.calls.length === 1 &&
      statement.confirmedMicros === 100_000n &&
      statement.availableMicros === 0n;
    if (!ok) violations += 1;
  }
  console.log(`C07 observed: ${TRIALS} trials, ${violations} violations of the cap or dispatch rule`);
  assert.equal(violations, 0);
});

test('C08 the same body and key from two workers yields one operation and one downstream request', async () => {
  for (let trial = 0; trial < 25; trial += 1) {
    const w = await world(db, 500_000n);
    const [a, b] = await Promise.all([
      runOperation(db, w.operator, w.job.id, request('shared', 100_000n), w.model, clock()),
      runOperation(db, w.operator, w.job.id, request('shared', 100_000n), w.model, clock()),
    ]);
    assert.equal(a.operation.id, b.operation.id);
    assert.equal(w.model.calls.length, 1);
    const statement = await getStatement(db, w.operator, w.job.id);
    assert.equal(statement.lines.length, 1);
    assert.equal(statement.lines[0]!.dispatchAttempts, 1);
    assert.equal(statement.confirmedMicros, 100_000n);
    assert.equal(statement.heldMicros, 0n);
  }
});

test('eight workers with distinct keys never reserve past the limit', async () => {
  const w = await world(db, 350_000n);
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, index) => runOperation(db, w.operator, w.job.id, request(`worker-${index}`, 100_000n), w.model, clock())),
  );
  assert.equal(results.filter((result) => result.outcome === 'settled').length, 3);
  assert.equal(results.filter((result) => result.outcome === 'denied').length, 5);
  assert.equal(w.model.calls.length, 3);
  assert.equal((await getStatement(db, w.operator, w.job.id)).availableMicros, 50_000n);
});
