import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { forbidden } from '../core/errors.ts';
import type { Actor, Role } from '../core/types.ts';
import type { Db } from '../ledger/db.ts';
import { HttpError } from './http.ts';

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
export const randomToken = (): string => randomBytes(32).toString('base64url');

/** Returns the token once. Only its hash is stored, so it cannot be shown again. */
export async function issueToken(db: Db, actor: Actor, now = new Date()): Promise<string> {
  const member = await db.query('SELECT 1 FROM members WHERE workspace_id = $1 AND actor_id = $2', [actor.workspaceId, actor.actorId]);
  if (!member.rowCount) throw forbidden('not_a_member');
  const token = `jbk_${randomToken()}`;
  await db.query('INSERT INTO api_tokens (token_hash, workspace_id, actor_id, created_at) VALUES ($1, $2, $3, $4)', [
    sha256(token),
    actor.workspaceId,
    actor.actorId,
    now,
  ]);
  return token;
}

export async function revokeToken(db: Db, token: string, now = new Date()): Promise<void> {
  await db.query('UPDATE api_tokens SET revoked_at = $2 WHERE token_hash = $1 AND revoked_at IS NULL', [sha256(token), now]);
}

export interface Caller extends Actor {
  role: Role;
  /** Hash prefix used as a rate-limit key. Not reversible to the token. */
  tokenId: string;
}

const UNAUTHORIZED = new HttpError(401, 'unauthorized', 'A workspace token is required, sent as Authorization: Bearer. GET /api says how to get one.', {
  'www-authenticate': 'Bearer',
});

export async function authenticate(db: Db, req: IncomingMessage): Promise<Caller> {
  const header = req.headers.authorization;
  const match = typeof header === 'string' ? /^Bearer (jbk_[A-Za-z0-9_-]{43})$/.exec(header) : null;
  if (!match) throw UNAUTHORIZED;
  const hash = sha256(match[1]!);
  const result = await db.query(
    `SELECT t.workspace_id, t.actor_id, m.role FROM api_tokens t
       JOIN members m ON m.workspace_id = t.workspace_id AND m.actor_id = t.actor_id
      WHERE t.token_hash = $1 AND t.revoked_at IS NULL`,
    [hash],
  );
  const row = result.rows[0];
  if (!row) throw UNAUTHORIZED;
  return { workspaceId: row.workspace_id, actorId: row.actor_id, role: row.role, tokenId: hash.slice(0, 16) };
}
