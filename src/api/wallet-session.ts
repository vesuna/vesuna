import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { AppState } from './app.ts';
import { type Caller, sha256 } from './auth.ts';
import { type Context, HttpError } from './http.ts';

export const WALLET_COOKIE = 'vs_wallet';
/** Sent with every request made under a wallet session, naming the workspace it acts on. */
export const WORKSPACE_HEADER = 'x-workspace-id';

export interface WalletSession {
  hash: string;
  /** Lowercase account address. */
  address: string;
  expiresAt: Date;
}

export function walletCookie(req: IncomingMessage): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [name, value] = part.trim().split('=');
    if (name === WALLET_COOKIE && value && /^[A-Za-z0-9_-]{43}$/.test(value)) return value;
  }
  return null;
}

/** Derived from the cookie, which page scripts and other sites cannot read. */
export const walletCsrf = (cookie: string): string => sha256(`vs-wallet-csrf:${cookie}`);

const SIGNED_OUT = new HttpError(401, 'wallet_session_required', 'Sign in with a wallet first.');

/**
 * The wallet session behind this request. Every use needs the CSRF header as well as the cookie, reads included:
 * a session can replace workspace tokens, so nothing it does may be started from another site.
 */
export async function walletSession(app: AppState, ctx: Context): Promise<WalletSession> {
  const cookie = walletCookie(ctx.req);
  if (!cookie) throw SIGNED_OUT;
  const origin = ctx.req.headers.origin;
  if (typeof origin === 'string') {
    const allowed = app.allowedOrigins ?? [`http://${ctx.req.headers.host}`, `https://${ctx.req.headers.host}`];
    if (!allowed.includes(origin)) throw new HttpError(403, 'origin_not_allowed', 'This origin cannot use a wallet session.');
  }
  const header = ctx.req.headers['x-csrf-token'];
  const sent = Buffer.from(typeof header === 'string' ? header : '');
  const expected = Buffer.from(walletCsrf(cookie));
  if (sent.length !== expected.length || !timingSafeEqual(sent, expected)) {
    throw new HttpError(403, 'csrf_invalid', 'Send the CSRF token from the wallet session in the X-CSRF-Token header.');
  }
  const found = await app.db.query('SELECT session_hash, address, expires_at FROM wallet_sessions WHERE session_hash = $1', [sha256(cookie)]);
  const row = found.rows[0];
  if (!row || new Date(row.expires_at).getTime() <= ctx.now.getTime()) throw SIGNED_OUT;
  return { hash: row.session_hash, address: row.address, expiresAt: new Date(row.expires_at) };
}

/**
 * A wallet session acting as the owner of one workspace it is linked to. Used when a request carries no bearer
 * token. A workspace the wallet is not linked to answers like one that does not exist.
 */
export async function walletCaller(app: AppState, ctx: Context): Promise<Caller | null> {
  if (!app.selfServe || ctx.req.headers.authorization !== undefined || !walletCookie(ctx.req)) return null;
  const workspaceId = ctx.req.headers[WORKSPACE_HEADER];
  if (typeof workspaceId !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(workspaceId)) return null;
  const session = await walletSession(app, ctx);
  const found = await app.db.query(
    `SELECT m.actor_id FROM wallet_links l
       JOIN members m ON m.workspace_id = l.workspace_id AND m.role = 'owner'
      WHERE l.address = $1 AND l.workspace_id = $2 ORDER BY m.actor_id LIMIT 1`,
    [session.address, workspaceId],
  );
  const row = found.rows[0];
  if (!row) throw new HttpError(404, 'workspace_not_linked', 'This wallet is not linked to that workspace.');
  return { workspaceId, actorId: row.actor_id, role: 'owner', tokenId: `wallet-${session.hash.slice(0, 16)}` };
}
