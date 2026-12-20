import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { LedgerError } from '../src/core/errors.ts';
import { ceilMicros, parseMicros, parseUsd } from '../src/core/money.ts';
import { replayMarketBrief } from '../src/fixtures/market-brief.ts';
import { beginDispatch, getStatement, requestOperation, settle, tableBalance } from '../src/ledger/ledger.ts';
import { runOperation } from '../src/runner.ts';
import { clock, counts, NOW, openDb, request, world } from './helpers.ts';

const db = openDb();
after(() => db.end());

const isError = (kind: string, reason: string) => (error: unknown) => error instanceof LedgerError && error.kind === kind && error.reason === reason;

test('C01 reserve 200000, settle 180000: 180000 confirmed, 20000 released, 320000 available', async () => {
  const w = await world(db, 500_000n);
  const decision = await requestOperation(db, w.operator, w.job.id, request('model', 200_000n), NOW);
  assert.equal(decision.outcome, 'reserved');
  assert.equal(decision.availableMicros, 300_000n);

  await beginDispatch(db, w.operator, decision.operation.id, NOW);
  const settled = await settle(db, w.operator, decision.operation.id, { providerRequestId: 'p-1', chargedMicros: 180_000n }, NOW);
  assert.equal(settled.operation.confirmedMicros, 180_000n);
  assert.equal(settled.operation.releasedMicros, 20_000n);

  const statement = await getStatement(db, w.operator, w.job.id);
  assert.equal(statement.confirmedMicros, 180_000n);
  assert.equal(statement.releasedMicros, 20_000n);
  assert.equal(statement.heldMicros, 0n);
  assert.equal(statement.availableMicros, 320_000n);
});

test('C02 the $0.50 replay blocks the third request with 70000 left and zero dispatches', async () => {
  const replay = await replayMarketBrief(db, 500_000n, NOW);
  assert.deepEqual(
    replay.steps.map((step) => step.outcome),
    ['settled', 'settled', 'denied'],
  );
  const blocked = replay.steps[2]!;
  assert.equal(blocked.reason, 'over_limit');
  assert.equal(blocked.availableAfterDecisionMicros, 70_000n);
  assert.equal(blocked.dispatches, 0);
  assert.equal(replay.totalDispatches, 2);
  assert.equal(replay.statement.confirmedMicros, 430_000n);
  assert.equal(replay.statement.releasedMicros, 20_000n);
  assert.equal(replay.statement.availableMicros, 70_000n);
  assert.equal(replay.statement.rejectedCount, 1);
});

test('C03 the $0.53 replay lets the same request through: one dispatch, zero available', async () => {
  const first = await replayMarketBrief(db, 500_000n, NOW);
  const second = await replayMarketBrief(db, 530_000n, NOW);
  assert.notEqual(first.jobId, second.jobId);
  assert.deepEqual(
    second.steps.map((step) => step.outcome),
    ['settled', 'settled', 'settled'],
  );
  assert.equal(second.steps[2]!.dispatches, 1);
  assert.equal(second.steps[2]!.confirmedMicros, 100_000n);
  assert.equal(second.totalDispatches, 3);
  assert.equal(second.statement.confirmedMicros, 530_000n);
  assert.equal(second.statement.availableMicros, 0n);
  // The earlier run is a separate job and keeps its own result.
  assert.equal(first.statement.confirmedMicros, 430_000n);
});

test('replays at $0.44, $0.60 and $0.30 follow the ledger, not a script', async () => {
  const tight = await replayMarketBrief(db, 440_000n, NOW);
  assert.deepEqual(
    tight.steps.map((step) => step.outcome),
    ['settled', 'settled', 'denied'],
  );
  assert.equal(tight.statement.availableMicros, 10_000n);

  const roomy = await replayMarketBrief(db, 600_000n, NOW);
  assert.deepEqual(
    roomy.steps.map((step) => step.outcome),
    ['settled', 'settled', 'settled'],
  );
  assert.equal(roomy.statement.availableMicros, 70_000n);

  const early = await replayMarketBrief(db, 300_000n, NOW);
  assert.deepEqual(
    early.steps.map((step) => step.outcome),
    ['settled', 'denied', 'not_attempted'],
  );
  assert.equal(early.steps[1]!.label, 'Market data');
  assert.equal(early.steps[1]!.availableAfterDecisionMicros, 120_000n);
  assert.equal(early.totalDispatches, 1);
});

test('C04 with 70000 available, 70001 is denied and 70000 is allowed', async () => {
  const w = await world(db, 70_000n, { prices: { call: 70_000n } });
  const over = await runOperation(db, w.operator, w.job.id, request('over', 70_001n), w.model, clock());
  assert.equal(over.outcome, 'denied');
  assert.equal(over.reason, 'over_limit');
  assert.equal(w.model.calls.length, 0);

  const exact = await runOperation(db, w.operator, w.job.id, request('exact', 70_000n), w.model, clock());
  assert.equal(exact.outcome, 'settled');
  assert.equal(w.model.calls.length, 1);
  assert.equal((await getStatement(db, w.operator, w.job.id)).availableMicros, 0n);
});

test('C05 an estimate of 70000.1 becomes a 70001 maximum and is denied against 70000', async () => {
  const w = await world(db, 70_000n);
  const result = await runOperation(db, w.operator, w.job.id, request('estimate', ceilMicros('70000.1')), w.model, clock());
  assert.equal(result.operation.quoteMaxMicros, 70_001n);
  assert.equal(result.outcome, 'denied');
  assert.equal(w.model.calls.length, 0);
});

test('C06 invalid amounts and currencies are rejected without touching the ledger', async () => {
  const w = await world(db, 500_000n);
  const before = await counts(db, w.job.id);
  // Excess precision as text, the way a caller would send it: a seventh decimal of a dollar, a fraction of a microdollar.
  for (const text of ['0.0000001', '0.5000001']) assert.throws(() => parseUsd(text), LedgerError);
  for (const text of ['1.5', '70000.1', '-1', '1e3']) assert.throws(() => parseMicros(text), LedgerError);
  const bad = [
    request('negative', -1n),
    request('zero', 0n),
    request('overflow', 10n ** 30n),
    request('float', 1.5 as unknown as bigint),
    request('unbounded', null),
    request('foreign', 100_000n, { currency: 'EUR' }),
    request('', 100_000n),
  ];
  for (const item of bad) {
    await assert.rejects(
      runOperation(db, w.operator, w.job.id, item, w.model, clock()),
      (error) => error instanceof LedgerError && error.kind === 'validation',
    );
  }
  assert.deepEqual(await counts(db, w.job.id), before);
  assert.equal(w.model.calls.length, 0);
});

test('C09 a different payload under a used key is a conflict and the first decision stands', async () => {
  const w = await world(db, 500_000n);
  const first = await runOperation(db, w.operator, w.job.id, request('same-key', 100_000n), w.model, clock());
  const before = await counts(db, w.job.id);

  await assert.rejects(runOperation(db, w.operator, w.job.id, request('same-key', 150_000n), w.model, clock()), isError('conflict', 'key_reused'));

  assert.deepEqual(await counts(db, w.job.id), before);
  assert.equal(w.model.calls.length, 1);
  const again = await requestOperation(db, w.operator, w.job.id, request('same-key', 100_000n), NOW);
  assert.equal(again.replayed, true);
  assert.equal(again.operation.id, first.operation.id);
  assert.equal(again.operation.confirmedMicros, 100_000n);
});

test('a denied request keeps its answer under the same key and costs nothing', async () => {
  const w = await world(db, 50_000n);
  const first = await runOperation(db, w.operator, w.job.id, request('too-big', 100_000n), w.model, clock());
  const second = await runOperation(db, w.operator, w.job.id, request('too-big', 100_000n), w.model, clock());
  assert.equal(first.outcome, 'denied');
  assert.equal(second.operation.id, first.operation.id);
  const statement = await getStatement(db, w.operator, w.job.id);
  assert.equal(statement.confirmedMicros, 0n);
  assert.equal(statement.heldMicros, 0n);
  assert.equal(statement.availableMicros, 50_000n);
  assert.equal(statement.rejectedCount, 1);
});

test('C10 the same completion delivered twice leaves exactly one charge', async () => {
  const w = await world(db, 500_000n);
  const decision = await requestOperation(db, w.operator, w.job.id, request('bill', 200_000n), NOW);
  await beginDispatch(db, w.operator, decision.operation.id, NOW);
  const bill = { providerRequestId: 'p-9', chargedMicros: 180_000n };

  const first = await settle(db, w.operator, decision.operation.id, bill, NOW);
  const second = await settle(db, w.operator, decision.operation.id, bill, NOW);
  assert.equal(first.replayed, false);
  assert.equal(second.replayed, true);
  await assert.rejects(settle(db, w.operator, decision.operation.id, { ...bill, chargedMicros: 190_000n }, NOW), isError('conflict', 'settlement_mismatch'));

  const statement = await getStatement(db, w.operator, w.job.id);
  assert.equal(statement.confirmedMicros, 180_000n);
  assert.equal(statement.releasedMicros, 20_000n);
  const settledEvents = await db.query("SELECT COUNT(*)::int AS n FROM events WHERE job_id = $1 AND type = 'operation.settled'", [w.job.id]);
  assert.equal(settledEvents.rows[0].n, 1);
});

test('C14 an expired or unbounded quote never reaches the provider', async () => {
  const w = await world(db, 500_000n);
  const expired = await runOperation(db, w.operator, w.job.id, request('stale', 100_000n, { quoteExpiresAt: NOW }), w.model, clock());
  assert.equal(expired.outcome, 'denied');
  assert.equal(expired.reason, 'quote_expired');

  await assert.rejects(runOperation(db, w.operator, w.job.id, request('open-ended', null), w.model, clock()), isError('validation', 'quote_unbounded'));

  // A quote that expires between the reservation and the dispatch is released, not sent.
  const decision = await requestOperation(db, w.operator, w.job.id, request('late', 100_000n), NOW);
  const permit = await beginDispatch(db, w.operator, decision.operation.id, new Date('2026-01-15T14:00:00.000Z'));
  assert.equal(permit.go, false);
  assert.equal(permit.reason, 'quote_expired_before_dispatch');

  assert.equal(w.model.calls.length, 0);
  assert.equal((await getStatement(db, w.operator, w.job.id)).availableMicros, 500_000n);
});

test('C15 an invoice above the reservation is recorded in full and freezes the job', async () => {
  const w = await world(db, 500_000n, { prices: { call: 130_000n } });
  const result = await runOperation(db, w.operator, w.job.id, request('pricey', 100_000n), w.model, clock());
  assert.equal(result.outcome, 'frozen');
  assert.equal(result.operation.confirmedMicros, 130_000n);

  const statement = await getStatement(db, w.operator, w.job.id);
  assert.equal(statement.status, 'frozen');
  assert.equal(statement.confirmedMicros, 130_000n);
  assert.deepEqual(statement.incidents, [{ operationId: result.operation.id, reservedMicros: 100_000n, chargedMicros: 130_000n, excessMicros: 30_000n }]);

  const next = await runOperation(db, w.operator, w.job.id, request('after-freeze', 100_000n), w.model, clock());
  assert.equal(next.outcome, 'denied');
  assert.equal(next.reason, 'job_frozen');
  assert.equal(w.model.calls.length, 1);
});

test('an overcharge past the limit shows a negative balance instead of hiding it', async () => {
  const w = await world(db, 100_000n, { prices: { call: 130_000n } });
  await runOperation(db, w.operator, w.job.id, request('pricey', 100_000n), w.model, clock());
  assert.equal((await getStatement(db, w.operator, w.job.id)).availableMicros, -30_000n);
});

test('providers and tools outside the job policy are denied before dispatch', async () => {
  const w = await world(db, 500_000n);
  const provider = await runOperation(db, w.operator, w.job.id, request('p', 100_000n, { provider: 'unlisted' }), w.model, clock());
  const tool = await runOperation(db, w.operator, w.job.id, request('t', 100_000n, { tool: 'unlisted' }), w.model, clock());
  assert.equal(provider.reason, 'provider_not_approved');
  assert.equal(tool.reason, 'tool_not_allowed');
  assert.equal(w.model.calls.length, 0);
});

test('the journal-derived statement agrees with the operation rows', async () => {
  const w = await world(db, 500_000n, { behaviors: { call: 'ok' } });
  await runOperation(db, w.operator, w.job.id, request('a', 150_000n), w.model, clock());
  await requestOperation(db, w.operator, w.job.id, request('b', 200_000n), NOW);
  await runOperation(db, w.operator, w.job.id, request('c', 400_000n), w.model, clock());

  const statement = await getStatement(db, w.operator, w.job.id);
  const table = await tableBalance(db, w.operator, w.job.id);
  assert.equal(statement.confirmedMicros, table.confirmed);
  assert.equal(statement.heldMicros, table.held);
  assert.equal(statement.availableMicros, table.available);
  assert.equal(statement.confirmedMicros, 100_000n);
  assert.equal(statement.heldMicros, 200_000n);
  assert.equal(statement.availableMicros, 200_000n);
});

test('margin after API charges needs both a fee and fully reconciled costs', async () => {
  const noFee = await world(db, 500_000n);
  await runOperation(db, noFee.operator, noFee.job.id, request('a', 100_000n), noFee.model, clock());
  const first = await getStatement(db, noFee.operator, noFee.job.id);
  assert.equal(first.marginAfterApiChargesMicros, null);
  assert.equal(first.marginUnavailableReason, 'client_fee_unknown');

  const withFee = await world(db, 500_000n, { job: { clientFeeMicros: 2_000_000n } });
  await requestOperation(db, withFee.operator, withFee.job.id, request('held', 100_000n), NOW);
  assert.equal((await getStatement(db, withFee.operator, withFee.job.id)).marginUnavailableReason, 'charges_pending');

  const reconciled = await world(db, 500_000n, { job: { clientFeeMicros: 2_000_000n } });
  await runOperation(db, reconciled.operator, reconciled.job.id, request('a', 100_000n), reconciled.model, clock());
  assert.equal((await getStatement(db, reconciled.operator, reconciled.job.id)).marginAfterApiChargesMicros, 1_900_000n);
});

test('events cannot be rewritten or deleted', async () => {
  const w = await world(db, 500_000n);
  await assert.rejects(db.query("UPDATE events SET type = 'edited' WHERE job_id = $1", [w.job.id]), /append-only/);
  await assert.rejects(db.query('DELETE FROM events WHERE job_id = $1', [w.job.id]), /append-only/);
  await assert.rejects(db.query('TRUNCATE events'), /append-only/);
});
