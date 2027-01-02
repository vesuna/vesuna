import { randomBytes } from 'node:crypto';
import { checksumAddress, recoverSigner } from '../core/evm.ts';
import type { Db, Queryable } from '../ledger/db.ts';
import type { AppState } from './app.ts';
import { authenticate, randomToken, sha256 } from './auth.ts';
import { type Context, HttpError, type Reply, type Route, readJson, route, shape } from './http.ts';
import { spendReport } from './spend-report.ts';
import { PRIVATE } from './v1.ts';
import { WALLET_COOKIE, type WalletSession, walletCookie, walletCsrf, walletSession } from './wallet-session.ts';

const CHALLENGE_MS = 10 * 60_000;
const SESSION_MS = 24 * 60 * 60_000;
const CHALLENGES_PER_MINUTE = 20;
const MAX_LINKS = 50;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** The address this deployment signs people in to. It is part of the signed text, so a signature made for another site fails here. */
function site(app: AppState, ctx: Context): { domain: string; uri: string } {
  if (app.publicOrigin) return { domain: new URL(app.publicOrigin).host, uri: app.publicOrigin.replace(/\/$/, '') };
  const host = String(ctx.req.headers.host ?? 'localhost');
  return { domain: host, uri: `http://${host}` };
}

/** The text the wallet shows and signs, in the Sign-In with Ethereum layout (EIP-4361) that wallets recognise. */
export function signInMessage(input: { domain: string; uri: string; address: string; nonce: string; issuedAt: Date; expiresAt: Date }): string {
  return [
    `${input.domain} wants you to sign in with your Ethereum account:`,
    checksumAddress(input.address),
    '',
    'Sign in to Vesuna. This signs a message only. It sends no transaction and costs nothing.',
    '',
    `URI: ${input.uri}`,
    'Version: 1',
    'Chain ID: 1',
    `Nonce: ${input.nonce}`,
    `Issued At: ${input.issuedAt.toISOString()}`,
    `Expiration Time: ${input.expiresAt.toISOString()}`,
  ].join('\n');
}

async function postChallenge(app: AppState, ctx: Context): Promise<Reply> {
  app.limiter.take(`wallet-challenge:${ctx.ip}`, CHALLENGES_PER_MINUTE, 60_000, ctx.now);
  const body = shape(await readJson(ctx.req), { address: 'string' });
  if (!ADDRESS.test(body.address)) throw new HttpError(400, 'field_invalid', 'address must be 0x and 40 hex characters.');
  const address = body.address.toLowerCase();
  const nonce = randomBytes(16).toString('hex');
  const expiresAt = new Date(ctx.now.getTime() + CHALLENGE_MS);
  const message = signInMessage({ ...site(app, ctx), address, nonce, issuedAt: ctx.now, expiresAt });
  await app.db.query('INSERT INTO wallet_challenges (nonce, address, message, expires_at) VALUES ($1, $2, $3, $4)', [nonce, address, message, expiresAt]);
  return { status: 201, json: { nonce, message, expiresAt: expiresAt.toISOString() }, headers: PRIVATE };
}

async function linkedWorkspaces(db: Queryable, address: string) {
  const found = await db.query(
    `SELECT w.id, w.name, w.created_at, l.linked_at, (SELECT COUNT(*) FROM jobs j WHERE j.workspace_id = w.id) AS jobs
       FROM wallet_links l JOIN workspaces w ON w.id = l.workspace_id
      WHERE l.address = $1 ORDER BY l.linked_at DESC, w.id`,
    [address],
  );
  return found.rows.map((row) => ({
    workspaceId: row.id,
    name: row.name,
    createdAt: new Date(row.created_at).toISOString(),
    linkedAt: new Date(row.linked_at).toISOString(),
    jobs: row.jobs,
  }));
}

const sessionView = async (app: AppState, session: WalletSession, cookie: string) => ({
  address: checksumAddress(session.address),
  csrfToken: walletCsrf(cookie),
  expiresAt: session.expiresAt.toISOString(),
  workspaces: await linkedWorkspaces(app.db, session.address),
});

/**
 * Trades a signed challenge for a session. The challenge is removed whatever the outcome, so one signature is
 * good for one attempt, and only inside the ten minutes the text itself names.
 */
async function postSession(app: AppState, ctx: Context): Promise<Reply> {
  app.limiter.take(`wallet-session:${ctx.ip}`, CHALLENGES_PER_MINUTE, 60_000, ctx.now);
  const body = shape(await readJson(ctx.req), { nonce: 'string', signature: 'string' });
  if (!/^[0-9a-f]{32}$/.test(body.nonce)) throw new HttpError(400, 'field_invalid', 'nonce is the value from the challenge.');
  const taken = await app.db.query('DELETE FROM wallet_challenges WHERE nonce = $1 RETURNING address, message, expires_at', [body.nonce]);
  const challenge = taken.rows[0];
  const refused = new HttpError(401, 'signature_invalid', 'The signature does not match the challenge, or the challenge has expired. Ask for a new one.');
  if (!challenge || new Date(challenge.expires_at).getTime() <= ctx.now.getTime()) throw refused;
  if (recoverSigner(challenge.message, body.signature) !== challenge.address) throw refused;

  const cookie = randomToken();
  const expiresAt = new Date(ctx.now.getTime() + SESSION_MS);
  await app.db.query('INSERT INTO wallet_sessions (session_hash, address, created_at, expires_at) VALUES ($1, $2, $3, $4)', [
    sha256(cookie),
    challenge.address,
    ctx.now,
    expiresAt,
  ]);
  const attributes = [`${WALLET_COOKIE}=${cookie}`, 'Path=/v1', 'HttpOnly', 'SameSite=Strict', `Max-Age=${SESSION_MS / 1000}`];
  if (app.secureCookies) attributes.push('Secure');
  const session = { hash: sha256(cookie), address: challenge.address, expiresAt };
  return { status: 201, json: await sessionView(app, session, cookie), headers: { ...PRIVATE, 'set-cookie': attributes.join('; ') } };
}

/** Answers 200 with `signedIn: false` when there is no session, so a page can ask on load without an error in the console. */
async function getSession(app: AppState, ctx: Context): Promise<Reply> {
  // Every page asks this for its header, so a server without wallet sign-in answers too, with `available: false`.
  if (!app.selfServe) return { status: 200, json: { available: false, signedIn: false }, headers: PRIVATE };
  const cookie = walletCookie(ctx.req);
  if (!cookie) return { status: 200, json: { available: true, signedIn: false }, headers: PRIVATE };
  const found = await app.db.query('SELECT session_hash, address, expires_at FROM wallet_sessions WHERE session_hash = $1', [sha256(cookie)]);
  const row = found.rows[0];
  if (!row || new Date(row.expires_at).getTime() <= ctx.now.getTime()) return { status: 200, json: { available: true, signedIn: false }, headers: PRIVATE };
  // Only the address and the CSRF token are given without the header. The workspace list needs it, like everything else.
  return {
    status: 200,
    json: {
      available: true,
      signedIn: true,
      address: checksumAddress(row.address),
      csrfToken: walletCsrf(cookie),
      expiresAt: new Date(row.expires_at).toISOString(),
    },
    headers: PRIVATE,
  };
}

async function getLinks(app: AppState, ctx: Context): Promise<Reply> {
  const session = await walletSession(app, ctx);
  return { status: 200, json: { address: checksumAddress(session.address), workspaces: await linkedWorkspaces(app.db, session.address) }, headers: PRIVATE };
}

async function postSignOut(app: AppState, ctx: Context): Promise<Reply> {
  const session = await walletSession(app, ctx);
  shape(await readJson(ctx.req), {});
  await app.db.query('DELETE FROM wallet_sessions WHERE session_hash = $1', [session.hash]);
  const attributes = [`${WALLET_COOKIE}=`, 'Path=/v1', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
  if (app.secureCookies) attributes.push('Secure');
  return { status: 200, json: { signedIn: false }, headers: { ...PRIVATE, 'set-cookie': attributes.join('; ') } };
}

/** Records that this wallet may act as owner of a workspace. Called with the wallet session open and the owner already proven. */
export async function linkWallet(db: Queryable, address: string, workspaceId: string, now: Date): Promise<void> {
  const held = await db.query('SELECT COUNT(*) AS n FROM wallet_links WHERE address = $1', [address]);
  if (held.rows[0].n >= MAX_LINKS) throw new HttpError(409, 'wallet_links_full', `A wallet can be linked to ${MAX_LINKS} workspaces at most.`);
  await db.query('INSERT INTO wallet_links (address, workspace_id, linked_at) VALUES ($1, $2, $3) ON CONFLICT (address, workspace_id) DO NOTHING', [
    address,
    workspaceId,
    now,
  ]);
}

/** Links an existing workspace. It takes both proofs at once: the wallet session and that workspace's owner token. */
async function postLink(app: AppState, ctx: Context): Promise<Reply> {
  const session = await walletSession(app, ctx);
  shape(await readJson(ctx.req), {});
  const who = await authenticate(app.db, ctx.req);
  if (who.role !== 'owner') throw new HttpError(403, 'owner_required', 'Only the owner token can link a wallet to a workspace.');
  await linkWallet(app.db, session.address, who.workspaceId, ctx.now);
  ctx.note({ workspaceId: who.workspaceId, walletLinked: true });
  return { status: 201, json: { workspaceId: who.workspaceId, address: checksumAddress(session.address), linked: true }, headers: PRIVATE };
}

async function postUnlink(app: AppState, ctx: Context): Promise<Reply> {
  const session = await walletSession(app, ctx);
  shape(await readJson(ctx.req), {});
  const removed = await app.db.query('DELETE FROM wallet_links WHERE address = $1 AND workspace_id = $2', [session.address, ctx.params.workspaceId!]);
  if (!removed.rowCount) throw new HttpError(404, 'workspace_not_linked', 'This wallet is not linked to that workspace.');
  ctx.note({ workspaceId: ctx.params.workspaceId, walletLinked: false });
  return { status: 200, json: { workspaceId: ctx.params.workspaceId, linked: false }, headers: PRIVATE };
}

/**
 * Removes challenges and sessions past their time, and links whose workspace is gone. A link can outlive its
 * workspace only when the workspace was deleted by code from before wallet sign-in, after a rollback.
 * Returns how many rows went.
 */
export async function purgeWalletRecords(app: { db: Db }, now = new Date()): Promise<number> {
  const challenges = await app.db.query('DELETE FROM wallet_challenges WHERE expires_at <= $1', [now]);
  const sessions = await app.db.query('DELETE FROM wallet_sessions WHERE expires_at <= $1', [now]);
  const links = await app.db.query('DELETE FROM wallet_links WHERE workspace_id NOT IN (SELECT id FROM workspaces)');
  return (challenges.rowCount ?? 0) + (sessions.rowCount ?? 0) + (links.rowCount ?? 0);
}

/** Wallet sign-in exists only where workspaces are open to the public. A self-hosted server keeps to its tokens and answers only the question whether sign-in is offered. */
export function walletRoutes(app: AppState): Route[] {
  const session = route('GET', '/v1/wallet/session', (ctx) => getSession(app, ctx));
  if (!app.selfServe) return [session];
  return [
    route('POST', '/v1/wallet/challenges', (ctx) => postChallenge(app, ctx)),
    route('POST', '/v1/wallet/sessions', (ctx) => postSession(app, ctx)),
    session,
    route('POST', '/v1/wallet/sign-out', (ctx) => postSignOut(app, ctx)),
    route('GET', '/v1/wallet/spend-report', (ctx) => spendReport(app, ctx)),
    route('GET', '/v1/wallet/links', (ctx) => getLinks(app, ctx)),
    route('POST', '/v1/wallet/links', (ctx) => postLink(app, ctx)),
    route('POST', '/v1/wallet/links/:workspaceId/removal', (ctx) => postUnlink(app, ctx)),
  ];
}
