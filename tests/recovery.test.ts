import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { beginDispatch, cancelJob, confirmNoCharge, getStatement, requestOperation } from '../src/ledger/ledger.ts';
import { reconcile, runOperation } from '../src/runner.ts';
import { clock, NOW, openDb, request, world } from './helpers.ts';

const db = openDb();
after(() => db.end());

test('C11 a lost reply keeps the hold, and a restarted worker does not send the request again', async () => {
  const w = await world(db, 500_000n, { behaviors: { call: 'accept_then_timeout' } });
  const first = await runOperation(db, w.operator, w.job.id, request('lookup', 100_000n), w.model, clock());
  assert.equal(first.outcome, 'unknown');
  assert.equal(w.model.calls.length, 1);

  // The restarted worker repeats the same request with the same key.
  const retry = await runOperation(db, w.operator, w.job.id, request('lookup', 100_000n), w.model, clock());
  assert.equal(retry.outcome, 'not_dispatched');
  assert.equal(retry.reason, 'already_unknown');
  assert.equal(retry.operation.id, first.operation.id);
  assert.equal(w.model.calls.length, 1);

  const statement = await getStatement(db, w.operator, w.job.id);
  assert.equal(statement.heldMicros, 100_000n);
  assert.equal(statement.confirmedMicros, 0n);
  assert.equal(statement.availableMicros, 400_000n);
  assert.equal(statement.lines[0]!.state, 'unknown');
});

test('C12 a confirmed no-charge failure releases the hold once and keeps the reason', async () => {
  const w = await world(db, 500_000n, { behaviors: { call: 'accept_then_timeout' } });
  const first = await runOperation(db, w.operator, w.job.id, request('lookup', 100_000n), w.model, clock());

  const released = await confirmNoCharge(db, w.operator, first.operation.id, 'provider_confirmed_not_billed', NOW);
  const again = await confirmNoCharge(db, w.operator, first.operation.id, 'provider_confirmed_not_billed', NOW);
  assert.equal(released.state, 'released');
  assert.equal(again.releasedMicros, 100_000n);

  const statement = await getStatement(db, w.operator, w.job.id);
  assert.equal(statement.heldMicros, 0n);
  assert.equal(statement.releasedMicros, 100_000n);
  assert.equal(statement.availableMicros, 500_000n);
  assert.equal(statement.lines[0]!.reason, 'provider_confirmed_not_billed');
  const releases = await db.query("SELECT COUNT(*)::int AS n FROM events WHERE job_id = $1 AND type = 'operation.released'", [w.job.id]);
  assert.equal(releases.rows[0].n, 1);
});

test('C13 a late bill for a timed-out request settles once and releases the unused part', async () => {
  const w = await world(db, 500_000n, { prices: { call: 80_000n }, behaviors: { call: 'accept_then_timeout' } });
  const first = await runOperation(db, w.operator, w.job.id, request('lookup', 100_000n), w.model, clock());
  assert.equal(first.outcome, 'unknown');

  const settled = await reconcile(db, w.operator, first.operation, w.model, clock());
  const repeat = await reconcile(db, w.operator, first.operation, w.model, clock());
  assert.equal(settled.state, 'settled');
  assert.equal(repeat.confirmedMicros, 80_000n);
  assert.equal(w.model.calls.length, 1);

  const statement = await getStatement(db, w.operator, w.job.id);
  assert.equal(statement.confirmedMicros, 80_000n);
  assert.equal(statement.releasedMicros, 20_000n);
  assert.equal(statement.heldMicros, 0n);
  assert.equal(statement.availableMicros, 420_000n);
});

test('a provider that reports a no-charge failure releases the hold right away', async () => {
  const w = await world(db, 500_000n, { behaviors: { call: 'fail_no_charge' } });
  const result = await runOperation(db, w.operator, w.job.id, request('lookup', 100_000n), w.model, clock());
  assert.equal(result.outcome, 'released');
  assert.equal(result.reason, 'provider_rejected');
  assert.equal((await getStatement(db, w.operator, w.job.id)).availableMicros, 500_000n);
});

test('C22 a job canceled after the reservation is never dispatched, and the hold is released', async () => {
  const w = await world(db, 500_000n);
  const decision = await requestOperation(db, w.operator, w.job.id, request('queued', 100_000n), NOW);
  await cancelJob(db, w.operator, w.job.id, 'client_withdrew', NOW);

  const permit = await beginDispatch(db, w.operator, decision.operation.id, NOW);
  assert.equal(permit.go, false);
  assert.equal(permit.reason, 'job_canceled_before_dispatch');
  assert.equal(w.model.calls.length, 0);

  const statement = await getStatement(db, w.operator, w.job.id);
  assert.equal(statement.status, 'canceled');
  assert.equal(statement.heldMicros, 0n);
  assert.equal(statement.releasedMicros, 100_000n);
  assert.equal(statement.lines[0]!.dispatchAttempts, 0);
});

test('a job canceled while a request is in flight keeps that hold until the provider answers', async () => {
  const w = await world(db, 500_000n, { behaviors: { call: 'accept_then_timeout' } });
  const first = await runOperation(db, w.operator, w.job.id, request('lookup', 100_000n), w.model, clock());
  await cancelJob(db, w.operator, w.job.id, 'client_withdrew', NOW);
  assert.equal((await getStatement(db, w.operator, w.job.id)).heldMicros, 100_000n);

  await reconcile(db, w.operator, first.operation, w.model, clock());
  assert.equal((await getStatement(db, w.operator, w.job.id)).confirmedMicros, 100_000n);
});
