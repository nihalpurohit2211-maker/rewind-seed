import Database from 'better-sqlite3';
import { loadConfig } from './config.js';
import { migrate } from './migrate.js';

export function open(path, config = loadConfig()) {
  const db = new Database(path);

  if (path !== ':memory:') db.pragma('journal_mode = WAL');
  db.pragma(`busy_timeout = ${config.busyTimeoutMs}`);
  db.pragma('synchronous = FULL');

  migrate(db, { config });

  return db;
}
