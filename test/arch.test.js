import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readdirSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('..', import.meta.url)));

// Ledger writes (INSERT/UPDATE/DELETE on the ledger table) must live only in
// src/gateway.js and the migrations, so the hash chain is never bypassed.
const LEDGER_WRITE = /INSERT\s+INTO\s+ledger|UPDATE\s+ledger|DELETE\s+FROM\s+ledger/i;

// Handlers must not write world tables directly; every write funnels through
// gateway.write.
const WORLD_WRITE = /INSERT\s+INTO|UPDATE\s+\w+|DELETE\s+FROM\s+\w+/i;

function jsFiles(dir) {
  let out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) {
        out = out.concat(jsFiles(full));
      }
    } else if (entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

const srcFiles = jsFiles(join(root, 'src'));
const migrationFiles = jsFiles(join(root, 'migrations'));

test('arch rule 1: ledger writes only in gateway and migrations [LED-01]', () => {
  const allowed = new Set(['src/gateway.js']);
  const violations = [];
  for (const f of [...srcFiles, ...migrationFiles]) {
    const rel = f.replace(root, '').replace(/\\/g, '/');
    const text = readFileSync(f, 'utf8');
    if (LEDGER_WRITE.test(text) && !allowed.has(rel)) {
      violations.push(rel);
    }
  }
  assert.deepEqual(violations, [], `ledger writes outside gateway/migrations: ${violations.join(', ')}`);
});

test('arch rule 6: handlers perform no direct SQL writes [LED-01]', () => {
  const toolsText = readFileSync(join(root, 'src/tools.js'), 'utf8');
  assert.equal(WORLD_WRITE.test(toolsText), false, 'tools handlers must not write SQL directly');
});

test('arch rule 7: reserved (stub) [LED-01]', () => {
  // Placeholder for a future architecture rule; intentionally empty.
});
