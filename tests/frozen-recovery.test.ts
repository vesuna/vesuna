import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { LedgerError } from '../src/core/errors.ts';
import type { Actor } from '../src/core/types.ts';
import type { Db } from '../src/ledger/db.ts';
import {
  beginDispatch,
  cancelJob,
  decideAmendment,
  getJob,
  getStatement,
  listEvents,
  requestAmendment,
  requestOperation,
  resumeJob,
  settle,
  tableBalance,
} from '../src/ledger/ledger.ts';
import { at, NOW, openDb, request, world } from './helpers.ts';

const db = openDb();
after(() => db.end());

const refused = (kind: string, reason: string) => (error: unknown) => error instanceof LedgerError && error.kind === kind && error.reason === reason;

/** Reserves, takes the dispatch permit and reports a charge, the way a caller-reported request goes. */
async function charge(database: Db, actor: Actor, jobId: string, key: string, maxMicros: bigint, chargedMicros: bigint) {
  const hold = await hold_(database, actor, jobId, key, maxMicros);
  return settle(database, actor, hold, { providerRequestId: `bill-${key}`, chargedMicros }, NOW);
}

async function hold_(database: Db, actor: Actor, jobId: string, key: string, maxMicros: bigint): Promise<string> {
  const decision = await requestOperation(database, actor, jobId, request(key, maxMicros), NOW);
  assert.equal(decision.outcome, 'reserved', `expected a hold for ${key}, got ${decision.operation.reason}`);
  await beginDispatch(database, actor, decision.operation.id, NOW);
  return decision.operation.id;
}

const resumed = async (jobId: string, actor: Actor) => (await listEvents(db, actor, jobId)).filter((event) => event.type === 'job.resumed');

test('the owner reopens a job frozen by an overcharge, and the charge, the incident and the freeze stay on record', async () => {
  const w = await world(db, 500_000n, { job: { clientFeeMicros: 900_000n } });
  const bill = await charge(db, w.operator, w.job.id, 'pricey', 100_000n, 130_000n);
  assert.equal(bill.overcharged, true);
  assert.equal((await getJob(db, w.operator, w.job.id)).status, 'frozen');
  assert.equal((await getStatement(db, w.operator, w.job.id)).marginUnavailableReason, 'incident_under_review');

  const result = await resumeJob(db, w.owner, w.job.id, { acknowledgedIncidents: 1 }, at(5));
  assert.deepEqual([result.applied, result.job.status, result.job.statusReason, result.acknowledgedIncidents], [true, 'open', null, 1]);
  assert.deepEqual(result.balance, { confirmed: 130_000n, held: 0n, available: 370_000n });

  const statement = await getStatement(db, w.operator, w.job.id);
  assert.deepEqual([statement.status, statement.statusReason], ['open', null]);
  assert.equal(statement.confirmedMicros, 130_000n);
  assert.equal(statement.lines[0]!.confirmedMicros, 130_000n);
  assert.deepEqual(statement.incidents, [{ operationId: bill.operation.id, reservedMicros: 100_000n, chargedMicros: 130_000n, excessMicros: 30_000n }]);
  assert.deepEqual(statement.incidentReviews, [{ decision: 'resumed', incidents: 1, at: at(5).toISOString() }]);
  assert.equal(statement.incidentsAwaitingReview, 0);
  assert.equal(statement.marginAfterApiChargesMicros, 770_000n);
  assert.deepEqual(await tableBalance(db, w.operator, w.job.id), { confirmed: 130_000n, held: 0n, available: 370_000n });

  const types = (await listEvents(db, w.operator, w.job.id)).map((event) => event.type);
  assert.deepEqual(types.slice(-4), ['operation.settled', 'incident.overcharge', 'job.frozen', 'job.resumed']);
  const [event] = await resumed(w.job.id, w.operator);
  assert.equal(event!.actorId, w.owner.actorId);
  assert.deepEqual(event!.payload, {
    reason: 'overcharge_reviewed',
    acknowledgedIncidents: 1,
    acceptedExcessMicros: '30000',
    confirmedMicros: '130000',
    heldMicros: '0',
    limitMicros: '500000',
    availableMicros: '370000',
  });

  const next = await requestOperation(db, w.operator, w.job.id, request('after-review', 100_000n), at(6));
  assert.equal(next.outcome, 'reserved');
  assert.equal(next.availableMicros, 270_000n);
});

test('only the owner of the workspace can reopen a frozen job', async () => {
  const w = await world(db, 500_000n);
  const other = await world(db, 500_000n);
  await charge(db, w.operator, w.job.id, 'pricey', 100_000n, 130_000n);

  await assert.rejects(resumeJob(db, w.operator, w.job.id, { acknowledgedIncidents: 1 }), refused('forbidden', 'owner_required'));
  await assert.rejects(resumeJob(db, other.owner, w.job.id, { acknowledgedIncidents: 1 }), refused('not_found', 'job_not_found'));
  await assert.rejects(
    resumeJob(db, { workspaceId: w.owner.workspaceId, actorId: 'nobody' }, w.job.id, { acknowledgedIncidents: 1 }),
    refused('not_found', 'job_not_found'),
  );
  assert.equal((await getJob(db, w.operator, w.job.id)).status, 'frozen');
  assert.equal((await resumed(w.job.id, w.operator)).length, 0);
  const still = await requestOperation(db, w.operator, w.job.id, request('still-frozen', 10_000n), NOW);
  assert.equal(still.operation.reason, 'job_frozen');
});

test('a repeated resume changes nothing, and a job that is not frozen cannot be resumed', async () => {
  const w = await world(db, 500_000n);
  await assert.rejects(resumeJob(db, w.owner, w.job.id, { acknowledgedIncidents: 1 }), refused('conflict', 'not_frozen'));
  for (const bad of [0, -1, 1.5, Number.NaN]) {
    await assert.rejects(resumeJob(db, w.owner, w.job.id, { acknowledgedIncidents: bad }), refused('validation', 'field_invalid'));
  }

  await charge(db, w.operator, w.job.id, 'pricey', 100_000n, 130_000n);
  const first = await resumeJob(db, w.owner, w.job.id, { acknowledgedIncidents: 1 }, at(1));
  const before = (await listEvents(db, w.owner, w.job.id)).length;
  const again = await resumeJob(db, w.owner, w.job.id, { acknowledgedIncidents: 1 }, at(2));
  assert.deepEqual([first.applied, again.applied, again.job.status, again.acknowledgedIncidents], [true, false, 'open', 1]);
  assert.equal((await listEvents(db, w.owner, w.job.id)).length, before);
  // A different number is not the review that reopened the job.
  await assert.rejects(resumeJob(db, w.owner, w.job.id, { acknowledgedIncidents: 2 }), refused('conflict', 'not_frozen'));

  const canceled = await world(db, 500_000n);
  await charge(db, canceled.operator, canceled.job.id, 'pricey', 100_000n, 130_000n);
  await cancelJob(db, canceled.owner, canceled.job.id, 'canceled_by_owner', NOW);
  await assert.rejects(resumeJob(db, canceled.owner, canceled.job.id, { acknowledgedIncidents: 1 }), refused('conflict', 'job_canceled'));
  assert.equal((await getStatement(db, canceled.owner, canceled.job.id)).status, 'canceled');
});

test('an overcharge the owner has not read keeps the job frozen, and a later one freezes it again', async () => {
  const w = await world(db, 900_000n);
  const waiting = await hold_(db, w.operator, w.job.id, 'in-flight', 100_000n);
  await charge(db, w.operator, w.job.id, 'first', 100_000n, 130_000n);

  // A request that was already sent still reports its charge while the job is frozen. This one is a second overcharge.
  const second = await settle(db, w.operator, waiting, { providerRequestId: 'bill-in-flight', chargedMicros: 150_000n }, NOW);
  assert.equal(second.overcharged, true);
  await assert.rejects(resumeJob(db, w.owner, w.job.id, { acknowledgedIncidents: 1 }), refused('conflict', 'incidents_changed'));
  await assert.rejects(resumeJob(db, w.owner, w.job.id, { acknowledgedIncidents: 3 }), refused('conflict', 'incidents_changed'));
  assert.equal((await getJob(db, w.owner, w.job.id)).status, 'frozen');
  assert.equal((await getStatement(db, w.owner, w.job.id)).incidentsAwaitingReview, 2);

  assert.equal((await resumeJob(db, w.owner, w.job.id, { acknowledgedIncidents: 2 }, at(1))).applied, true);
  await charge(db, w.operator, w.job.id, 'third', 100_000n, 101_000n);
  const frozenAgain = await getStatement(db, w.owner, w.job.id);
  assert.deepEqual([frozenAgain.status, frozenAgain.incidentsAwaitingReview, frozenAgain.marginUnavailableReason], ['frozen', 1, 'client_fee_unknown']);
  // The number that reopened it last time no longer covers what is on record.
  await assert.rejects(resumeJob(db, w.owner, w.job.id, { acknowledgedIncidents: 2 }), refused('conflict', 'incidents_changed'));
  const third = await resumeJob(db, w.owner, w.job.id, { acknowledgedIncidents: 3 }, at(2));
  assert.equal(third.applied, true);

  const events = await resumed(w.job.id, w.owner);
  assert.deepEqual(
    events.map((event) => [event.payload.acknowledgedIncidents, event.payload.acceptedExcessMicros]),
    [
      [2, '80000'],
      [3, '1000'],
    ],
  );
  const statement = await getStatement(db, w.owner, w.job.id);
  assert.deepEqual([statement.status, statement.confirmedMicros, statement.incidents.length, statement.incidentsAwaitingReview], ['open', 381_000n, 3, 0]);
});

test('reopening does not create budget: a job past its limit stays blocked until the owner raises the limit', async () => {
  const w = await world(db, 100_000n);
  await charge(db, w.operator, w.job.id, 'pricey', 100_000n, 130_000n);
  const result = await resumeJob(db, w.owner, w.job.id, { acknowledgedIncidents: 1 }, NOW);
  assert.equal(result.balance.available, -30_000n);
  const blocked = await requestOperation(db, w.operator, w.job.id, request('no-room', 10_000n), NOW);
  assert.deepEqual([blocked.outcome, blocked.operation.reason], ['denied', 'over_limit']);

  const ask = await requestAmendment(db, w.operator, w.job.id, { limitMicros: 200_000n, expiresAt: at(30) }, NOW);
  await decideAmendment(db, w.owner, ask.id, { approve: true, expectedPolicyVersion: 1 }, NOW);
  const allowed = await requestOperation(db, w.operator, w.job.id, request('room-now', 10_000n), NOW);
  assert.equal(allowed.outcome, 'reserved');
  assert.equal((await getStatement(db, w.owner, w.job.id)).availableMicros, 60_000n);
});

test('a request blocked while frozen stays blocked under its key, and a new key is allowed after the review', async () => {
  const w = await world(db, 500_000n);
  await charge(db, w.operator, w.job.id, 'pricey', 100_000n, 130_000n);
  const blocked = await requestOperation(db, w.operator, w.job.id, request('during-freeze', 50_000n), NOW);
  assert.equal(blocked.operation.reason, 'job_frozen');
  await resumeJob(db, w.owner, w.job.id, { acknowledgedIncidents: 1 }, NOW);
  const replay = await requestOperation(db, w.operator, w.job.id, request('during-freeze', 50_000n), NOW);
  assert.deepEqual([replay.replayed, replay.outcome, replay.operation.reason], [true, 'denied', 'job_frozen']);
  assert.equal((await requestOperation(db, w.operator, w.job.id, request('fresh-key', 50_000n), NOW)).outcome, 'reserved');
});

test('twenty owners resuming at once reopen the job once', async () => {
  for (let trial = 0; trial < 20; trial += 1) {
    const w = await world(db, 500_000n);
    await charge(db, w.operator, w.job.id, 'pricey', 100_000n, 130_000n);
    const results = await Promise.all(Array.from({ length: 20 }, () => resumeJob(db, w.owner, w.job.id, { acknowledgedIncidents: 1 }, NOW)));
    assert.equal(results.filter((result) => result.applied).length, 1);
    assert.equal(results.filter((result) => result.job.status === 'open').length, 20);
    assert.equal((await resumed(w.job.id, w.owner)).length, 1);
  }
});

test('a resume racing a second overcharge never leaves an unread overcharge on an open job', async () => {
  const TRIALS = 100;
  let reopenedFirst = 0;
  let violations = 0;
  for (let trial = 0; trial < TRIALS; trial += 1) {
    const w = await world(db, 900_000n);
    const waiting = await hold_(db, w.operator, w.job.id, 'in-flight', 100_000n);
    await charge(db, w.operator, w.job.id, 'first', 100_000n, 130_000n);
    const late = () => settle(db, w.operator, waiting, { providerRequestId: 'bill-in-flight', chargedMicros: 150_000n }, NOW);
    const resume = async (behind: boolean) => {
      // A settlement is a lookup and then a transaction. Two queued reads put the resume behind both.
      if (behind) for (let step = 0; step < 2; step += 1) await db.query('SELECT 1');
      return resumeJob(db, w.owner, w.job.id, { acknowledgedIncidents: 1 }, NOW).then(
        (result) => result.applied,
        (error) => (refused('conflict', 'incidents_changed')(error) ? false : Promise.reject(error)),
      );
    };
    // Both calls are started before either is awaited. Odd trials give the settlement the head start.
    const [applied] = await Promise.all([resume(trial % 2 === 1), late()]);
    if (applied) reopenedFirst += 1;

    const job = await getJob(db, w.owner, w.job.id);
    const statement = await getStatement(db, w.owner, w.job.id);
    const table = await tableBalance(db, w.owner, w.job.id);
    const ok =
      job.status === 'frozen' &&
      statement.status === 'frozen' &&
      statement.incidentsAwaitingReview === (applied ? 1 : 2) &&
      statement.confirmedMicros === 280_000n &&
      table.confirmed === 280_000n &&
      (await resumed(w.job.id, w.owner)).length === (applied ? 1 : 0);
    if (!ok) violations += 1;
  }
  console.log(`resume race observed: ${TRIALS} trials, ${reopenedFirst} reopened before the second overcharge, ${violations} violations`);
  assert.equal(violations, 0);
  assert.equal(reopenedFirst, TRIALS / 2, 'both orders should occur');
});
