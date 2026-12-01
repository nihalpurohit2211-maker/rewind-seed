import Database from 'better-sqlite3';
import { loadConfig } from './config.js';
import { migrate } from './migrate.js';

export function open(path, config = loadConfig()) {
  const db = new Database(path);

  if (path !== ':memory:') db.pragma('journal_mode = WAL');
  db.pragma(`busy_timeout = ${config.busyTimeoutMs}`);
  db.pragma(`synchronous = FULL`);

  migrate(db, { config });

  const origClose = db.close.bind(db);
  db.close = function () {
    try {
      // Switch out of WAL mode so file handles can be released on Windows
      db.pragma('journal_mode = DELETE');
    } catch {
      // Ignore checkpoint/journal_mode errors
    }
    try {
      origClose();
    } catch {
      // Ignore close errors - process exit cleans up handles
    }
  };

  return db;
}
