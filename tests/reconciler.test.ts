import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Registry } from '../src/adapters/registry.ts';
import { csvCell, publicReason, toCsv } from '../src/core/export.ts';
import { beginDispatch, getStatement, listEvents, requestOperation } from '../src/ledger/ledger.ts';
import { runOperation } from '../src/runner.ts';
import { reconcileOnce } from '../src/worker/reconciler.ts';
import { at, clock, NOW, openDb, request, type World, world } from './helpers.ts';

const db = openDb();
after(() => db.end());

const registryOf = (w: World): Registry => new Map([['model', { adapter: w.model, kind: 'test-double' as const, destination: 'test' }]]);

// Each pass is scoped to the test's own workspace, because other test files share this database.
test('the worker settles an unknown outcome from the provider record without sending it again', async () => {
  const w = await world(db, 500_000n, { prices: { call: 80_000n }, behaviors: { call: 'accept_then_timeout' } });
  const lost = await runOperation(db, w.operator, w.job.id, request('lookup', 100_000n), w.model, clock());
  assert.equal(lost.outcome, 'unknown');

  const first = await reconcileOnce(db, registryOf(w), { now: at(1), workspaceId: w.job.workspaceId });
  const second = await reconcileOnce(db, registryOf(w), { now: at(2), workspaceId: w.job.workspaceId });
  assert.deepEqual(first, { checked: 1, settled: 1, released: 0, stillUnknown: 0 });
  assert.equal(second.checked, 0);

  const statement = await getStatement(db, w.operator, w.job.id);
  assert.deepEqual([statement.confirmedMicros, statement.releasedMicros, statement.heldMicros], [80_000n, 20_000n, 0n]);
  assert.equal(w.model.calls.length, 1);
  const settled = (await listEvents(db, w.operator, w.job.id)).filter((event) => event.type === 'operation.settled');
  assert.equal(settled.length, 1);
  assert.equal(settled[0]!.actorId, 'system:reconciler');
});

test('a dispatch abandoned by a dead process is picked up once it is stale, and a fresh one is left alone', async () => {
  const w = await world(db, 500_000n, { prices: { call: 100_000n } });
  const decision = await requestOperation(db, w.operator, w.job.id, request('crashed', 100_000n), NOW);
  await beginDispatch(db, w.operator, decision.operation.id, NOW);
  // The provider accepted the request, then the process died before recording the bill.
  await w.model.dispatch({ idempotencyKey: decision.operation.id, operationId: decision.operation.id, tool: 'call', maxMicros: 100_000n });

  await reconcileOnce(db, registryOf(w), { now: at(1), staleAfterMs: 120_000, workspaceId: w.job.workspaceId });
  assert.equal((await getStatement(db, w.operator, w.job.id)).lines[0]!.state, 'held');

  await reconcileOnce(db, registryOf(w), { now: at(5), staleAfterMs: 120_000, workspaceId: w.job.workspaceId });
  const statement = await getStatement(db, w.operator, w.job.id);
  assert.deepEqual([statement.lines[0]!.state, statement.confirmedMicros, statement.heldMicros], ['settled', 100_000n, 0n]);
  assert.equal(w.model.calls.length, 1);
});

test('when the provider has no record, the hold stays', async () => {
  const w = await world(db, 500_000n);
  const decision = await requestOperation(db, w.operator, w.job.id, request('vanished', 100_000n), NOW);
  await beginDispatch(db, w.operator, decision.operation.id, NOW);

  await reconcileOnce(db, registryOf(w), { now: at(10), workspaceId: w.job.workspaceId });
  const statement = await getStatement(db, w.operator, w.job.id);
  assert.deepEqual([statement.lines[0]!.state, statement.lines[0]!.reason, statement.heldMicros], ['unknown', 'worker_interrupted', 100_000n]);
  assert.equal(w.model.calls.length, 0);
});

test('CSV cells that a spreadsheet would execute are made inert, and real numbers stay numbers', () => {
  assert.equal(csvCell('=1+1'), "'=1+1");
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell('-1'), "'-1");
  assert.equal(csvCell('@cmd'), "'@cmd");
  assert.equal(csvCell('  =1+1'), "'  =1+1");
  assert.equal(csvCell('\t=1+1'), "'\t=1+1");
  assert.equal(csvCell('plain, "quoted"'), '"plain, ""quoted"""');
  assert.equal(csvCell('line\nbreak'), '"line\nbreak"');
  assert.equal(csvCell(-30_000n), '-30000');
  assert.equal(csvCell(null), '');
  assert.equal(
    toCsv([
      ['a', 1],
      ['=b', 2n],
    ]),
    "a,1\r\n'=b,2\r\n",
  );
});

test('only reasons written by this service leave it unchanged', () => {
  for (const known of ['over_limit', 'job_frozen', 'quote_expired_before_dispatch', 'already_unknown', 'local_runner_unavailable']) {
    assert.equal(publicReason(known), known);
  }
  assert.equal(publicReason('Bearer sk-live-123 was rejected'), 'provider_reported_failure');
  assert.equal(publicReason('client_withdrew', 'operator_note_withheld'), 'operator_note_withheld');
  assert.equal(publicReason(null), null);
});
