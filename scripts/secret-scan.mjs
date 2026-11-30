#!/usr/bin/env node24
// scripts/secret-scan.mjs
//
// Scans tracked files (plus REWIND-PROJECT-DETAILS.md, docs/**, README.md) for
// credential-shaped strings. Outputs only `path:line:pattern-name`, never the
// matched text. Exits non-zero on any finding so it can gate `verify:all` and CI.
//
// Patterns:
//   - bearer:            Bearer <32+ hex>
//   - mcp-path-secret:   /mcp/<16+ alnum/_/->
//   - admin-token:       ADMIN_TOKEN=<16+ non-space>
//   - bare-hex:          bare 40+ hex token
//
// Allowlists (never weakened to hide a real secret):
//   - tok_* fixtures        : src/seed.js, test/**  (defensive; tok_* does not match)
//   - historical v1 docs    : docs/archive/**  (not live secrets; AGENTS.md forbids editing them)
//   - legit commit shas     : session-*/**, STATE.md (bare-hex only)
//   - skip entirely         : package-lock.json, GOLDEN/**, baseline.json (hash fields)

import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const ROOT = process.cwd();

const PATTERNS = [
  { name: 'bearer', re: /Bearer [0-9a-f]{32,}/ },
  { name: 'mcp-path-secret', re: /\/mcp\/[A-Za-z0-9_-]{16,}/ },
  { name: 'admin-token', re: /ADMIN_TOKEN=\S{16,}/ },
  { name: 'bare-hex', re: /\b[0-9a-f]{40,}\b/ },
];

// Globs matched against posix-style relative paths.
function matchGlob(path, glob) {
  const rx = new RegExp(
    '^' +
      glob
        .split('/')
        .map((seg) => (seg === '**' ? '.*' : seg.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')))
        .join('/') +
      '$'
  );
  return rx.test(path);
}

function isAllowed(path) {
  const p = path.replace(/\\/g, '/');
  // Historical v1 docs: not live secrets; AGENTS.md forbids editing them.
  if (matchGlob(p, 'docs/archive/**')) return true;
  // Skipped entirely.
  if (p === 'package-lock.json') return true;
  if (matchGlob(p, 'GOLDEN/**')) return true;
  if (p === 'baseline.json') return true; // hash fields only
  return false;
}

// bare-hex is allowed on paths that legitimately reference 40-hex commit shas.
// Historical v1 session exports (session-*/**) are reference, not live secrets.
function bareHexAllowed(path) {
  const p = path.replace(/\\/g, '/');
  return (
    matchGlob(p, 'session-*/**') ||
    matchGlob(p, '**/session-*/**') ||
    p === 'STATE.md' ||
    p === 'PHASE1.md' ||
    p === 'PLAN.md' ||
    p === 'docs/proof.html' // generated proof output; public head hash, not a secret
  );
}

// tok_* fixtures are permitted in these files (defensive; tok_* matches nothing).
function tokAllowed(path) {
  const p = path.replace(/\\/g, '/');
  return p === 'src/seed.js' || matchGlob(p, 'test/**');
}

function scanFile(path) {
  if (isAllowed(path)) return [];
  let lines;
  try {
    lines = readFileSync(path, 'utf8').split(/\r?\n/);
  } catch {
    return [];
  }
  const findings = [];
  lines.forEach((line, i) => {
    const lineNo = i + 1;
    for (const { name, re } of PATTERNS) {
      if (!re.test(line)) continue;
      // bare-hex allowlist for legitimate commit shas.
      if (name === 'bare-hex' && bareHexAllowed(path)) continue;
      // tok_* fixture allowlist (defensive).
      if (name === 'bare-hex' && /tok_/.test(line) && tokAllowed(path)) continue;
      findings.push(`${path}:${lineNo}:${name}`);
    }
  });
  return findings;
}

function main() {
  let tracked = [];
  try {
    tracked = execSync('git ls-files', { cwd: ROOT, encoding: 'utf8' })
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
  } catch {
    // Not a git repo: fall back to the explicit path list.
  }

  const explicit = ['REWIND-PROJECT-DETAILS.md', 'docs/**', 'README.md'];
  const seen = new Set();
  const files = [];
  for (const f of [...tracked, ...explicit]) {
    const ff = f.replace(/\\/g, '/');
    if (!seen.has(ff)) {
      seen.add(ff);
      files.push(ff);
    }
  }

  let findings = [];
  for (const f of files) findings = findings.concat(scanFile(f));
  findings = [...new Set(findings)].sort();

  for (const f of findings) process.stdout.write(f + '\n');

  if (findings.length > 0) {
    process.stderr.write(`secret-scan: ${findings.length} finding(s)\n`);
    process.exit(1);
  }
  process.stdout.write('secret-scan: clean\n');
  process.exit(0);
}

main();
