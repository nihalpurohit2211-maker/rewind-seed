import test from 'node:test';
import assert from 'node:assert/strict';
import { setSink, log, pathTokenAllowed, MCP_PATH_TOKEN } from '../src/log.js';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

test('MCP_PATH_TOKEN is off by default', () => {
  assert.equal(MCP_PATH_TOKEN, false);
});

test('pathTokenAllowed outside production, refused in production unless opted in', () => {
  const mod = pathToFileURL(`${process.cwd()}/src/log.js`).href;
  assert.equal(pathTokenAllowed(), true, 'non-production allows path tokens');
  const prod = execFileSync(
    process.execPath,
    ['--input-type=module', '-e', `import { pathTokenAllowed } from '${mod}'; console.log(pathTokenAllowed())`],
    { env: { ...process.env, REWIND_ENV: 'production' }, encoding: 'utf8' }
  ).trim();
  assert.equal(prod, 'false', 'production refuses path tokens');
  const prodDemo = execFileSync(
    process.execPath,
    ['--input-type=module', '-e', `import { pathTokenAllowed } from '${mod}'; console.log(pathTokenAllowed())`],
    { env: { ...process.env, REWIND_ENV: 'production', MCP_PATH_TOKEN: '1' }, encoding: 'utf8' }
  ).trim();
  assert.equal(prodDemo, 'true', 'production demo opts path tokens in');
});

test('log redacts bearer values and /mcp/<secret> path secrets [SEC-07 D14]', (t) => {
  const captured = [];
  setSink((line) => captured.push(line));
  t.after(() => setSink());

  log('error', 'mcp.call', {
    path: '/mcp/' + 'actual-secret-value-1234567890',
    authorization: 'Bearer actual-bearer-value-abcdef1234567890',
    tool: 'rollback_agent',
  });

  const output = captured.join('');
  assert.ok(!output.includes('actual-secret-value'), 'path secret redacted');
  assert.ok(!output.includes('actual-bearer-value'), 'bearer value redacted');
  assert.ok(output.includes('[redacted]'), 'redaction marker present');
});
