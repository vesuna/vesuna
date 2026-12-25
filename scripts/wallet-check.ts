// Check of wallet sign-in on a running server with open sign-up, local or hosted: node scripts/wallet-check.ts https://example.com
// It makes a throwaway key, signs in with it as a wallet would, opens a workspace linked to it, acts as owner
// through the session, replaces the lost owner token, removes the link and deletes the workspace. A passing run
// leaves two deletion records behind. Its workspace names start with "Automated check", so public usage totals count
// them apart. The key never leaves this process and holds nothing.
import { randomBytes } from 'node:crypto';
import { addressOfKey, signPersonalMessage } from '../src/core/evm.ts';

const given = process.argv[2] ?? '';
const base = given.endsWith('/') ? given.slice(0, -1) : given;
if (!base.startsWith('http://') && !base.startsWith('https://')) {
  console.error('Usage: node scripts/wallet-check.ts <address of a running server>');
  process.exit(2);
}

const failures: string[] = [];
const expect = (what: string, actual: unknown, wanted: unknown) => {
  const ok = actual === wanted;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}: ${String(actual)}`);
  if (!ok) failures.push(`${what}: got ${String(actual)}, wanted ${String(wanted)}`);
};

// biome-ignore lint/suspicious/noExplicitAny: this script reads arbitrary response fields.
type Body = any;
async function call(
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: unknown,
): Promise<{ status: number; body: Body; cookie: string }> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: Body = null;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return { status: response.status, body: parsed, cookie: response.headers.get('set-cookie') ?? '' };
}

const status = await call('GET', '/status');
expect('wallet sign-in offered', status.body?.workspaces?.walletSignIn, true);
console.log(`     build ${status.body?.build}, schema version ${status.body?.schemaVersion}`);

const secret = randomBytes(32).toString('hex');
const address = addressOfKey(secret);

const challenge = await call('POST', '/v1/wallet/challenges', {}, { address });
expect('challenge issued', challenge.status, 201);
const message: string = challenge.body?.message ?? '';
expect('the text names this host', message.startsWith(`${new URL(base).host} wants you to sign in`), true);

const wrong = await call('POST', '/v1/wallet/challenges', {}, { address });
const stranger = signPersonalMessage(wrong.body?.message ?? '', randomBytes(32).toString('hex'));
expect('a signature by another key is refused', (await call('POST', '/v1/wallet/sessions', {}, { nonce: wrong.body?.nonce, signature: stranger })).status, 401);

const signed = await call('POST', '/v1/wallet/sessions', {}, { nonce: challenge.body?.nonce, signature: signPersonalMessage(message, secret) });
expect('signed in', signed.status, 201);
expect(
  'the same signature again is refused',
  (await call('POST', '/v1/wallet/sessions', {}, { nonce: challenge.body?.nonce, signature: signPersonalMessage(message, secret) })).status,
  401,
);
for (const attribute of ['HttpOnly', 'SameSite=Strict', 'Path=/v1', ...(base.startsWith('https://') ? ['Secure'] : [])]) {
  expect(`cookie is ${attribute}`, signed.cookie.includes(attribute), true);
}
const cookie = signed.cookie.split(';')[0] ?? '';
const session = { cookie, 'x-csrf-token': String(signed.body?.csrfToken), origin: base };

expect('no CSRF header is refused', (await call('GET', '/v1/wallet/links', { cookie })).status, 403);
expect('another origin is refused', (await call('GET', '/v1/wallet/links', { ...session, origin: 'https://elsewhere.example' })).status, 403);

const created = await call('POST', '/v1/workspaces', session, { name: 'Automated check, wallet' });
expect('workspace opened', created.status, 201);
expect('linked to the wallet', created.body?.walletLinked, true);
const id: string = created.body?.workspaceId ?? '';
const as = { ...session, 'x-workspace-id': id };

const seen = await call('GET', '/v1/workspace', as);
expect('wallet acts as owner', `${seen.status} ${seen.body?.role}`, '200 owner');
const job = await call('POST', '/v1/jobs', as, { policyId: 'caller-reported', clientRef: 'wallet-check', limitMicros: '100000' });
expect('owner creates a job through the session', job.status, 201);

const replaced = await call('POST', '/v1/tokens', as, { role: 'owner' });
expect('lost owner token replaced through the wallet', replaced.status, 201);
expect('old owner token stops', (await call('GET', '/v1/workspace', { authorization: `Bearer ${created.body?.tokens?.owner}` })).status, 401);
expect('new owner token works', (await call('GET', '/v1/workspace', { authorization: `Bearer ${replaced.body?.token}` })).status, 200);

const other = await call('POST', '/v1/workspaces', {}, { name: 'Automated check, wallet, not linked' });
expect(
  'a workspace that is not linked is out of reach',
  (await call('GET', '/v1/workspace', { ...session, 'x-workspace-id': other.body?.workspaceId })).status,
  404,
);
expect(
  'that workspace deleted with its own token',
  (await call('POST', '/v1/workspace/deletion', { authorization: `Bearer ${other.body?.tokens?.owner}` }, { confirmWorkspaceId: other.body?.workspaceId }))
    .status,
  200,
);

expect('link removed', (await call('POST', `/v1/wallet/links/${id}/removal`, session, {})).status, 200);
expect('the wallet no longer reaches it', (await call('GET', '/v1/workspace', as)).status, 404);
expect(
  'linked again with the owner token',
  (await call('POST', '/v1/wallet/links', { ...session, authorization: `Bearer ${replaced.body?.token}` }, {})).status,
  201,
);
expect('workspace deleted through the session', (await call('POST', '/v1/workspace/deletion', as, { confirmWorkspaceId: id })).status, 200);
const left = await call('GET', '/v1/wallet/links', session);
expect('no link is left', left.body?.workspaces?.length, 0);

expect('signed out', (await call('POST', '/v1/wallet/sign-out', session, {})).status, 200);
expect('the session is gone', (await call('GET', '/v1/wallet/links', session)).status, 401);

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed:\n${failures.map((line) => `  ${line}`).join('\n')}`);
  process.exit(1);
}
console.log('\nAll wallet checks passed.');
