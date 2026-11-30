import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

function run(args) {
  return spawnSync(process.execPath, args, { cwd: repoRoot, encoding: 'utf8' });
}

test('demo transcript prints all eight sections and the key lines [MCP-01]', () => {
  const result = run(['src/cli.js']);

  assert.equal(result.status, 0, result.stderr);
  const stdout = result.stdout;

  const headers = [
    '1. HEALTH',
    '2. ATTRIBUTION',
    '3. EVIDENCE',
    '4. REPAIR',
    '5. COUNTERFACTUAL',
    '6. HEALTH AFTER',
    '7. RECEIPT',
    '8. CONSEQUENCE',
  ];
  for (const header of headers) {
    assert.ok(stdout.includes(header), `missing section header: ${header}`);
  }

  const keyLines = [
    'INV-QTY-MATCH        FAIL  INV-1042.qty  first bad seq 10',
    'INV-NET-BASE         FAIL  INV-1042.net  first bad seq 11',
    'alert A-1 · BillingBot · seq 10 · confidence 1.0',
    'INV-1042.qty 40 → 180 broke INV-QTY-MATCH',
    'seq 6  AG-SEED   (first write) 40',
    'seq 10 AG-BILL   40 → 180',
    'seq 29 AG-REPAIR 180 → 40',
    'Recomputed 3. Preserved 15. Lost 0. Repaired 1.',
    'a snapshot restore would have lost 15 writes',
    'all seven rules PASS',
    'rows 32 · verified true',
    'PAY-1042 was issued for ₹95,580 against the broken payable. Not rewritten; re-issue it.',
  ];
  for (const line of keyLines) {
    assert.ok(stdout.includes(line), `missing key line: ${line}`);
  }
});

test('golden-check reports a clean match against GOLDEN/demo.txt', () => {
  const result = run(['scripts/golden-check.js']);

  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes('golden: ok'), result.stdout);
});
