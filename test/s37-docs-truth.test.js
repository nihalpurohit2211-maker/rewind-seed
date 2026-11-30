import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const repoRoot = process.cwd();

test('docs/transfer.md carries the HISTORICAL banner', () => {
  const transfer = readFileSync(join(repoRoot, 'docs/transfer.md'), 'utf8');
  assert.equal(transfer.split(/\r?\n/)[0], '# HISTORICAL');
  assert.ok(
    transfer.includes('Superseded by PRD v2 and PLAN v2'),
    'transfer.md must state it is superseded'
  );
});

test('README states the authority order', () => {
  const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
  assert.ok(readme.includes('## Authority order'), 'README must have an Authority order section');
  assert.ok(
    readme.includes('passing code and tests → PRD.md → everything else is historical'),
    'README must state the authority order'
  );
});

test('old PRD and PLAN are archived under docs/archive/', () => {
  const archive = readdirSync(join(repoRoot, 'docs/archive'));
  assert.ok(
    archive.includes('PRD-v1.md'),
    'docs/archive/ must contain the archived v1 PRD'
  );
  assert.ok(
    archive.includes('PLAN-v1.md'),
    'docs/archive/ must contain the archived v1 PLAN'
  );
});

test('DEPLOY.md documents the local reset path', () => {
  const deploy = readFileSync(join(repoRoot, 'DEPLOY.md'), 'utf8');
  assert.ok(
    deploy.includes('## 9. Local reset (throwaway DB)'),
    'DEPLOY.md must document the local reset path'
  );
  assert.ok(
    deploy.includes('ALLOW_RESET=false'),
    'DEPLOY.md must state prod runs ALLOW_RESET=false'
  );
  assert.ok(
    deploy.includes('warnings: ["reset_enabled"]'),
    'DEPLOY.md must document the reset_enabled health warning'
  );
});
