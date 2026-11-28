#!/usr/bin/env node
// usage: node scripts/gate.mjs "<command>" "<expected token>"...
import { execSync } from 'node:child_process';

const [cmd, ...tokens] = process.argv.slice(2);
if (!cmd) {
  console.log('GATE FAIL: usage: node scripts/gate.mjs "<command>" "<expected token>"...');
  process.exit(1);
}

let out = '';
let code = 0;
try {
  out = execSync(cmd, {
    shell: true,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
} catch (error) {
  out = `${error.stdout ?? ''}${error.stderr ?? ''}`;
  code = error.status ?? 1;
}

const lines = out.split(/\r?\n/);
if (lines.length && lines[lines.length - 1] === '') lines.pop();
console.log(lines.slice(-40).join('\n'));

if (code !== 0) {
  console.log(`GATE FAIL: exit ${code}`);
  process.exit(1);
}

const escape = (token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
for (const token of tokens) {
  const pattern = new RegExp(`(^|[^A-Za-z0-9_])${escape(token)}([^A-Za-z0-9_]|$)`);
  if (!pattern.test(out)) {
    console.log(`GATE FAIL: missing '${token}'`);
    process.exit(1);
  }
}

console.log('GATE PASS');
process.exit(0);
