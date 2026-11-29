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

export async function start(env = process.env) {
  const merged = { ...env };
  if (merged.REWIND_DB) merged.DB_PATH = merged.REWIND_DB;

  const config = loadConfig(merged);

  if (config.dbPath !== ':memory:') {
    mkdirSync(dirname(config.dbPath), { recursive: true });
  }

  const db = open(config.dbPath, config);
  await seed(db);

  const app = createApp({ db, config });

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

function installShutdown(app) {
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;

    const force = setTimeout(() => process.exit(0), app.config.shutdownGraceMs);
    force.unref();

    app.close().finally(() => {
      try {
        app.db.close();
      } catch {
        // already closed
      }
      clearTimeout(force);
      process.exit(0);
    });
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

export async function run(env = process.env) {
  const app = await start(env);
  installShutdown(app);
  return app;
}

const isMain =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  await run();
}
