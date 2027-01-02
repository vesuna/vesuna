import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import type { AppOptions } from '../src/api/app.ts';
import { purgeWalletRecords } from '../src/api/wallet.ts';
import { addressOfKey, checksumAddress, recoverSigner, signPersonalMessage } from '../src/core/evm.ts';
import { at, openDb } from './helpers.ts';
import { startApp, type TestApp } from './http-helpers.ts';

// Published development accounts. They hold nothing and exist so that test signatures can be reproduced anywhere.
const KEY_A = 'ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const KEY_B = '59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const A = addressOfKey(KEY_A);
const B = addressOfKey(KEY_B);

const db = openDb();
let app: TestApp;
const opened: TestApp[] = [];
async function open(overrides: Partial<AppOptions> = {}): Promise<TestApp> {
  const started = await startApp(db, { selfServe: true, ...overrides, limits: { workspacesPerHourPerAddress: 1000, ...overrides.limits } });
  opened.push(started);
  return started;
}
beforeEach(async () => {
  // The accounts are the same in every test, so their links must not carry over.
  await db.query('DELETE FROM wallet_links');
  app = await open();
});
after(async () => {
  await Promise.all(opened.map((started) => started.close()));
  await db.end();
});

interface Reply {
  status: number;
  json: any;
  cookie: string | null;
}
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}, target = app): Promise<Reply> {
  const response = await fetch(`${target.url}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const set = response.headers.get('set-cookie');
  return { status: response.status, json: text ? JSON.parse(text) : null, cookie: set ? set.split(';')[0]! : null };
}

/** Signs in the way the page does: ask for the text, sign it, trade it for a session. */
async function signIn(secretKey: string, target = app): Promise<{ headers: Record<string, string>; address: string; reply: Reply }> {
  const address = addressOfKey(secretKey);
  const challenge = await call('POST', '/v1/wallet/challenges', { address }, {}, target);
  assert.equal(challenge.status, 201);
  const reply = await call(
    'POST',
    '/v1/wallet/sessions',
    { nonce: challenge.json.nonce, signature: signPersonalMessage(challenge.json.message, secretKey) },
    {},
    target,
  );
  assert.equal(reply.status, 201, JSON.stringify(reply.json));
  return { headers: { cookie: reply.cookie!, 'x-csrf-token': reply.json.csrfToken }, address, reply };
}
const signUp = (headers: Record<string, string> = {}) => call('POST', '/v1/workspaces', { name: 'Northwind research' }, headers);
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

test('a signature is traced to its account, and a changed text or signature to another or to none', () => {
  // Published signature of "hello world" by the first development account.
  const known = '0xa461f509887bd19e312c0c58467ce8ff8e300d3c1a90b608a760c5b80318eaf15fe57c96f9175d6cd4daad4663763baa7e78836e067d0163e9a2ccf2ff753f5b1b';
  assert.equal(A, '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266');
  assert.equal(checksumAddress(A), '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
  assert.equal(signPersonalMessage('hello world', KEY_A), known);
  assert.equal(recoverSigner('hello world', known), A);
  assert.notEqual(recoverSigner('hello world!', known), A);
  assert.equal(recoverSigner('hello world', `${known.slice(0, -2)}1d`), null);
  assert.equal(recoverSigner('hello world', '0x1234'), null);
  // The wallet form with v as 0 or 1 is read the same way.
  assert.equal(recoverSigner('hello world', `${known.slice(0, -2)}00`), A);
});

test('the sign-in text names this site, the account, a nonce and an expiry, and states that nothing is sent', async () => {
  const hosted = await open({ publicOrigin: 'https://vesuna.example', allowedOrigins: ['https://vesuna.example'] });
  const challenge = await call('POST', '/v1/wallet/challenges', { address: A }, {}, hosted);
  const lines = challenge.json.message.split('\n');
  assert.equal(lines[0], 'vesuna.example wants you to sign in with your Ethereum account:');
  assert.equal(lines[1], checksumAddress(A));
  assert.match(challenge.json.message, /It sends no transaction and costs nothing\./);
  assert.ok(lines.includes('URI: https://vesuna.example'));
  assert.ok(lines.includes(`Nonce: ${challenge.json.nonce}`));
  assert.match(challenge.json.message, /Expiration Time: \d{4}-/);
  for (const address of ['0x1234', 'vesuna.eth', `${A}00`]) assert.equal((await call('POST', '/v1/wallet/challenges', { address })).status, 400, address);
});

test('signing in sets a cookie that scripts cannot read and lists no workspace until one is linked', async () => {
  const { reply, headers } = await signIn(KEY_A);
  const raw = await fetch(`${app.url}/v1/wallet/session`, { headers: { cookie: headers.cookie! } });
  assert.deepEqual(reply.json.workspaces, []);
  assert.equal(reply.json.address, checksumAddress(A));
  const state = await raw.json();
  assert.equal(state.signedIn, true);
  assert.equal(state.csrfToken, reply.json.csrfToken);
  // The attributes are read from a fresh sign-in, since fetch hides them after the first split.
  const challenge = await call('POST', '/v1/wallet/challenges', { address: A });
  const response = await fetch(`${app.url}/v1/wallet/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ nonce: challenge.json.nonce, signature: signPersonalMessage(challenge.json.message, KEY_A) }),
  });
  const cookie = response.headers.get('set-cookie') ?? '';
  for (const attribute of ['Path=/v1', 'HttpOnly', 'SameSite=Strict', 'Max-Age=86400']) assert.ok(cookie.includes(attribute), attribute);
  assert.deepEqual((await call('GET', '/v1/wallet/session')).json, { available: true, signedIn: false });
});

test('a challenge works once, only for its account, and only until it expires', async () => {
  const challenge = await call('POST', '/v1/wallet/challenges', { address: A });
  const signature = signPersonalMessage(challenge.json.message, KEY_A);
  // Signed by another account.
  const other = await call('POST', '/v1/wallet/challenges', { address: A });
  assert.equal((await call('POST', '/v1/wallet/sessions', { nonce: other.json.nonce, signature: signPersonalMessage(other.json.message, KEY_B) })).status, 401);
  // A failed attempt used that challenge up, even for the right signature.
  assert.equal((await call('POST', '/v1/wallet/sessions', { nonce: other.json.nonce, signature: signPersonalMessage(other.json.message, KEY_A) })).status, 401);
  // The right signature works once.
  assert.equal((await call('POST', '/v1/wallet/sessions', { nonce: challenge.json.nonce, signature })).status, 201);
  assert.equal((await call('POST', '/v1/wallet/sessions', { nonce: challenge.json.nonce, signature })).status, 401);
  // Past its ten minutes.
  const late = await open({ clock: () => at(11) });
  const old = await call('POST', '/v1/wallet/challenges', { address: A });
  assert.equal(
    (await call('POST', '/v1/wallet/sessions', { nonce: old.json.nonce, signature: signPersonalMessage(old.json.message, KEY_A) }, {}, late)).status,
    401,
  );
  // A signature over a text the server did not issue.
  const fresh = await call('POST', '/v1/wallet/challenges', { address: A });
  const forged = signPersonalMessage(fresh.json.message.replace('Vesuna', 'Vesuna '), KEY_A);
  assert.equal((await call('POST', '/v1/wallet/sessions', { nonce: fresh.json.nonce, signature: forged })).status, 401);
});

test('a workspace opened while signed in is linked, and the wallet then acts as its owner without a token', async () => {
  const wallet = await signIn(KEY_A);
  const created = await signUp(wallet.headers);
  assert.equal(created.status, 201);
  assert.equal(created.json.walletLinked, true);
  const id = created.json.workspaceId;
  const links = await call('GET', '/v1/wallet/links', undefined, wallet.headers);
  assert.deepEqual(
    links.json.workspaces.map((w: any) => [w.workspaceId, w.name, w.jobs]),
    [[id, 'Northwind research', 0]],
  );
  const as = { ...wallet.headers, 'x-workspace-id': id };
  const seen = await call('GET', '/v1/workspace', undefined, as);
  assert.deepEqual([seen.status, seen.json.workspaceId, seen.json.role], [200, id, 'owner']);
  const job = await call('POST', '/v1/jobs', { policyId: 'caller-reported', clientRef: 'brief-1', limitMicros: '500000' }, as);
  assert.equal(job.status, 201, JSON.stringify(job.json));
  // Recovery: both tokens are lost, and the wallet issues a new owner token. The old one stops working.
  const replaced = await call('POST', '/v1/tokens', { role: 'owner' }, as);
  assert.equal(replaced.status, 201);
  assert.equal((await call('GET', '/v1/workspace', undefined, bearer(created.json.tokens.owner))).status, 401);
  assert.equal((await call('GET', '/v1/workspace', undefined, bearer(replaced.json.token))).status, 200);
  // A sign-up with no wallet session is not linked to anything.
  assert.equal((await signUp()).json.walletLinked, false);
});

test('a wallet session needs its CSRF header on every request, and an outside origin is refused', async () => {
  const wallet = await signIn(KEY_A);
  const id = (await signUp(wallet.headers)).json.workspaceId;
  const cookieOnly = { cookie: wallet.headers.cookie!, 'x-workspace-id': id };
  assert.equal((await call('GET', '/v1/workspace', undefined, cookieOnly)).status, 403);
  assert.equal((await call('GET', '/v1/wallet/links', undefined, { cookie: wallet.headers.cookie! })).status, 403);
  assert.equal((await call('POST', '/v1/tokens', { role: 'owner' }, { ...cookieOnly, 'x-csrf-token': 'x'.repeat(64) })).status, 403);
  assert.equal((await call('POST', '/v1/workspaces', { name: 'From a form elsewhere' }, { cookie: wallet.headers.cookie! })).status, 403);
  const outside = await call('GET', '/v1/workspace', undefined, { ...wallet.headers, 'x-workspace-id': id, origin: 'https://elsewhere.example' });
  assert.deepEqual([outside.status, outside.json.error.code], [403, 'origin_not_allowed']);
  // Without the workspace header there is no caller at all, so it is the ordinary missing-token answer.
  assert.equal((await call('GET', '/v1/workspace', undefined, wallet.headers)).status, 401);
});

test('a wallet reaches only the workspaces linked to it', async () => {
  const a = await signIn(KEY_A);
  const b = await signIn(KEY_B);
  const mine = (await signUp(a.headers)).json.workspaceId;
  const theirs = await signUp(b.headers);
  const reach = await call('GET', '/v1/workspace', undefined, { ...a.headers, 'x-workspace-id': theirs.json.workspaceId });
  assert.deepEqual([reach.status, reach.json.error.code], [404, 'workspace_not_linked']);
  assert.equal((await call('POST', '/v1/tokens', { role: 'owner' }, { ...a.headers, 'x-workspace-id': theirs.json.workspaceId })).status, 404);
  assert.equal((await call('GET', '/v1/workspace', undefined, { ...a.headers, 'x-workspace-id': 'ws-does-not-exist' })).status, 404);
  assert.deepEqual(
    (await call('GET', '/v1/wallet/links', undefined, a.headers)).json.workspaces.map((w: any) => w.workspaceId),
    [mine],
  );
  // A bearer token still decides alone: the wallet headers beside it change nothing.
  const both = await call('GET', '/v1/workspace', undefined, { ...a.headers, 'x-workspace-id': mine, ...bearer(theirs.json.tokens.operator) });
  assert.deepEqual([both.json.workspaceId, both.json.role], [theirs.json.workspaceId, 'operator']);
});

test('an existing workspace is linked only with its owner token, and a link can be removed', async () => {
  const existing = await signUp();
  const id = existing.json.workspaceId;
  const wallet = await signIn(KEY_A);
  assert.equal((await call('POST', '/v1/wallet/links', {}, wallet.headers)).status, 401);
  assert.equal((await call('POST', '/v1/wallet/links', {}, { ...wallet.headers, ...bearer(existing.json.tokens.operator) })).status, 403);
  assert.equal((await call('POST', '/v1/wallet/links', {}, bearer(existing.json.tokens.owner))).status, 401);
  const linked = await call('POST', '/v1/wallet/links', {}, { ...wallet.headers, ...bearer(existing.json.tokens.owner) });
  assert.deepEqual([linked.status, linked.json.workspaceId], [201, id]);
  // Linking twice changes nothing.
  assert.equal((await call('POST', '/v1/wallet/links', {}, { ...wallet.headers, ...bearer(existing.json.tokens.owner) })).status, 201);
  assert.equal((await call('GET', '/v1/wallet/links', undefined, wallet.headers)).json.workspaces.length, 1);
  assert.equal((await call('GET', '/v1/workspace', undefined, { ...wallet.headers, 'x-workspace-id': id })).status, 200);

  assert.equal((await call('POST', `/v1/wallet/links/${id}/removal`, {}, wallet.headers)).status, 200);
  assert.equal((await call('POST', `/v1/wallet/links/${id}/removal`, {}, wallet.headers)).status, 404);
  assert.equal((await call('GET', '/v1/workspace', undefined, { ...wallet.headers, 'x-workspace-id': id })).status, 404);
  // The tokens were never touched by linking or unlinking.
  assert.equal((await call('GET', '/v1/workspace', undefined, bearer(existing.json.tokens.owner))).status, 200);
});

test('signing out ends the session, and a deleted workspace leaves no link behind', async () => {
  const wallet = await signIn(KEY_A);
  const id = (await signUp(wallet.headers)).json.workspaceId;
  const as = { ...wallet.headers, 'x-workspace-id': id };
  assert.equal((await call('POST', '/v1/workspace/deletion', { confirmWorkspaceId: id }, as)).status, 200);
  assert.equal((await db.query('SELECT COUNT(*) AS n FROM wallet_links WHERE workspace_id = $1', [id])).rows[0].n, 0);
  assert.deepEqual((await call('GET', '/v1/wallet/links', undefined, wallet.headers)).json.workspaces, []);

  const out = await call('POST', '/v1/wallet/sign-out', {}, wallet.headers);
  assert.equal(out.status, 200);
  assert.match(out.cookie ?? '', /^vs_wallet=$/);
  assert.equal((await call('GET', '/v1/wallet/links', undefined, wallet.headers)).status, 401);
  assert.deepEqual((await call('GET', '/v1/wallet/session', undefined, { cookie: wallet.headers.cookie! })).json, { available: true, signedIn: false });
});

test('a session ends after a day, and expired records are removed', async () => {
  const wallet = await signIn(KEY_A);
  await call('POST', '/v1/wallet/challenges', { address: B });
  const later = await open({ clock: () => at(25 * 60) });
  assert.equal((await call('GET', '/v1/wallet/links', undefined, wallet.headers, later)).status, 401);
  assert.ok((await purgeWalletRecords({ db }, at(25 * 60))) >= 2);
  assert.equal((await db.query('SELECT COUNT(*) AS n FROM wallet_sessions WHERE address = $1', [A])).rows[0].n, 0);
  assert.equal((await db.query('SELECT COUNT(*) AS n FROM wallet_challenges WHERE address = $1', [B])).rows[0].n, 0);
  // A link left behind by older code that deleted its workspace goes with the same sweep.
  await db.query('INSERT INTO wallet_links (address, workspace_id, linked_at) VALUES ($1, $2, $3)', [A, 'ws-deleted-by-older-code', at(0)]);
  assert.equal(await purgeWalletRecords({ db }, at(0)), 1);
});

test('a server without open workspaces has no wallet sign-in and says so', async () => {
  const closed = await open({ selfServe: false });
  assert.equal((await call('POST', '/v1/wallet/challenges', { address: A }, {}, closed)).status, 404);
  assert.equal((await call('POST', '/v1/wallet/sessions', { nonce: '0'.repeat(32), signature: '0x' }, {}, closed)).status, 404);
  assert.deepEqual((await call('GET', '/v1/wallet/session', undefined, {}, closed)).json, { available: false, signedIn: false });
});

test('the 90-day report checks the linked owner and current balance before returning private charges', async () => {
  let balance = 100_000n * 10n ** 18n;
  app = await open({
    readHolderBalance: async (address) => {
      assert.equal(address, A);
      if (balance < 0n) throw new Error('offline');
      return balance;
    },
  });
  const wallet = await signIn(KEY_A);
  const ws = (await signUp(wallet.headers)).json;
  const headers = { ...wallet.headers, 'x-workspace-id': ws.workspaceId };
  const report = (h: Record<string, string> = headers) => call('GET', '/v1/wallet/spend-report', undefined, h);
  assert.equal((await report(bearer(ws.tokens.owner))).status, 401);
  assert.equal((await report({ ...headers, 'x-csrf-token': 'invalid' })).status, 403);
  assert.equal((await report({ ...headers, 'x-workspace-id': (await signUp()).json.workspaceId })).status, 404);
  assert.deepEqual((await report()).json.providers, []);
  for (const clientRef of ['first', 'second', 'old']) {
    const job = await call('POST', '/v1/jobs', { policyId: 'caller-reported', clientRef, limitMicros: '10000' }, headers);
    const base = `/v1/jobs/${job.json.jobId}`;
    for (const key of ['first-request', 'next-request']) {
      const r = await call('POST', `${base}/reservations`, { label: 'Lookup', provider: 'octio', maxMicros: '5813' }, { ...headers, 'idempotency-key': key });
      if (key === 'first-request')
        assert.equal((await call('POST', `${base}/operations/${r.json.operationId}/settlement`, { chargedMicros: '5813' }, headers)).status, 200);
    }
    if (clientRef === 'second')
      await db.query('UPDATE operations SET created_at=$1 WHERE job_id=$2', [new Date(app.time.now.getTime() - 30 * 86400000), job.json.jobId]);
    if (clientRef === 'old')
      await db.query('UPDATE operations SET created_at=$1 WHERE job_id=$2', [new Date(app.time.now.getTime() - 91 * 86400000), job.json.jobId]);
  }
  const result = await report();
  assert.equal(result.status, 200, JSON.stringify(result.json));
  assert.equal(result.json.confirmedMicros, '11626');
  assert.deepEqual(result.json.providers, [{ provider: 'octio', jobs: 2, requests: 4, blocked: 2, confirmedMicros: '11626' }]);
  assert.equal(result.json.tier, 1);
  assert.equal(result.json.periods, undefined);
  assert.equal(result.json.jobs, undefined);
  balance--;
  assert.equal((await report()).status, 403);
  app.time.now = new Date(app.time.now.getTime() + 61000);
  for (const [threshold, tier] of [
    [1_000_000n, 2],
    [10_000_000n, 3],
  ] as const) {
    balance = threshold * 10n ** 18n - 1n;
    const lower = (await report()).json;
    assert.equal(lower.tier, tier - 1);
    assert.equal(lower.jobs, undefined);
    balance++;
    const full = (await report()).json;
    assert.equal(full.tier, tier);
    assert.deepEqual(
      full.periods.map((p: { confirmedMicros: string }) => p.confirmedMicros),
      ['5813', '5813', '0'],
    );
    if (tier === 3) assert.deepEqual(full.jobs.map((j: { clientRef: string }) => j.clientRef).sort(), ['first', 'second']);
    else assert.equal(full.jobs, undefined);
  }
  balance = -1n;
  assert.equal((await report()).status, 503);
});

test('the holder check reads the official contract on Robinhood Chain and rejects malformed balances', async () => {
  const { holderBalance } = await import('../src/api/spend-report.ts');
  const rpc =
    (chain: string, value: string): typeof fetch =>
    async (_url, init) => {
      assert.equal(init?.redirect, 'manual');
      const { method, params } = JSON.parse(String(init?.body));
      if (method === 'eth_call') {
        assert.deepEqual(params, [{ to: '0x1989286455d0a3b338419d61402fe30d80cc4239', data: `0x70a08231${A.slice(2).padStart(64, '0')}` }, 'latest']);
      } else assert.equal(method, 'eth_chainId');
      return Response.json({ id: 1, result: method === 'eth_call' ? value : chain });
    };
  const one = `0x${(10n ** 18n).toString(16).padStart(64, '0')}`;
  assert.equal(await holderBalance(A, rpc('0x1237', one)), 10n ** 18n);
  const attempts: string[] = [];
  assert.equal(
    await holderBalance(A, async (url, init) => {
      attempts.push(new URL(String(url)).hostname);
      if (attempts.length === 1) return new Response(null, { status: 503 });
      return rpc('0x1237', one)(url, init);
    }),
    10n ** 18n,
  );
  assert.deepEqual(attempts, ['rpc.mainnet.chain.robinhood.com', 'robinhood.rpc.pinax.network', 'robinhood.rpc.pinax.network']);
  await assert.rejects(holderBalance(A, rpc('0x1', one)), /network/);
  await assert.rejects(holderBalance(A, rpc('0x1237', '0x01')), /balance/);
});
