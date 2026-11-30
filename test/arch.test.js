import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readdirSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('..', import.meta.url)));

// Ledger writes (INSERT/UPDATE/DELETE on the ledger table) must live only in
// src/gateway.js and the migrations, so the hash chain is never bypassed.
const LEDGER_WRITE = /INSERT\s+INTO\s+ledger|UPDATE\s+ledger|DELETE\s+FROM\s+ledger/i;

// Control-plane writes (INSERT/UPDATE/DELETE on control_events) must live only
// in src/control.js and the migrations, so the control chain is never bypassed.
const CONTROL_WRITE = /INSERT\s+INTO\s+control_events|UPDATE\s+control_events|DELETE\s+FROM\s+control_events/i;

// Control-plane tables (control_events, incidents, evidence_items, scan_runs,
// integration_events) must not be written directly by handlers; every write
// funnels through the engine modules (control.js, incidents.js, evidence.js).
const CONTROL_TABLE_WRITE = /INSERT\s+INTO\s+(control_events|incidents|evidence_items|scan_runs|integration_events)|UPDATE\s+(control_events|incidents|evidence_items|scan_runs|integration_events)|DELETE\s+FROM\s+(control_events|incidents|evidence_items|scan_runs|integration_events)/i;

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

test('arch rule 2: control_events writes only in control.js and migrations [LED-06]', () => {
  const allowed = new Set(['src/control.js']);
  const violations = [];
  for (const f of [...srcFiles, ...migrationFiles]) {
    const rel = f.replace(root, '').replace(/\\/g, '/');
    const text = readFileSync(f, 'utf8');
    if (CONTROL_WRITE.test(text) && !allowed.has(rel)) {
      violations.push(rel);
    }
  }
  assert.deepEqual(violations, [], `control_events writes outside control.js/migrations: ${violations.join(', ')}`);
});

test('arch rule 3: handlers perform no direct control-plane table writes [LED-06]', () => {
  const toolsText = readFileSync(join(root, 'src/tools.js'), 'utf8');
  assert.equal(CONTROL_TABLE_WRITE.test(toolsText), false, 'tools handlers must not write control-plane tables directly');
});

// Planner and escalation modules must not import execute or gateway, so the
// control plane (decisions) is strictly separated from the write path.
const NO_EXECUTE_GATEWAY = /from ['"]\.\.\/engine\/execute['"]|from ['"]\.\.\/gateway['"]/;

test('arch rule 4: planner and escalation modules do not import execute or gateway', () => {
  const allowed = new Set(['src/engine/plan.js', 'src/engine/escalate.js']);
  const violations = [];
  for (const f of srcFiles) {
    const rel = f.replace(root, '').replace(/\\/g, '/');
    if (!allowed.has(rel)) continue;
    const text = readFileSync(f, 'utf8');
    if (NO_EXECUTE_GATEWAY.test(text)) {
      violations.push(rel);
    }
  }
  assert.deepEqual(violations, [], `planner/escalate imports execute or gateway: ${violations.join(', ')}`);
});

test('arch rule 5: safety module does not import execute or gateway', () => {
  const safetyText = readFileSync(join(root, 'src/engine/safety.js'), 'utf8');
  assert.equal(NO_EXECUTE_GATEWAY.test(safetyText), false, 'safety module must not import execute or gateway');
});

test('arch rule 6: handlers perform no direct SQL writes [LED-01]', () => {
  const toolsText = readFileSync(join(root, 'src/tools.js'), 'utf8');
  assert.equal(WORLD_WRITE.test(toolsText), false, 'tools handlers must not write SQL directly');
});

test('arch rule 7: reserved (stub) [LED-01]', () => {
  // Placeholder for a future architecture rule; intentionally empty.
});
