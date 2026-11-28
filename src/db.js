import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';

const here = dirname(fileURLToPath(import.meta.url));
const schemaPath = join(here, 'schema.sql');

export function open(path) {
  const db = new Database(path);
  db.pragma('journal_mode = DELETE');

  // Apply the schema only when the database has no user tables yet. This keeps
  // open() idempotent for an existing file, so seeding can be re-run safely.
  const { n } = db
    .prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
    )
    .get();

  if (n === 0) {
    db.exec(readFileSync(schemaPath, 'utf8'));
  }

  return db;
}
