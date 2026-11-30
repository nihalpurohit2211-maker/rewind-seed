// ---------------------------------------------------------------------------
// Process entrypoint (R3, R4)
//
// loadConfig() -> open(config.dbPath, config) -> createApp -> listen. The same
// `start()` is exported for tests; `run()` adds the SIGTERM/SIGINT shutdown.
// `REWIND_DB` is honoured as a `DB_PATH` fallback so the frozen s11 test (which
// spawns src/mcp.js with REWIND_DB) and the demo both point at their own world.
// ---------------------------------------------------------------------------

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { open } from './db.js';
import { seed, FIXTURE_TOKENS } from './seed.js';
import { hashToken } from './tokens.js';
import { createApp } from './mcp.js';
import { log } from './log.js';

function warnFixtureTokens(db, config) {
  const fixtureHashes = new Set(
    Object.values(FIXTURE_TOKENS).map((token) =>
      hashToken(token, config.tokenSecret)
    )
  );
  const agents = db
    .prepare('SELECT id, token FROM agents')
    .all()
    .filter((row) => fixtureHashes.has(row.token))
    .map((row) => row.id);

  if (agents.length > 0) {
    log('warn', 'demo_fixture_tokens', { agents });
  }
}

export async function start(env = process.env, options = {}) {
  const merged = { ...env };
  if (merged.REWIND_DB) merged.DB_PATH = merged.REWIND_DB;

  const config = loadConfig(merged);

  // Production refuses to start with reset or fault injection enabled, so a
  // production operator can never accidentally run a resettable or faultable
  // instance (SEC-02, P2-10).
  if (config.env === 'production' && (config.allowReset || config.allowFaults)) {
    throw new Error(
      'server: production refuses to start with ALLOW_RESET or ALLOW_FAULTS enabled'
    );
  }

  if (config.dbPath !== ':memory:') {
    mkdirSync(dirname(config.dbPath), { recursive: true });
  }

  const db = open(config.dbPath, config);
  await seed(db, {
    profile: config.profile,
    tokenSecret: config.tokenSecret,
    adminToken: config.adminToken,
  });

  const app = createApp({ db, config, onShutdown: options.onShutdown });

  await new Promise((resolve, reject) => {
    const onError = (err) => {
      app.server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      app.server.removeListener('error', onError);
      resolve();
    };
    app.server.once('error', onError);
    app.server.once('listening', onListening);
    app.server.listen(config.port, config.host);
  });

  log('info', 'server.listen', {
    host: config.host,
    port: config.port,
    env: config.env,
    schema_version: db.pragma('user_version', { simple: true }),
  });
  warnFixtureTokens(db, config);

  return { ...app, db, config };
}

// Close the HTTP server and wait for its existing connections to finish.
// Idle keep-alive sockets are dropped immediately so shutdown is not held
// open by a connection that will never send another request.
function waitForClose(server) {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
  });
}

// stdout is a pipe in the spawned tests, where process.exit() can truncate a
// pending write. Queue an empty write after the log line and exit from its
// callback; the timer is a last-resort bound, not the normal path.
function exitAfterFlush(code) {
  process.exitCode = code;
  const fallback = setTimeout(() => process.exit(code), 1000);
  fallback.unref();
  process.stdout.write('', () => {
    clearTimeout(fallback);
    process.exit(code);
  });
}

export function installShutdown(app) {
  let closing = false;
  let finished = false;

  const finish = (code) => {
    if (finished) return;
    finished = true;
    exitAfterFlush(code);
  };

  const shutdown = async () => {
    // Two signals, or a signal plus /__shutdown, must not double-close.
    if (closing) return;
    closing = true;

    log('info', 'server.shutdown.begin', {});

    const timeout = setTimeout(() => {
      log('error', 'server.shutdown.timeout', {
        grace_ms: app.config.shutdownGraceMs,
      });
      finish(1);
    }, app.config.shutdownGraceMs);
    timeout.unref();

    try {
      await waitForClose(app.server);
      await app.close();

      try {
        app.db.pragma('wal_checkpoint(TRUNCATE)');
      } catch (err) {
        log('warn', 'server.shutdown.checkpoint_failed', {
          message: err.message,
        });
      }

      try {
        app.db.close();
      } catch (err) {
        log('warn', 'server.shutdown.close_failed', { message: err.message });
      }

      clearTimeout(timeout);
      log('info', 'server.shutdown.complete', {});
      finish(0);
    } catch (err) {
      clearTimeout(timeout);
      log('error', 'server.shutdown.error', { message: err.message });
      finish(1);
    }
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  return shutdown;
}

export async function run(env = process.env) {
  // The HTTP route needs a shutdown handle that does not exist until start()
  // returns, so hand createApp a closure over a mutable reference.
  let shutdown = null;
  const trigger = () => {
    if (shutdown) shutdown();
  };

  const app = await start(env, { onShutdown: trigger });
  shutdown = installShutdown(app);
  return app;
}

const isMain =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  await run();
}
