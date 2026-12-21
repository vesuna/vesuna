import type { SqlDriver } from '../ledger/db.ts';

/** The SQLite database that belongs to one Durable Object. Only that object can reach it, and it handles one event at a time. */
export function storageDriver(storage: DurableStorage): SqlDriver {
  return {
    run(sql, params, returnsRows) {
      const rows = storage.sql.exec(sql, ...params).toArray();
      if (returnsRows) return { rows, changes: 0 };
      return { rows: [], changes: Number(storage.sql.exec('SELECT changes() AS n').one().n) };
    },
    script: (sql) => {
      storage.sql.exec(sql);
    },
    transaction: (fn) => storage.transaction(fn),
    close: () => {},
  };
}
