// ---------------------------------------------------------------------------
// golden-check — regression lock for the §10 transcript
//
// Runs `node src/cli.js`, normalises the parts that are allowed to vary (the
// 64-hex receipt hash and any ISO timestamp), and diffs the result line-by-line
// against GOLDEN/demo.txt. On a mismatch it prints the first differing line
// with three lines of context and exits 1; on a match it prints `golden: ok`.
// ---------------------------------------------------------------------------

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');
const goldenPath = join(repoRoot, 'GOLDEN', 'demo.txt');

function normalize(text) {
  return text
    .replace(/[0-9a-f]{64}/g, '<HASH>')
    .replace(/\d{4}-\d\d-\d\dT[0-9:.]+Z/g, '<AT>');
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const run = spawnSync(process.execPath, ['src/cli.js'], {
  cwd: repoRoot,
  encoding: 'utf8',
});

if (run.error) {
  fail(`golden: failed to run src/cli.js: ${run.error.message}`);
}
if (run.status !== 0) {
  fail(
    `golden: src/cli.js exited ${run.status}\n${run.stderr ?? ''}`.trimEnd()
  );
}

let goldenRaw;
try {
  goldenRaw = readFileSync(goldenPath, 'utf8');
} catch (err) {
  fail(`golden: cannot read GOLDEN/demo.txt: ${err.message}`);
}

const actual = normalize(run.stdout).split(/\r?\n/);
const expected = normalize(goldenRaw).split(/\r?\n/);

const longest = Math.max(actual.length, expected.length);
let mismatch = -1;
for (let i = 0; i < longest; i += 1) {
  if (actual[i] !== expected[i]) {
    mismatch = i;
    break;
  }
}

if (mismatch === -1) {
  process.stdout.write('golden: ok\n');
  process.exit(0);
}

const from = Math.max(0, mismatch - 3);
const to = Math.min(longest, mismatch + 4);

const out = [];
out.push(`golden: mismatch at line ${mismatch + 1}`);
for (let i = from; i < to; i += 1) {
  const marker = i === mismatch ? '>' : ' ';
  out.push(`${marker} ${String(i + 1).padStart(3)} expected: ${JSON.stringify(expected[i] ?? null)}`);
  out.push(`${marker} ${String(i + 1).padStart(3)} actual:   ${JSON.stringify(actual[i] ?? null)}`);
}
process.stderr.write(`${out.join('\n')}\n`);
process.exit(1);
