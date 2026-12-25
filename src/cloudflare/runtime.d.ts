// The parts of the Cloudflare Workers runtime this project uses, declared by hand so the Node type check covers the Worker too.

interface SqlCursor {
  toArray(): Record<string, unknown>[];
  one(): Record<string, unknown>;
}

interface DurableStorage {
  sql: { exec(query: string, ...bindings: unknown[]): SqlCursor };
  transaction<T>(closure: () => Promise<T>): Promise<T>;
  getAlarm(): Promise<number | null>;
  setAlarm(time: number): Promise<void>;
  getCurrentBookmark(): Promise<string>;
  getBookmarkForTime(time: number | Date): Promise<string>;
  onNextSessionRestoreBookmark(bookmark: string): Promise<string>;
}

interface DurableState {
  storage: DurableStorage;
  waitUntil(promise: Promise<unknown>): void;
  abort(reason?: string): void;
}

interface Fetcher {
  fetch(request: Request | string): Promise<Response>;
}

interface DurableNamespace {
  getByName(name: string): Fetcher;
}

declare module 'cloudflare:workers' {
  export abstract class DurableObject<Env = unknown> {
    protected ctx: DurableState;
    protected env: Env;
    constructor(ctx: DurableState, env: Env);
  }
}
