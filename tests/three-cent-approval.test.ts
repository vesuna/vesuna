import assert from 'node:assert/strict';
import test from 'node:test';
import { openDb } from './helpers.ts';
import { key, startApp, team } from './http-helpers.ts';

test('C25 three cents on the same job require owner approval and a fresh operation', async (t) => {
  const db = openDb();
  const app = await startApp(db);
  t.after(async () => {
    await app.close();
    await db.end();
  });
  const { owner, operator } = await team(db, app);
  const id = await operator.job('500000');
  const base = `/v1/jobs/${id}`;
  const first = await operator.operate(id, 'summarize');
  const second = await operator.operate(id, 'dataset-lookup');
  assert.deepEqual([first.json.confirmedMicros, second.json.confirmedMicros], ['180000', '250000']);
  const deniedKey = key();
  const blocked = await operator.operate(id, 'follow-up', deniedKey);
  assert.deepEqual([blocked.json.reason, blocked.json.balance.availableMicros, blocked.json.maximumMicros], ['over_limit', '70000', '100000']);
  assert.equal(app.model.callsFor(blocked.json.operationId), 0);
  const requested = await operator.post(`${base}/amendments`, { limitMicros: '530000' });
  assert.equal(requested.json.state, 'pending');
  const approval = { amendmentId: requested.json.amendmentId, decision: 'approve', expectedPolicyVersion: 1 };
  const self = await operator.post(`${base}/approvals`, approval);
  assert.equal(self.status, 403);
  const decision = await owner.post(`${base}/approvals`, approval);
  assert.deepEqual([decision.json.applied, decision.json.limitMicros], [true, '530000']);
  assert.equal((await owner.post(`${base}/approvals`, approval)).json.applied, false);
  const old = await operator.operate(id, 'follow-up', deniedKey);
  assert.equal(old.json.decision, 'blocked');
  assert.equal(app.model.calls.length + app.data.calls.length, 2);
  const nextKey = key();
  const fresh = await operator.operate(id, 'follow-up', nextKey);
  assert.equal(fresh.json.state, 'settled');
  const repeat = await operator.operate(id, 'follow-up', nextKey);
  assert.equal(repeat.json.operationId, fresh.json.operationId);
  const calls = [
    app.model.callsFor(first.json.operationId),
    app.data.callsFor(second.json.operationId),
    app.model.callsFor(blocked.json.operationId),
    app.model.callsFor(fresh.json.operationId),
  ];
  assert.deepEqual(calls, [1, 1, 0, 1]);
  assert.equal(app.model.calls.length + app.data.calls.length, 3);
  const receipt = (await owner.get(`${base}/statement`)).json;
  assert.deepEqual(receipt.limitHistory, [{ fromMicros: '500000', toMicros: '530000', policyVersion: 2 }]);
  assert.deepEqual([fresh.json.balance.confirmedMicros, fresh.json.balance.availableMicros], ['530000', '0']);
  console.log(
    JSON.stringify({
      mode: 'local, simulated prices',
      jobId: id,
      initialLimitMicros: '500000',
      remainingBeforeFollowUpMicros: blocked.json.balance.availableMicros,
      followUpMaxMicros: blocked.json.maximumMicros,
      operatorApprovalHTTP: self.status,
      ownerApplied: decision.json.applied,
      limitHistory: receipt.limitHistory,
      dispatches: calls,
      finalBalance: fresh.json.balance,
    }),
  );
});
