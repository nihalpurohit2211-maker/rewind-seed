import { migrations as defaults } from '../migrations/index.js';
import { log } from './log.js';
const BASELINE = ['agents','alerts','audit_notes','incidents','invoices','ledger','orders','payments','purchase_orders','receipts'];
export function migrate(db, ctx = {}, list = defaults) {
  let current = db.pragma('user_version', { simple: true });
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
  if (current === 0 && tables.length > 0) {
    if (tables.join(',') !== BASELINE.join(',')) throw new Error(`migrate: unrecognised database (tables: ${tables.join(',')}); refusing to modify it`);
    db.pragma('user_version = 1'); current = 1;
  }
  const latest = list.at(-1).id;
  if (current > latest) throw new Error(`migrate: database schema ${current} is newer than this build (${latest})`);
  for (const m of list.filter(m => m.id > current)) {
    db.transaction(() => { m.up(db, ctx); db.pragma(`user_version = ${m.id}`); })();
    log('info', 'migrate.applied', { id: m.id, name: m.name });
  }
  return db.pragma('user_version', { simple: true });
}
