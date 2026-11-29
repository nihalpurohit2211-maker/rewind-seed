#!/usr/bin/env node
// ---------------------------------------------------------------------------
// run-seam — enumerate and run the seam tests (P3.1)
//
// usage: node scripts/run-seam.mjs <process|container>
//
// Windows cmd does not expand `seam/*.seam.mjs`, so the file list is built with
// readdirSync and handed to `node --test` explicitly. Container mode arrives in
// P4.2; until then it is a clear, non-zero placeholder.
// ---------------------------------------------------------------------------

import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');
const seamDir = join(repoRoot, 'seam');

const mode = process.argv[2];
if (mode !== 'process' && mode !== 'container') {
  console.error('seam: usage: node scripts/run-seam.mjs <process|container>');
  process.exit(1);
}

if (mode === 'container') {
  console.log('seam: container mode requires P4.2');
  process.exit(1);
}

const files = readdirSync(seamDir)
  .filter((name) => name.endsWith('.seam.mjs'))
  .sort()
  .map((name) => join(seamDir, name));

if (files.length === 0) {
  console.error('seam: no *.seam.mjs files found in seam/');
  process.exit(1);
}

const result = spawnSync(
  process.execPath,
  ['--test', '--test-concurrency=1', ...files],
  {
    env: { ...process.env, REWIND_MODE: mode },
    stdio: 'inherit',
    cwd: repoRoot,
  }
);

process.exit(result.status ?? 1);
