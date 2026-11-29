#!/usr/bin/env node
// ---------------------------------------------------------------------------
// check-docs (P5.1) — the gate for the three human artifacts
//
// Zero dependencies. Asserts:
//   README.md  has `## Limits` and the first five words of each of the eight
//              limit sentences (verbatim wording, PLAN.md P5.1).
//   DEMO.md    has exactly six `### Beat` headings and the contract numbers.
//   JUDGE.md   has exactly six `### Q` headings.
//
// Exit 0 prints exactly `docs: ok`. Exit 1 prints the first missing/invalid
// item and nothing else.
// ---------------------------------------------------------------------------

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

// The eight limit sentences, verbatim from PLAN.md P5.1. Only their first five
// words are asserted in the README, which is where the checker's contract
// stops.
const LIMITS = [
  'The payment is never rewritten. It is flagged, named as a downstream consequence, and left for a human to re-issue.',
  'Seven rules, all about invoices. A rule cannot catch an error derived consistently from another error (`INV-TAX-BASE` passes on f1 by construction).',
  'Attribution names the first write that broke a rule, not intent. Confidence 0.5 means no baseline; 0.8 means same entity and same timestamp, not a true batch.',
  'The ledger is tamper-evident, not tamper-proof. Triggers block edits through SQL and the hash chain detects edits to the file, but someone with file access can rewrite the whole chain consistently. Record `head_hash` from `/health` somewhere you trust to anchor it; this is not automated.',
  'One process, one SQLite file on one volume; every write is serialised by one immediate transaction, so concurrent writers take turns and both rows survive with last-writer-wins on the value. No high availability, no horizontal scale; backups are provider volume snapshots plus `VACUUM INTO`.',
  'Auth is one admin secret for the five write tools; reads, `initialize` and `tools/list` are deliberately unauthenticated, and the alternative capability URL puts that secret in a path (logged as `/mcp/[redacted]`). Scripted agents use demo fixture tokens that are never reachable from the network. No per-user identity, no rate limiting. Rotating `TOKEN_SECRET` invalidates every token; rotate each agent afterwards.',
  'Money is integer rupees; rates are data on the purchase order; rounding is `Math.round`.',
  'Reset archives the old world and starts a new one; it is disabled unless `ALLOW_RESET=true`. Scripted agents only; no LLM decides anything.',
];

const DEMO_REQUIRED = ['BillingBot', 'seq 10', '1.0', '32', 'seq 12'];

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function read(name) {
  try {
    return readFileSync(join(repoRoot, name), 'utf8');
  } catch (err) {
    fail(`${name}: unreadable (${err.message})`);
  }
}

function firstWords(sentence, count = 5) {
  return sentence.trim().split(/\s+/).slice(0, count).join(' ');
}

function countHeadings(text, prefix) {
  const matches = text.match(new RegExp(`^${prefix}`, 'gm'));
  return matches === null ? 0 : matches.length;
}

// --- README ---------------------------------------------------------------

const readme = read('README.md');
if (!readme.includes('## Limits')) {
  fail('README.md: missing `## Limits` heading');
}
for (const sentence of LIMITS) {
  const prefix = firstWords(sentence);
  if (!readme.includes(prefix)) {
    fail(`README.md: missing limit starting "${prefix}"`);
  }
}

// --- DEMO -----------------------------------------------------------------

const demo = read('DEMO.md');
const beats = countHeadings(demo, '### Beat ');
if (beats !== 6) {
  fail(`DEMO.md: expected 6 "### Beat" headings, found ${beats}`);
}
for (const needle of DEMO_REQUIRED) {
  if (!demo.includes(needle)) {
    fail(`DEMO.md: missing "${needle}"`);
  }
}

// --- JUDGE ----------------------------------------------------------------

const judge = read('JUDGE.md');
const questions = countHeadings(judge, '### Q');
if (questions !== 6) {
  fail(`JUDGE.md: expected 6 "### Q" headings, found ${questions}`);
}

process.stdout.write('docs: ok\n');
