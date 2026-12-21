import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { conformance } from './engine/conformance.ts';
import { openDb } from './helpers.ts';

const db = openDb();
after(() => db.end());

test('the SQLite database in Node gives the ledger what it needs: rollback, one decision at a time, an append-only journal, exact amounts', async () => {
  const checks = await conformance(db, 25);
  assert.deepEqual(
    checks.filter((check) => !check.ok),
    [],
  );
  assert.equal(checks.length, 6);
});
