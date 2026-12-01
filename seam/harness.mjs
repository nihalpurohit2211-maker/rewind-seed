// ---------------------------------------------------------------------------
// Seam harness (P3.1, container mode P4.2)
//
// Start the real server as a child process on a fresh temp database, talk to it
// over HTTP, and tear it down cleanly. With `REWIND_MODE=container` the same
// helpers drive the built image (`rewind:local`) with a named volume, so the
// seam tests run against the deployed shape: production env, non-root, /data.
//
// Windows adaptation (D-034/D-035): a console process cannot receive a
// catchable SIGTERM, so `stop(h, 'SIGTERM')` POSTs the dev-only `/__shutdown`
// route (D-031) with the admin bearer and awaits the exit. SIGKILL force-kills
// on both platforms. Container mode is platform-agnostic: `docker stop -t 15`
// is the graceful signal and `docker kill` is the hard one.
// ---------------------------------------------------------------------------

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import net from 'node:net';

export const MODE = process.env.REWIND_MODE ?? 'process'; // 'process' | 'container'
export const ADMIN = 'seam-admin-token-0123456789';
export const SECRET = 'seam-secret-seam-secret-seam-secret-00';

const DOCKER_IMAGE = 'rewind:local';

// Every docker call is synchronous and its `status` is checked by the caller.
const docker = (args) => spawnSync('docker', args, { encoding: 'utf8' });

// A script argument that names an existing host file (e.g. S2.2's exported
// rows.json) must cross into the container; every other argument is a literal.
const isHostFile = (value) => {
  if (typeof value !== 'string') return false;
  try {
    return statSync(value).isFile();
  } catch {
    return false;
  }
};

const inspectExit = (name) => {
  const r = docker(['inspect', '-f', '{{.State.ExitCode}}', name]);
  if (r.status !== 0) {
    throw new Error(`seam: docker inspect ${name} failed: ${r.stderr.trim()}`);
  }
  return Number(r.stdout.trim());
};

// true / false when the container exists, null when it does not.
const inspectRunning = (name) => {
  const r = docker(['inspect', '-f', '{{.State.Running}}', name]);
  if (r.status !== 0) return null;
  return r.stdout.trim() === 'true';
};

// Server output is `docker logs`; follow it into h.out so a failed start can
// report why and S4 can assert the output leaked no secret.
const followLogs = (h) => {
  if (h.logProc) h.logProc.kill();
  h.logProc = spawn('docker', ['logs', '-f', h.name], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const s of [h.logProc.stdout, h.logProc.stderr]) {
    s.on('data', (d) => h.out.push(String(d)));
  }
};

// A leak (a container or volume that will not go away) must be visible, not
// swallowed; a not-yet-created resource is the only benign non-zero.
const removeContainer = (h) => {
  if (h.logProc) h.logProc.kill();
  const rm = docker(['rm', '-f', h.name]);
  if (rm.status !== 0 && !/no such container/i.test(rm.stderr)) {
    h.out.push(`seam: docker rm -f ${h.name} failed: ${rm.stderr.trim()}\n`);
  }
  const vrm = docker(['volume', 'rm', '-f', h.vol]);
  if (vrm.status !== 0 && !/no such volume/i.test(vrm.stderr)) {
    h.out.push(
      `seam: docker volume rm -f ${h.vol} failed: ${vrm.stderr.trim()}\n`
    );
  }
};

const waitContainerHealthy = async (h) => {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (inspectRunning(h.name) === false) {
      throw new Error(
        `seam: container ${h.name} is not running\n` + h.out.join('')
      );
    }
    try {
      if ((await fetch(`http://127.0.0.1:${h.port}/health`)).ok) return;
    } catch {
      // Not listening yet.
    }
    await sleep(100);
  }
  throw new Error(
    `seam: container ${h.name} not healthy within 10s\n` + h.out.join('')
  );
};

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
  if (MODE === 'container') {
    const rand = randomBytes(4).toString('hex');
    const h = {
      dir: dir ?? mkdtempSync(join(tmpdir(), 'rewind-seam-')),
      port: await freePort(),
      out: [],
      writes,
      extraEnv,
      name: `rewind-seam-${rand}`,
      vol: `rewind-seam-${rand}`,
    };
    // Only used by host-spawned helpers; the server reads its env from docker.
    h.env = baseEnv(h, writes, extraEnv);

    const created = docker(['volume', 'create', h.vol]);
    if (created.status !== 0) {
      throw new Error(
        `seam: docker volume create ${h.vol} failed: ${created.stderr.trim()}`
      );
    }

    // Run in test mode so ALLOW_RESET and ALLOW_TAMPER_DEMO are permitted
    // (production refuses to start with them enabled). Do NOT pass --user
    // (the image runs as node; a fresh named volume inherits /data's
    // ownership, so the server can write).
    const ran = docker([
      'run',
      '-d',
      '--name',
      h.name,
      '-p',
      `${h.port}:8080`,
      '-v',
      `${h.vol}:/data`,
      '-e',
      `REWIND_ENV=test`,
      '-e',
      `TOKEN_SECRET=${SECRET}`,
      '-e',
      `ADMIN_TOKEN=${ADMIN}`,
      '-e',
      `MCP_WRITES=${writes}`,
      '-e',
      'ALLOW_RESET=true',
      '-e',
      'ALLOW_TAMPER_DEMO=true',
      ...Object.entries(extraEnv).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
      DOCKER_IMAGE,
    ]);
    if (ran.status !== 0) {
      removeContainer(h);
      rmSync(h.dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
      throw new Error(
        `seam: docker run ${h.name} failed: ${ran.stderr.trim()}`
      );
    }

    followLogs(h);
    try {
      await waitContainerHealthy(h);
    } catch (err) {
      removeContainer(h);
      rmSync(h.dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
      throw err;
    }
    return h;
  }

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
  if (MODE === 'container') {
    if (sig === 'SIGKILL') {
      const killed = docker(['kill', h.name]);
      if (killed.status !== 0) {
        throw new Error(
          `seam: docker kill ${h.name} failed: ${killed.stderr.trim()}`
        );
      }
      // `docker wait` blocks until the container stops and prints the real exit
      // code; reading State.ExitCode immediately after `kill` can race.
      const waited = docker(['wait', h.name]);
      if (waited.status !== 0) {
        throw new Error(
          `seam: docker wait ${h.name} failed: ${waited.stderr.trim()}`
        );
      }
      return { code: Number(waited.stdout.trim()), signal: 'SIGKILL' };
    }
    const r = docker(['stop', '-t', '15', h.name]);
    if (r.status !== 0) {
      throw new Error(
        `seam: docker stop ${h.name} failed: ${r.stderr.trim()}`
      );
    }
    return { code: inspectExit(h.name), signal: null };
  }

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
  if (MODE === 'container') {
    const exit = await stop(h, sig);
    const r = docker(['start', h.name]);
    if (r.status !== 0) {
      throw new Error(
        `seam: docker start ${h.name} failed: ${r.stderr.trim()}`
      );
    }
    followLogs(h);
    await waitContainerHealthy(h);
    return { exit, h2: h };
  }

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

// Map host file arguments to a path the container can read. Running: copy the
// file in with `docker cp`. Stopped (one-shot `docker run`): mount its
// directory read-only. Returns the rewritten args plus the mounts to apply.
const bridgeArgs = (h, args, running) => {
  const mounts = [];
  const mapped = args.map((value) => {
    if (!isHostFile(value)) return value;
    const base = basename(value);
    if (running) {
      const dest = `/tmp/${base}`;
      const cp = docker(['cp', value, `${h.name}:${dest}`]);
      if (cp.status !== 0) {
        throw new Error(
          `seam: docker cp ${value} -> ${h.name}:${dest} failed: ${cp.stderr.trim()}`
        );
      }
      return dest;
    }
    const dir = dirname(value);
    let slot = mounts.indexOf(dir);
    if (slot === -1) slot = mounts.push(dir) - 1;
    return `${slot === 0 ? '/tmp/host' : `/tmp/host${slot + 1}`}/${base}`;
  });
  return { mapped, mounts };
};

export const runScript = (h, script, args = []) => {
  if (MODE === 'container') {
    // Running: exec inside the live container. Stopped: a one-shot container
    // on the same named volume. Never touch the DB file from the host.
    const running = inspectRunning(h.name) === true;
    const { mapped, mounts } = bridgeArgs(h, args, running);
    const argv = running
      ? ['exec', h.name, 'node', script, ...mapped]
      : [
          'run',
          '--rm',
          '-v',
          `${h.vol}:/data`,
          ...mounts.flatMap((dir, i) => [
            '-v',
            `${dir}:${i === 0 ? '/tmp/host' : `/tmp/host${i + 1}`}:ro`,
          ]),
          '-e',
          'DB_PATH=/data/world.db',
          '-e',
          'REWIND_ENV=test',
          '-e',
          'ALLOW_TAMPER_DEMO=true',
          '-e',
          `TOKEN_SECRET=${SECRET}`,
          '-e',
          `ADMIN_TOKEN=${ADMIN}`,
          DOCKER_IMAGE,
          'node',
          script,
          ...mapped,
        ];
    const r = docker(argv);
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  }

  const r = spawnSync(process.execPath, [script, ...args], {
    env: h.env,
    encoding: 'utf8',
    cwd: process.cwd(),
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};

// A real child, not spawnSync: callers launch several at once. Process mode
// runs `node <script>` with h.env; container mode runs it inside the container
// via `docker exec` so the child sees the container's DB_PATH and tokens.
export const spawnScript = (h, script, args = []) => {
  const child =
    MODE === 'container'
      ? spawn('docker', ['exec', h.name, 'node', script, ...args], {
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : spawn(process.execPath, [script, ...args], {
          env: h.env,
          cwd: process.cwd(),
          stdio: ['ignore', 'pipe', 'pipe'],
        });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => {
    stdout += d;
  });
  child.stderr.on('data', (d) => {
    stderr += d;
  });
  const done = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
  return { child, done };
};

export async function cleanup(h) {
  if (MODE === 'container') {
    removeContainer(h);
    rmSync(h.dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
    return;
  }

  if (h.proc.exitCode === null && h.proc.signalCode === null) await stop(h);
  rmSync(h.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
