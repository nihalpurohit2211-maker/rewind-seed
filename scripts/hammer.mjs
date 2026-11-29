#!/usr/bin/env node
// ---------------------------------------------------------------------------
// hammer — N writes on one DB handle from the host (P3.1)
//
// usage: node scripts/hammer.mjs <token> <count> <entity> <field>
//
// Writes String(1000+i) for i < count with tool `update_order`. Prints one JSON
// line: {"written":N,"errors":[...]}, and exits 0 only when errors is empty.
// The log sink is silenced so that line is the only stdout (D-036).
// ---------------------------------------------------------------------------

import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { write } from '../src/gateway.js';
import { setSink } from '../src/log.js';

const [token, countArg, entity, field] = process.argv.slice(2);
const count = Number(countArg);

if (
  !token ||
  !entity ||
  !field ||
  !Number.isInteger(count) ||
  count < 0
) {
  process.stderr.write(
    'hammer: usage: node scripts/hammer.mjs <token> <count> <entity> <field>\n'
  );
  process.exit(1);
}

setSink(() => {});

const config = loadConfig();
const db = open(config.dbPath, config);

let written = 0;
const errors = [];

try {
  for (let i = 0; i < count; i += 1) {
    try {
      write(db, {
        token,
        tool: 'update_order',
        entity,
        field,
        value: String(1000 + i),
      });
      written += 1;
    } catch (err) {
      errors.push({ i, reason: err.reason ?? err.message });
    }
  }
} finally {
  db.close();
}

process.stdout.write(`${JSON.stringify({ written, errors })}\n`);
process.exitCode = errors.length === 0 ? 0 : 1;
