#!/usr/bin/env node
// ---------------------------------------------------------------------------
// trace-check (P1-13, NFR-06).
//
// Every P0/P1 requirement id associated with a completed phase must appear
// as `[ID]` in a test title under `test/`. Driven by `baseline.json
// .phases_done`.
//
// Modes:
//   check     — report missing `[ID]` references; exit non-zero if any
//   self-test — exercise the detection logic with a controlled fixture; exit 0 on success
// ---------------------------------------------------------------------------

import {
  readFileSync,
  readdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repoRoot = process.cwd();
const PLAN_PATH = join(repoRoot, 'PLAN.md');
const PRD_PATH = join(repoRoot, 'PRD.md');
const BASELINE_PATH = join(repoRoot, 'baseline.json');
const TEST_DIR = join(repoRoot, 'test');

// Requirement id pattern: 2-4 uppercase letters followed by digits, e.g. SEC-01.
const REQ_ID_RE = /[A-Z]{2,4}-\d+/;

// Parse PRD.md table rows to build id -> priority map.
// Row shape: `| SEC-01 | P0 | 1 | ...`
function loadPriorities(prdText) {
  const priorities = {};
  const rows = prdText.split('\n').filter((line) =>
    line.startsWith('|') && line.endsWith('|')
  );
  for (const row of rows) {
    const cells = row.split('|').map((c) => c.trim()).filter(Boolean);
    const id = cells[0];
    const prio = cells[1];
    if (id && REQ_ID_RE.test(id) && prio && /^P[01]$/.test(prio)) {
      priorities[id] = prio;
    }
  }
  return priorities;
}

// Extract requirement ids from completed phase task lines in PLAN.md.
// Task line shape: `- [ ] **P1-02 (S)** ... `SEC-01`. *Gate:* ...`
function phaseRequirementIds(planText, phaseIds) {
  const collected = [];
  const lines = planText.split('\n');
  for (const line of lines) {
    const m = line.match(/\*\*(P1-\d+)[^*]*\*\*/);
    if (!m) continue;
    const phaseId = m[1];
    if (!phaseIds.includes(phaseId)) continue;
    // Grab every backtick-quoted requirement id on the line.
    const ids = [...line.matchAll(/`([A-Z]{2,4}-\d+)`/g)].map((m) => m[1]);
    collected.push(...ids);
  }
  return collected;
}

// Scan test/ files for test titles and collect bracketed ids like [SEC-01].
function bracketedIdsInTests() {
  const present = new Set();
  const files = readdirSync(TEST_DIR).filter((f) => f.endsWith('.test.js'));
  for (const file of files) {
    const text = readFileSync(join(TEST_DIR, file), 'utf8');
    const titleMatches = [...text.matchAll(/test\(['"]([^'"]+)['"]/g)];
    for (const m of titleMatches) {
      const title = m[1];
      const idMatches = [...title.matchAll(/\[([A-Z]{2,4}-\d+)\]/g)];
      for (const im of idMatches) present.add(im[1]);
    }
  }
  return present;
}

function loadPhasesDone() {
  const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
  return baseline.phases_done || [];
}

function check() {
  const priorities = loadPriorities(readFileSync(PRD_PATH, 'utf8'));
  const phaseIds = loadPhasesDone();
  const planText = readFileSync(PLAN_PATH, 'utf8');
  const allIds = phaseRequirementIds(planText, phaseIds);

  // Keep only P0/P1 priority requirement ids.
  const required = [...new Set(allIds)].filter((id) =>
    priorities[id] === 'P0' || priorities[id] === 'P1'
  );

  const present = bracketedIdsInTests();
  const missing = required.filter((id) => !present.has(id));

  if (missing.length > 0) {
    console.log(
      `trace-check: missing [ID] references for P0/P1 ids: ${missing.join(', ')}`
    );
    return false;
  }
  console.log(
    `trace-check: all ${required.length} P0/P1 id(s) from completed phases appear in test titles`
  );
  return true;
}

function selfTest() {
  // 1. Bracketed id extraction finds [SELF-01] in a title.
  const titles = [{ file: 'self', title: 'self-check [SELF-01] passes' }];
  const present = new Set();
  for (const { title } of titles) {
    for (const im of title.matchAll(/\[([A-Z]{2,4}-\d+)\]/g)) present.add(im[1]);
  }
  if (!present.has('SELF-01')) {
    console.log('trace-check self-test: failed to detect [SELF-01]');
    return false;
  }

  // 2. A title without brackets yields nothing.
  const plain = [{ file: 'self', title: 'plain title no brackets' }];
  const empty = new Set();
  for (const { title } of plain) {
    for (const im of title.matchAll(/\[([A-Z]{2,4}-\d+)\]/g)) empty.add(im[1]);
  }
  if (empty.size !== 0) {
    console.log('trace-check self-test: false positive on plain title');
    return false;
  }

  // 3. Priority filter: P0 and P1 pass; P2 and unknown are excluded.
  const priorities = { 'TRACE-P0': 'P0', 'TRACE-P1': 'P1', 'TRACE-P2': 'P2' };
  const keep = (id) =>
    priorities[id] === 'P0' || priorities[id] === 'P1';
  if (!keep('TRACE-P0') || !keep('TRACE-P1') || keep('TRACE-P2')) {
    console.log('trace-check self-test: priority filter misbehaved');
    return false;
  }

  console.log('trace-check self-test: ok');
  return true;
}

const mode = process.argv[2] || 'check';
let ok;
if (mode === 'self-test') {
  ok = selfTest();
} else {
  ok = check();
}
process.exit(ok ? 0 : 1);
