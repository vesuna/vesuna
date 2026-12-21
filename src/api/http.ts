import type { IncomingMessage } from 'node:http';

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers: Record<string, string>;

  constructor(status: number, code: string, message: string, headers: Record<string, string> = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export interface Reply {
  status: number;
  json?: unknown;
  text?: string;
  /** Binary body, for the few image files. */
  bytes?: Uint8Array;
  contentType?: string;
  headers?: Record<string, string | string[]>;
}

export interface Context {
  req: IncomingMessage;
  url: URL;
  params: Record<string, string>;
  now: Date;
  ip: string;
  /** Adds fields to this request's log entry. Never pass bodies, tokens or cookies. */
  note(fields: Record<string, unknown>): void;
}

export type Handler = (ctx: Context) => Promise<Reply>;

export interface Route {
  method: string;
  template: string;
  pattern: RegExp;
  handler: Handler;
}

export function route(method: string, template: string, handler: Handler): Route {
  const source = template.replace(/:([a-zA-Z]+)/g, '(?<$1>[A-Za-z0-9-]{1,64})');
  return { method, template, pattern: new RegExp(`^${source}$`), handler };
}

const BODY_LIMIT = 16 * 1024;

export async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'application/json') throw new HttpError(415, 'unsupported_media_type', 'Send the body as application/json.');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > BODY_LIMIT) throw new HttpError(413, 'body_too_large', 'Request body is too large.', { connection: 'close' });
    chunks.push(chunk as Buffer);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'body_malformed', 'Request body is not valid JSON.');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'body_malformed', 'Request body must be a JSON object.');
  }
  return parsed as Record<string, unknown>;
}

type FieldKind = 'string' | 'string?' | 'integer' | 'integer?';
type Shaped<S extends Record<string, FieldKind>> = {
  [K in keyof S]: S[K] extends 'string' ? string : S[K] extends 'string?' ? string | undefined : S[K] extends 'integer' ? number : number | undefined;
};

/** Accepts exactly the listed fields. An unknown field is an error, so nothing unreviewed can ride along into storage. */
export function shape<S extends Record<string, FieldKind>>(body: Record<string, unknown>, spec: S): Shaped<S> {
  for (const key of Object.keys(body)) {
    if (!Object.hasOwn(spec, key)) throw new HttpError(400, 'field_unknown', `Unknown field: ${key.slice(0, 40)}.`);
  }
  const out: Record<string, unknown> = {};
  for (const [key, kind] of Object.entries(spec)) {
    const value = body[key];
    const optional = kind.endsWith('?');
    if (value === undefined || value === null) {
      if (!optional) throw new HttpError(400, 'field_missing', `Missing field: ${key}.`);
      continue;
    }
    const ok = kind.startsWith('string') ? typeof value === 'string' && value.length <= 200 : Number.isSafeInteger(value);
    if (!ok) throw new HttpError(400, 'field_invalid', `Field ${key} has the wrong type.`);
    out[key] = value;
  }
  return out as Shaped<S>;
}

const KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export function idempotencyKey(req: IncomingMessage): string {
  const value = req.headers['idempotency-key'];
  if (typeof value !== 'string' || !KEY_PATTERN.test(value)) {
    throw new HttpError(400, 'idempotency_key_required', 'Send an Idempotency-Key header of 8 to 128 letters, digits, hyphens or underscores.');
  }
  return value;
}

export function format(url: URL): 'json' | 'csv' {
  const value = url.searchParams.get('format') ?? 'json';
  if (value !== 'json' && value !== 'csv') throw new HttpError(400, 'format_unsupported', 'format must be json or csv.');
  return value;
}

/** Fixed-window counter held in memory. It resets on restart and belongs to one running instance, which is enough for one deployable app. */
export class RateLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  take(key: string, limit: number, windowMs: number, now: Date): void {
    const time = now.getTime();
    if (this.windows.size > 50_000) {
      for (const [k, w] of this.windows) if (w.resetAt <= time) this.windows.delete(k);
    }
    let window = this.windows.get(key);
    if (!window || window.resetAt <= time) {
      window = { count: 0, resetAt: time + windowMs };
      this.windows.set(key, window);
    }
    window.count += 1;
    if (window.count > limit) {
      const seconds = Math.max(1, Math.ceil((window.resetAt - time) / 1000));
      throw new HttpError(429, 'rate_limited', 'Too many requests. Try again shortly.', { 'retry-after': String(seconds) });
    }
  }
}

/**
 * The address rate limits are keyed on. With no proxy it is the socket peer. Behind a known number of proxies it is
 * the entry that many places from the right of X-Forwarded-For, which is the last one a trusted proxy wrote.
 * Entries further left come from the client and are never believed.
 */
export function clientAddress(req: IncomingMessage, trustedProxyHops: number): string {
  const peer = req.socket.remoteAddress ?? 'unknown';
  if (trustedProxyHops <= 0) return peer;
  const header = req.headers['x-forwarded-for'];
  const chain = (Array.isArray(header) ? header.join(',') : (header ?? ''))
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  return chain.at(-trustedProxyHops) ?? peer;
}
