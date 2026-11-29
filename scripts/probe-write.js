#!/usr/bin/env node
// ---------------------------------------------------------------------------
// probe-write — one gateway write from the host (P3.1)
//
// usage: node scripts/probe-write.js <token> <tool> <entity> <field> <value> [source_doc]
//
// Opens the DB named by DB_PATH and calls gateway.write exactly as
// src/agents.js does (token in, agent_id/authority resolved by the gateway).
// Prints exactly one JSON line: {"ok":true,"seq":N} or
// {"ok":false,"reason":"<reason>"}. The log sink is silenced so that line is
// the only stdout (D-036).
// ---------------------------------------------------------------------------

import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { write } from '../src/gateway.js';
import { evaluateWrite } from '../src/alerts.js';
import { setSink } from '../src/log.js';

const [token, tool, entity, field, value, source_doc] = process.argv.slice(2);

if (!token || !tool || !entity || !field || value === undefined) {
  process.stderr.write(
    'probe-write: usage: node scripts/probe-write.js <token> <tool> <entity> <field> <value> [source_doc]\n'
  );
  process.exit(1);
}

setSink(() => {});

const config = loadConfig();
const db = open(config.dbPath, config);

try {
  const result = write(
    db,
    { token, tool, entity, field, value, source_doc },
    { evaluate: evaluateWrite }
  );
  process.stdout.write(`${JSON.stringify({ ok: true, seq: result.seq })}\n`);
  process.exitCode = 0;
} catch (err) {
  const reason = err.reason ?? err.message;
  process.stdout.write(`${JSON.stringify({ ok: false, reason })}\n`);
  process.exitCode = 1;
} finally {
  db.close();
}
