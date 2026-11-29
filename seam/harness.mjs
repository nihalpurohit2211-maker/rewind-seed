// ---------------------------------------------------------------------------
// Seam harness (P3.1)
//
// Start the real server as a child process on a fresh temp database, talk to it
// over HTTP, and tear it down cleanly. The same helpers become container-aware
// in P4.2; at this phase MODE is 'process'.
//
// Windows adaptation (D-034/D-035): a console process cannot receive a
// catchable SIGTERM, so `stop(h, 'SIGTERM')` POSTs the dev-only `/__shutdown`
// route (D-031) with the admin bearer and awaits the exit. SIGKILL force-kills
// on both platforms.
// ---------------------------------------------------------------------------

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';

export const MODE = process.env.REWIND_MODE ?? 'process'; // 'container' added in P4.2
export const ADMIN = 'seam-admin-token-0123456789';
export const SECRET = 'seam-secret-seam-secret-seam-secret-00';

export const freePort = () =>
  new Promise((ok, no) => {
    const s = net.createServer();
    s.on('error', no);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => ok(p));
    });
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const baseEnv = (h, writes, extra) => ({
  ...process.env,
  REWIND_ENV: 'test',
  HOST: '127.0.0.1',
  PORT: String(h.port),
  DB_PATH: join(h.dir, 'world.db'),
  TOKEN_SECRET: SECRET,
  ADMIN_TOKEN: ADMIN,
  MCP_WRITES: writes,
  ALLOW_RESET: 'true',
  ALLOW_TAMPER_DEMO: 'true',
  LOG_LEVEL: 'info',
  ...extra,
});

export async function start({ dir, writes = 'bearer', extraEnv = {} } = {}) {
  const h = {
    dir: dir ?? mkdtempSync(join(tmpdir(), 'rewind-seam-')),
    port: await freePort(),
    out: [],
    writes,
    extraEnv,
  };
  h.env = baseEnv(h, writes, extraEnv);
  h.proc = spawn(process.execPath, ['src/server.js'], {
    env: h.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const s of [h.proc.stdout, h.proc.stderr]) {
    s.on('data', (d) => h.out.push(String(d)));
  }
  h.exit = new Promise((r) =>
    h.proc.once('exit', (code, signal) => r({ code, signal }))
  );

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (h.proc.exitCode !== null || h.proc.signalCode !== null) {
      throw new Error(
        `seam: server exited before healthy (code ${h.proc.exitCode})\n` +
          h.out.join('')
      );
    }
    try {
      if ((await fetch(`http://127.0.0.1:${h.port}/health`)).ok) return h;
    } catch {
      // Not listening yet.
    }
    await sleep(100);
  }
  throw new Error('seam: server not healthy within 10s\n' + h.out.join(''));
}

// Race the exit against a bounded deadline so a wedged child cannot hang the
// test file; the fallback force-kills and still returns the real exit.
async function waitExit(h, ms) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), ms);
  });
  const result = await Promise.race([h.exit, timeout]);
  clearTimeout(timer);
  if (result && result.timedOut) {
    h.proc.kill('SIGKILL');
    return h.exit;
  }
  return result;
}

export async function stop(h, sig = 'SIGTERM') {
  if (sig === 'SIGKILL') {
    // Explicit 'SIGKILL' is a real force-kill on POSIX; Windows ignores the
    // signal name and terminates abruptly either way.
    h.proc.kill('SIGKILL');
    return h.exit;
  }

  if (process.platform === 'win32') {
    try {
      await fetch(`http://127.0.0.1:${h.port}/__shutdown`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ADMIN}` },
      });
    } catch {
      // Already gone; h.exit still settles.
    }
    return waitExit(h, 12000);
  }

  h.proc.kill(sig);
  return waitExit(h, 12000);
}

export async function restart(h, sig = 'SIGTERM') {
  const exit = await stop(h, sig);
  const h2 = await start({
    dir: h.dir,
    writes: h.writes,
    extraEnv: h.extraEnv,
  });
  return { exit, h2 };
}

export async function rpc(
  h,
  method,
  params = {},
  { bearer, path = '/mcp', headers = {} } = {}
) {
  const res = await fetch(`http://127.0.0.1:${h.port}${path}`, {
    method: 'POST',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      ...headers,
    },
  });
  const text = await res.text();
  const type = res.headers.get('content-type') || '';
  let body = null;
  if (text.length > 0) {
    if (type.includes('event-stream')) {
      const frame = text
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .pop();
      body =
        frame === undefined
          ? null
          : JSON.parse(frame.slice('data:'.length).replace(/^ /, ''));
    } else {
      body = JSON.parse(text);
    }
  }
  return { status: res.status, body, result: body?.result, error: body?.error };
}

export const tool = (h, name, args = {}, opts) =>
  rpc(h, 'tools/call', { name, arguments: args }, opts);

export const health = async (h, deep = false) =>
  (
    await fetch(
      `http://127.0.0.1:${h.port}/health${deep ? '?deep=1' : ''}`
    )
  ).json();

export const runScript = (h, script, args = []) => {
  const r = spawnSync(process.execPath, [script, ...args], {
    env: h.env,
    encoding: 'utf8',
    cwd: process.cwd(),
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};

export async function cleanup(h) {
  if (h.proc.exitCode === null && h.proc.signalCode === null) await stop(h);
  rmSync(h.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
