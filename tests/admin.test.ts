import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { after, test } from 'node:test';
import { runAdmin } from '../src/admin.ts';
import { clientAddress } from '../src/api/http.ts';
import { openDb } from './helpers.ts';
import { Client, startApp } from './http-helpers.ts';

const db = openDb();
after(() => db.end());

const admin = async (...argv: string[]) => {
  const lines: string[] = [];
  const code = await runAdmin(argv, db, (line) => lines.push(line));
  return { code, out: lines.join('\n') };
};

test('an operator creates a workspace and issues a token from the command line, and the token works over HTTP', async (t) => {
  const id = `ws-${randomUUID().slice(0, 8)}`;
  const created = await admin('workspace-create', '--id', id, '--name', 'Staging team', '--owner', 'alice', '--operator', 'bob');
  assert.deepEqual([created.code, created.out], [0, `workspace ${id} created with 2 member(s)`]);
  assert.deepEqual(await admin('workspace-create', '--id', id, '--name', 'Again', '--owner', 'alice'), {
    code: 1,
    out: 'Refused: that workspace id already exists.',
  });

  const issued = await admin('token-issue', '--workspace', id, '--actor', 'bob');
  assert.equal(issued.code, 0);
  assert.match(issued.out, /^jbk_[A-Za-z0-9_-]{43}$/);
  const stored = await db.query('SELECT token_hash FROM api_tokens WHERE workspace_id = $1', [id]);
  assert.equal(stored.rowCount, 1);
  assert.notEqual(stored.rows[0].token_hash, issued.out, 'only the hash is stored');

  const app = await startApp(db);
  t.after(() => app.close());
  const job = await new Client(app, issued.out).post('/v1/jobs', { policyId: 'sandbox-market-brief', clientRef: 'c', limitMicros: '500000' });
  assert.equal(job.status, 201, job.text);

  assert.deepEqual(await admin('token-issue', '--workspace', id, '--actor', 'mallory'), { code: 1, out: 'Refused: not_a_member' });
});

test('the admin command refuses bad input and explains itself', async () => {
  assert.equal((await admin()).code, 2);
  assert.equal((await admin('drop-everything')).code, 2);
  assert.equal((await admin('workspace-create', '--id', 'x')).code, 2);
  assert.equal((await admin('workspace-create', '--unknown', 'x')).code, 2);
  const bad = await admin('workspace-create', '--id', 'Bad Id', '--name', 'n', '--owner', 'alice');
  assert.deepEqual([bad.code, bad.out], [2, 'Ids are lowercase letters, digits and hyphens, 2 to 63 characters.']);
  assert.match((await admin('migrate')).out, /^schema version \d+$/);
});

test('the client address trusts only as many forwarded entries as there are known proxies', () => {
  const request = (forwarded?: string) =>
    ({ socket: { remoteAddress: '10.0.0.9' }, headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded } }) as unknown as IncomingMessage;
  assert.equal(clientAddress(request('203.0.113.7'), 0), '10.0.0.9', 'with no proxy the header is ignored');
  assert.equal(clientAddress(request('203.0.113.7'), 1), '203.0.113.7');
  assert.equal(clientAddress(request('1.1.1.1, 203.0.113.7'), 1), '203.0.113.7', 'a value the client typed sits further left and is not used');
  assert.equal(clientAddress(request('1.1.1.1, 203.0.113.7, 10.0.0.2'), 2), '203.0.113.7');
  assert.equal(clientAddress(request('203.0.113.7'), 2), '10.0.0.9', 'a chain shorter than expected falls back to the peer');
  assert.equal(clientAddress(request(), 1), '10.0.0.9');
});
