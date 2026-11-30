import { createApp } from '../src/mcp.js';
import { open } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import { seed } from '../src/seed.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'rewind-dash-'));
const config = loadConfig({
  REWIND_ENV: 'test',
  DB_PATH: join(dir, 'world.db'),
  MCP_AUTH_MODE: 'open',
  ALLOW_RESET: 'true',
  ALLOW_FAULTS: 'on',
  TOKEN_SECRET: 'test-token-secret-0123456789abcdefghij',
  ADMIN_TOKEN: 'test-admin-token-0123456789',
  LOG_LEVEL: 'error',
});
const db = open(config.dbPath, config);
await seed(db);
const app = createApp({ db, config });
await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
const port = app.server.address().port;
const base = 'http://127.0.0.1:' + port;

const pages = [
  '/console',
  '/console/incidents',
  '/console/incidents/INC-A-1042-QTY',
  '/console/repairs',
  '/console/compare',
  '/console/receipts',
  '/console/blast',
  '/console/activity',
  '/console/integrations',
  '/console/policies',
  '/console/history',
  '/console/world',
];

for (const path of pages) {
  const res = await fetch(base + path);
  const text = await res.text();
  console.log(`${res.status} ${path} - ${text.length} bytes`);
  if (res.status !== 200 && res.status !== 404) {
    console.log('  ERROR:', text.slice(0, 200));
  }
}

// Save overview for inspection
const overview = await (await fetch(base + '/console')).text();
import { writeFileSync } from 'node:fs';
writeFileSync('console-overview.html', overview);
console.log('\nSaved overview to console-overview.html');

await app.close();
db.close();
rmSync(dir, { recursive: true, force: true });