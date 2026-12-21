import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ProviderDouble } from '../src/adapters/double.ts';
import { type Registry, sandboxRegistry } from '../src/adapters/registry.ts';
import { type AppOptions, createApp, type RequestLogEntry } from '../src/api/app.ts';
import { issueToken } from '../src/api/auth.ts';
import { webFiles } from '../src/api/node-files.ts';
import type { Db } from '../src/ledger/db.ts';
import { createWorkspace } from '../src/ledger/ledger.ts';
import { NOW } from './helpers.ts';

export interface TestApp {
  url: string;
  log: RequestLogEntry[];
  registry: Registry;
  model: ProviderDouble;
  data: ProviderDouble;
  /** Moves the server clock. Tests use it to expire sessions and quotes. */
  time: { now: Date };
  close(): Promise<void>;
}

export async function startApp(db: Db, overrides: Partial<AppOptions> = {}): Promise<TestApp> {
  const registry = sandboxRegistry();
  const log: RequestLogEntry[] = [];
  const time = { now: NOW };
  const server: Server = createServer(
    createApp({ db, registry, files: webFiles, build: 'test-build', schemaVersion: 1, clock: () => time.now, log: (entry) => log.push(entry), ...overrides }),
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    log,
    registry,
    model: registry.get('sandbox-model')!.adapter as ProviderDouble,
    data: registry.get('sandbox-data')!.adapter as ProviderDouble,
    time,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export interface Answer {
  status: number;
  headers: Headers;
  text: string;
  // biome-ignore lint/suspicious/noExplicitAny: test assertions read arbitrary response fields.
  json: any;
}

async function answer(response: Response): Promise<Answer> {
  const text = await response.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: response.status, headers: response.headers, text, json };
}

export const key = () => `k-${randomUUID()}`;

/** An anonymous visitor: keeps the sandbox cookie and CSRF token the way a browser tab would. */
export class Visitor {
  cookie = '';
  csrf = '';
  private readonly base: string;

  constructor(app: TestApp) {
    this.base = app.url;
  }

  async open(): Promise<Answer> {
    const result = await answer(await fetch(`${this.base}/api/sandbox/session`, { headers: this.cookie ? { cookie: this.cookie } : {} }));
    const set = result.headers.getSetCookie()[0];
    if (set) this.cookie = set.split(';')[0]!;
    this.csrf = result.json?.csrfToken ?? this.csrf;
    return result;
  }

  run(limitMicros: unknown, idempotencyKey: string = key(), extra: { headers?: Record<string, string>; body?: Record<string, unknown> } = {}): Promise<Answer> {
    return fetch(`${this.base}/api/sandbox/jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: this.cookie, 'x-csrf-token': this.csrf, 'idempotency-key': idempotencyKey, ...extra.headers },
      body: JSON.stringify({ scenarioId: 'market-brief', limitMicros, ...extra.body }),
    }).then(answer);
  }

  /** A state-changing sandbox call with this visitor's cookie and CSRF token. */
  post(path: string, body: unknown, idempotencyKey?: string, headers: Record<string, string> = {}): Promise<Answer> {
    const all: Record<string, string> = { 'content-type': 'application/json', cookie: this.cookie, 'x-csrf-token': this.csrf, ...headers };
    if (idempotencyKey) all['idempotency-key'] = idempotencyKey;
    return fetch(`${this.base}${path}`, { method: 'POST', headers: all, body: JSON.stringify(body) }).then(answer);
  }

  get(path: string): Promise<Answer> {
    return fetch(`${this.base}${path}`, { headers: this.cookie ? { cookie: this.cookie } : {} }).then(answer);
  }

  /** Starts an owner-review job and returns its first view. */
  review(outputId = 'table', idempotencyKey: string = key()): Promise<Answer> {
    return this.post('/api/sandbox/reviews', { scenarioId: 'owner-review', questionId: 'fastest-line', outputId }, idempotencyKey);
  }

  statement(jobId: string, format = 'json'): Promise<Answer> {
    return fetch(`${this.base}/api/sandbox/jobs/${jobId}/statement?format=${format}`, { headers: this.cookie ? { cookie: this.cookie } : {} }).then(answer);
  }
}

/** A workspace member calling /v1 with a bearer token. */
export class Client {
  readonly token: string;
  private readonly base: string;

  constructor(app: TestApp, token: string) {
    this.base = app.url;
    this.token = token;
  }

  post(path: string, body: unknown, idempotencyKey?: string): Promise<Answer> {
    const headers: Record<string, string> = { 'content-type': 'application/json', authorization: `Bearer ${this.token}` };
    if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
    return fetch(`${this.base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) }).then(answer);
  }

  get(path: string): Promise<Answer> {
    return fetch(`${this.base}${path}`, { headers: { authorization: `Bearer ${this.token}` } }).then(answer);
  }

  async job(limitMicros: string, extra: Record<string, unknown> = {}): Promise<string> {
    const created = await this.post('/v1/jobs', { policyId: 'sandbox-market-brief', clientRef: 'client-a', limitMicros, ...extra });
    if (created.status !== 201) throw new Error(`Job was not created: ${created.text}`);
    return created.json.jobId;
  }

  operate(jobId: string, tool: string, idempotencyKey: string = key(), label = `Run ${tool}`): Promise<Answer> {
    const provider = tool === 'dataset-lookup' ? 'sandbox-data' : 'sandbox-model';
    return this.post(`/v1/jobs/${jobId}/operations`, { provider, tool, label }, idempotencyKey);
  }
}

export async function team(db: Db, app: TestApp): Promise<{ workspaceId: string; owner: Client; operator: Client }> {
  const workspaceId = `http-${randomUUID()}`;
  await createWorkspace(
    db,
    {
      id: workspaceId,
      name: 'HTTP test workspace',
      members: [
        { actorId: 'owner-1', role: 'owner' },
        { actorId: 'operator-1', role: 'operator' },
      ],
    },
    NOW,
  );
  return {
    workspaceId,
    owner: new Client(app, await issueToken(db, { workspaceId, actorId: 'owner-1' }, NOW)),
    operator: new Client(app, await issueToken(db, { workspaceId, actorId: 'operator-1' }, NOW)),
  };
}
