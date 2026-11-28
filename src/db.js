import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';

const here = dirname(fileURLToPath(import.meta.url));
const schemaPath = join(here, 'schema.sql');

export function open(path) {
  const db = new Database(path);
  db.pragma('journal_mode = DELETE');
  db.exec(readFileSync(schemaPath, 'utf8'));
  return db;
}
