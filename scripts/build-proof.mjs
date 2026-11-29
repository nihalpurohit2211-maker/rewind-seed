// ---------------------------------------------------------------------------
// Build docs/proof.html (W1.4)
//
// The static exhibit is generated from the real code path, never from typed
// numbers: a throwaway DB in os.tmpdir(), seeded, run through scenario f1 and
// repaired with A-1, then rendered by src/proof.js. data/world.db is never
// touched. The temp directory is removed on success and on failure.
// ---------------------------------------------------------------------------

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { repair } from '../src/repair.js';
import { renderProof } from '../src/proof.js';
import { setSink } from '../src/log.js';

// Keep stdout to the single gate line; the counters still increment.
setSink(() => {});

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const htmlPath = join(repoRoot, 'docs', 'proof.html');

const config = loadConfig({
  REWIND_ENV: 'test',
  DB_PATH: 'proof.db',
  MCP_WRITES: 'open',
  ADMIN_TOKEN: 'build-proof-admin-0000',
  TOKEN_SECRET: 'build-proof-token-secret-0123456789abcdef',
  ALLOW_RESET: 'true',
  LOG_LEVEL: 'error',
});

async function main() {
  const tempDir = mkdtempSync(join(tmpdir(), 'rewind-proof-'));
  const dbPath = join(tempDir, 'proof.db');

  try {
    const db = open(dbPath, config);
    try {
      await seed(db);
      runScenario(db, 'f1');
      repair(db, 'A-1', { at: '2026-11-28T00:02:00.000Z' });
      const html = renderProof(db, config);
      mkdirSync(dirname(htmlPath), { recursive: true });
      writeFileSync(htmlPath, html, 'utf8');
    } finally {
      db.close();
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  console.log('wrote docs/proof.html');
}

main().catch((error) => {
  process.stderr.write(`build-proof: ${error.message}\n`);
  process.exit(1);
});
