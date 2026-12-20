import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { LedgerError } from '../src/core/errors.ts';
import { cancelJob, decideAmendment, getJob, getStatement, listEvents, requestAmendment, requestOperation } from '../src/ledger/ledger.ts';
import { runOperation } from '../src/runner.ts';
import { at, clock, counts, NOW, openDb, request, world } from './helpers.ts';

const db = openDb();
after(() => db.end());

const isError = (kind: string, reason: string) => (error: unknown) => error instanceof LedgerError && error.kind === kind && error.reason === reason;

test('C16 an operator cannot approve a new limit, and the old limit stays', async () => {
  const w = await world(db, 100_000n);
  const amendment = await requestAmendment(db, w.operator, w.job.id, { limitMicros: 300_000n, expiresAt: at(30) }, NOW);

  await assert.rejects(decideAmendment(db, w.operator, amendment.id, { approve: true, expectedPolicyVersion: 1 }, NOW), isError('forbidden', 'owner_required'));

  const job = await getJob(db, w.operator, w.job.id);
  assert.equal(job.limitMicros, 100_000n);
  assert.equal(job.policyVersion, 1);
  // Asking for more money does not create any.
  const denied = await runOperation(db, w.operator, w.job.id, request('big', 200_000n), w.model, clock());
  assert.equal(denied.outcome, 'denied');
  assert.equal(w.model.calls.length, 0);
});

test('C17 a replayed or expired approval changes nothing and dispatches nothing', async () => {
  const w = await world(db, 100_000n);
  const amendment = await requestAmendment(db, w.operator, w.job.id, { limitMicros: 300_000n, expiresAt: at(30) }, NOW);
  const first = await decideAmendment(db, w.owner, amendment.id, { approve: true, expectedPolicyVersion: 1 }, NOW);
  const before = await counts(db, w.job.id);
  const replay = await decideAmendment(db, w.owner, amendment.id, { approve: true, expectedPolicyVersion: 1 }, NOW);
  assert.equal(first.applied, true);
  assert.equal(replay.applied, false);
  assert.deepEqual(await counts(db, w.job.id), before);
  assert.equal((await getJob(db, w.owner, w.job.id)).policyVersion, 2);

  const stale = await requestAmendment(db, w.operator, w.job.id, { limitMicros: 900_000n, expiresAt: at(30) }, NOW);
  const expired = await decideAmendment(db, w.owner, stale.id, { approve: true, expectedPolicyVersion: 2 }, at(31));
  assert.equal(expired.applied, false);
  assert.equal(expired.amendment.state, 'expired');
  assert.equal((await getJob(db, w.owner, w.job.id)).limitMicros, 300_000n);
  assert.equal(w.model.calls.length, 0);
});

test('C18 an owner approval raises the limit, and the next request gets a fresh check under a new key', async () => {
  const w = await world(db, 100_000n, { prices: { call: 200_000n } });
  const blocked = await runOperation(db, w.operator, w.job.id, request('big', 200_000n), w.model, clock());
  assert.equal(blocked.outcome, 'denied');

  const amendment = await requestAmendment(db, w.operator, w.job.id, { limitMicros: 300_000n, expiresAt: at(30) }, NOW);
  const decision = await decideAmendment(db, w.owner, amendment.id, { approve: true, expectedPolicyVersion: 1 }, NOW);
  assert.equal(decision.applied, true);

  // The old key keeps its denial. The work is submitted again under a new key and checked from scratch.
  const sameKey = await runOperation(db, w.operator, w.job.id, request('big', 200_000n), w.model, clock());
  assert.equal(sameKey.outcome, 'denied');
  const fresh = await runOperation(db, w.operator, w.job.id, request('big-after-approval', 200_000n), w.model, clock());
  assert.equal(fresh.outcome, 'settled');
  assert.equal(fresh.operation.policyVersion, 2);
  assert.equal(w.model.calls.length, 1);

  const approved = (await listEvents(db, w.owner, w.job.id)).find((event) => event.type === 'amendment.approved')!;
  assert.equal(approved.actorId, 'owner-1');
  assert.deepEqual(
    {
      old: approved.payload.oldLimitMicros,
      new: approved.payload.newLimitMicros,
      from: approved.payload.oldPolicyVersion,
      to: approved.payload.newPolicyVersion,
    },
    { old: '100000', new: '300000', from: 1, to: 2 },
  );
  const statement = await getStatement(db, w.owner, w.job.id);
  assert.deepEqual(statement.limitHistory, [{ fromMicros: 100_000n, toMicros: 300_000n, policyVersion: 2 }]);
  assert.equal(statement.availableMicros, 100_000n);
});

test('an approval requested under an older limit cannot be applied after the limit moved', async () => {
  const w = await world(db, 100_000n);
  const one = await requestAmendment(db, w.operator, w.job.id, { limitMicros: 200_000n, expiresAt: at(30) }, NOW);
  const two = await requestAmendment(db, w.operator, w.job.id, { limitMicros: 900_000n, expiresAt: at(30) }, NOW);
  await decideAmendment(db, w.owner, one.id, { approve: true, expectedPolicyVersion: 1 }, NOW);
  await assert.rejects(decideAmendment(db, w.owner, two.id, { approve: true, expectedPolicyVersion: 2 }, NOW), isError('conflict', 'policy_version_stale'));
  await assert.rejects(decideAmendment(db, w.owner, two.id, { approve: true, expectedPolicyVersion: 1 }, NOW), isError('conflict', 'policy_version_stale'));
  assert.equal((await getJob(db, w.owner, w.job.id)).limitMicros, 200_000n);
});

test('a rejected amendment leaves the limit alone, and a limit cannot drop below committed money', async () => {
  const w = await world(db, 300_000n);
  await requestOperation(db, w.operator, w.job.id, request('held', 200_000n), NOW);
  const lower = await requestAmendment(db, w.operator, w.job.id, { limitMicros: 150_000n, expiresAt: at(30) }, NOW);
  await assert.rejects(decideAmendment(db, w.owner, lower.id, { approve: true, expectedPolicyVersion: 1 }, NOW), isError('conflict', 'limit_below_committed'));

  const rejected = await decideAmendment(db, w.owner, lower.id, { approve: false, expectedPolicyVersion: 1 }, NOW);
  assert.equal(rejected.amendment.state, 'rejected');
  assert.equal((await getJob(db, w.owner, w.job.id)).limitMicros, 300_000n);
});

test('C19 another workspace cannot read or change a job, and learns nothing about it', async () => {
  const mine = await world(db, 500_000n);
  const theirs = await world(db, 500_000n);
  const held = await requestOperation(db, mine.operator, mine.job.id, request('mine', 100_000n), NOW);
  const amendment = await requestAmendment(db, mine.operator, mine.job.id, { limitMicros: 600_000n, expiresAt: at(30) }, NOW);
  const before = await counts(db, mine.job.id);

  const outsiders = [theirs.owner, theirs.operator, { workspaceId: mine.job.workspaceId, actorId: 'stranger' }];
  for (const outsider of outsiders) {
    const attempts = [
      () => getJob(db, outsider, mine.job.id),
      () => getStatement(db, outsider, mine.job.id),
      () => listEvents(db, outsider, mine.job.id),
      () => runOperation(db, outsider, mine.job.id, request('intruder', 100_000n), theirs.model, clock()),
      () => cancelJob(db, outsider, mine.job.id, 'intrusion', NOW),
      () => requestAmendment(db, outsider, mine.job.id, { limitMicros: 900_000n, expiresAt: at(30) }, NOW),
    ];
    for (const attempt of attempts) {
      await assert.rejects(attempt(), (error) => error instanceof LedgerError && error.kind === 'not_found' && error.reason === 'job_not_found');
    }
  }
  // An outside owner holds the right role, but in the wrong workspace.
  await assert.rejects(
    decideAmendment(db, theirs.owner, amendment.id, { approve: true, expectedPolicyVersion: 1 }, NOW),
    isError('not_found', 'amendment_not_found'),
  );

  assert.deepEqual(await counts(db, mine.job.id), before);
  assert.equal(theirs.model.calls.length, 0);
  assert.equal((await getStatement(db, mine.operator, mine.job.id)).lines[0]!.operationId, held.operation.id);
});
