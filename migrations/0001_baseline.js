import { readFileSync } from 'node:fs';
export const id = 1;
export const name = 'baseline';
// src/schema.sql is frozen at v0.1.0; never edit it, add a migration.
export function up(db) { db.exec(readFileSync(new URL('../src/schema.sql', import.meta.url), 'utf8')); }
