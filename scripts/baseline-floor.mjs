#!/usr/bin/env node
// ---------------------------------------------------------------------------
// Baseline floor (P1-05).
//
// Re-runs the phase-1 gates against throwaway databases and asserts every
// count meets or exceeds baseline.json. Exits 1 on any regression.
// baseline.json is never edited to make this script go green.
// ---------------------------------------------------------------------------

import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const baseline = JSON.parse(
  readFileSync(join(repoRoot, 'baseline.json'), 'utf8')
);

let failures = 0;

function floor(label, actual, expected) {
  if (!Number.isInteger(actual) || actual < expected) {
    failures += 1;
    console.log(
      `FLOOR FAIL: ${label} = ${actual === undefined ? 'missing' : actual}, floor = ${expected}`
    );
  }
}

function assertContains(label, output, token) {
  if (!output.includes(token)) {
    failures += 1;
    console.log(`FLOOR FAIL: ${label} missing "${token}"`);
  }
}

// Every gate manages its own databases: the in-process tests open their own
// os.tmpdir() databases, the seam harness gives each scenario a fresh mkdtemp
// dir, mcp-smoke is read-only against the local demo DB, and the demo rebuilds
// data/world.db deterministically. No gate here writes to a shared or live DB.
function run(cmd) {
  try {
    return {
      out: execSync(cmd, {
        shell: true,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        cwd: repoRoot,
      }),
      code: 0,
    };
  } catch (error) {
    return {
      out: `${error.stdout ?? ''}${error.stderr ?? ''}`,
      code: error.status ?? 1,
    };
  }
}

// 1. In-process tests.
const test = run('npm test');
const testPass = Number((test.out.match(/\bpass (\d+)/) ?? [])[1]);
const testFail = Number((test.out.match(/\bfail (\d+)/) ?? [])[1]);
floor('in-process tests', testPass, baseline.floor_inproc_tests);
if (testFail !== 0 || test.code !== 0) {
  failures += 1;
  console.log('FLOOR FAIL: in-process tests did not pass clean');
}
console.log(test.out.trim().split(/\r?\n/).slice(-4).join('\n'));

// 2. Seam (native-process container seam).
const seam = run('npm run test:seam');
const seamPass = Number((seam.out.match(/\bpass (\d+)/) ?? [])[1]);
floor('seam tests', seamPass, baseline.floor_seam_tests);
if (seam.code !== 0) {
  failures += 1;
  console.log('FLOOR FAIL: seam did not pass clean');
}
console.log(seam.out.trim().split(/\r?\n/).slice(-4).join('\n'));

// 3. Golden-check: regression lock on the section-10 transcript.
assertContains('golden-check', run('npm run golden-check').out, 'golden: ok');

// 4. MCP smoke against the throwaway database.
assertContains('mcp-smoke', run('npm run mcp-smoke').out, 'mcp-smoke: 4/4');

// 5. Demo rebuilds the local demo world deterministically.
const demo = run('npm run demo');
if (demo.code !== 0 || !demo.out.includes('all seven rules PASS')) {
  failures += 1;
  console.log('FLOOR FAIL: demo did not pass clean');
}

if (failures > 0) {
  console.log(`BASELINE FLOOR FAIL: ${failures} gate(s) below floor`);
  process.exit(1);
}
console.log('BASELINE FLOOR PASS');
process.exit(0);
