import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { applyMigrations, createDb, type Db, type Row, type SqlDriver } from './db.ts';

/** File database for the Node server, the command line and the tests. ":memory:" gives a database that lives with the process. */
function nodeDriver(path: string): SqlDriver {
  const database = new DatabaseSync(path);
  database.exec('PRAGMA foreign_keys = ON');
  if (path !== ':memory:') database.exec('PRAGMA journal_mode = WAL');
  return {
    run(sql, params, returnsRows) {
      const statement = database.prepare(sql);
      const values = params as SQLInputValue[];
      if (returnsRows) return { rows: statement.all(...values) as Row[], changes: 0 };
      return { rows: [], changes: Number(statement.run(...values).changes) };
    },
    script: (sql) => database.exec(sql),
    async transaction(fn) {
      database.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn();
        database.exec('COMMIT');
        return result;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => database.close(),
  };
}

/** Opens the database and brings its schema up to date before anything else can use it. */
export function connect(path: string): { db: Db; schemaVersion: number } {
  const driver = nodeDriver(path);
  const schemaVersion = applyMigrations(driver);
  return { db: createDb(driver), schemaVersion };
}
