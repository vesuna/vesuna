import { MIGRATIONS } from './schema.ts';

// biome-ignore lint/suspicious/noExplicitAny: rows are read by column name at the call site.
export type Row = Record<string, any>;

export interface QueryResult {
  // biome-ignore lint/suspicious/noExplicitAny: callers index rows directly, as they would with any SQL client.
  rows: any[];
  /** Rows returned by a read, or rows changed by a write. */
  rowCount: number;
}

export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<QueryResult>;
}

export interface Db extends Queryable {
  /** Runs the function alone, inside one transaction. Use only the client it is given: the outer handle waits for it. */
  tx<T>(fn: (client: Queryable) => Promise<T>): Promise<T>;
  end(): Promise<void>;
}

/**
 * The few calls a SQLite engine has to offer. Two exist: the file database used by the Node server and the tests,
 * and the storage of a Cloudflare Durable Object. Both are synchronous and single-writer.
 */
export interface SqlDriver {
  run(sql: string, params: unknown[], returnsRows: boolean): { rows: Row[]; changes: number };
  /** Runs several statements with no parameters. Used for schema files only. */
  script(sql: string): void;
  /** Commits when the function resolves and rolls back when it throws. */
  transaction<T>(fn: () => Promise<T>): Promise<T>;
  close(): void;
}

const DATE_COLUMN = /(_at|^deadline)$/;
const JSON_COLUMNS = new Set(['payload', 'response', 'dispatches', 'meta', 'approved_providers', 'allowed_tools']);

/** SQLite keeps dates and JSON as text. They are turned back into values here, by column name, so callers never parse. */
function decode(row: Row): Row {
  for (const name of Object.keys(row)) {
    const value = row[name];
    if (typeof value !== 'string') continue;
    if (DATE_COLUMN.test(name)) row[name] = new Date(value);
    else if (JSON_COLUMNS.has(name)) row[name] = JSON.parse(value);
  }
  // A plain object, whatever shape the engine hands back.
  return { ...row };
}

function encode(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'bigint') {
    // Amounts are capped far below this, so a larger value is a bug and must not be stored rounded.
    if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < -BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Integer is outside the exact range.');
    return Number(value);
  }
  if (typeof value === 'object' && !(value instanceof Uint8Array)) return JSON.stringify(value);
  return value;
}

/** Statements are written with numbered parameters ($1, $2). SQLite gets them as plain positional ones, in order of use. */
export function positional(sql: string, params: unknown[]): { sql: string; params: unknown[] } {
  const ordered: unknown[] = [];
  const text = sql.replace(/\$(\d+)/g, (_, index) => {
    ordered.push(encode(params[Number(index) - 1]));
    return '?';
  });
  return { sql: text, params: ordered };
}

/** A row with this key already exists. Both engines report it only as message text, so it is given a type here. */
export class UniqueViolation extends Error {
  constructor() {
    super('A row with this key already exists.');
    this.name = 'UniqueViolation';
  }
}

const RETURNS_ROWS = /^\s*(SELECT|WITH)\b|\bRETURNING\b/i;

function execute(driver: SqlDriver, sql: string, params: unknown[]): QueryResult {
  const statement = positional(sql, params);
  const returnsRows = RETURNS_ROWS.test(sql);
  let result: { rows: Row[]; changes: number };
  try {
    result = driver.run(statement.sql, statement.params, returnsRows);
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) throw new UniqueViolation();
    throw error;
  }
  const rows = result.rows.map(decode);
  return { rows, rowCount: returnsRows ? rows.length : result.changes };
}

/**
 * One statement or one transaction runs at a time. The engine has a single writer, so this queue is what gives
 * every balance decision a consistent view: no other statement can run between its read and its write.
 */
export function createDb(driver: SqlDriver): Db {
  let tail: Promise<unknown> = Promise.resolve();
  const alone = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => {});
    return run;
  };
  const direct: Queryable = { query: async (sql, params = []) => execute(driver, sql, params) };
  return {
    query: (sql, params = []) => alone(() => direct.query(sql, params)),
    tx: (fn) => alone(() => driver.transaction(() => fn(direct))),
    end: async () => driver.close(),
  };
}

export function tx<T>(db: Db, fn: (client: Queryable) => Promise<T>): Promise<T> {
  return db.tx(fn);
}

/** Applies schema versions that are not recorded yet and returns the version the database is on. */
export function applyMigrations(driver: SqlDriver): number {
  driver.script('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  const done = new Set(driver.run('SELECT version FROM schema_migrations', [], true).rows.map((row) => Number(row.version)));
  MIGRATIONS.forEach((sql, index) => {
    const version = index + 1;
    if (done.has(version)) return;
    driver.script(sql);
    driver.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [version, new Date().toISOString()], false);
  });
  return MIGRATIONS.length;
}

export async function schemaVersion(db: Queryable): Promise<number> {
  const result = await db.query('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations');
  return Number(result.rows[0]?.version);
}
