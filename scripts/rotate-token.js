#!/usr/bin/env node
// Rotate one agent's token: mint a new plaintext token, store only its keyed
// hash, and print the plaintext exactly once so an operator can hand it over.
// The database path and secret come from the same config the server uses.

import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { hashToken, newToken } from '../src/tokens.js';
import { log } from '../src/log.js';

const agentId = process.argv[2];
if (!agentId) {
  console.error('rotate-token: usage: node scripts/rotate-token.js <AGENT_ID>');
  process.exit(1);
}

const config = loadConfig();
const db = open(config.dbPath, config);

try {
  const agent = db.prepare('SELECT id FROM agents WHERE id = ?').get(agentId);
  if (!agent) {
    console.error(`rotate-token: unknown agent "${agentId}"`);
    process.exitCode = 1;
  } else {
    const token = newToken(agentId);
    db.prepare('UPDATE agents SET token = ? WHERE id = ?').run(
      hashToken(token, config.tokenSecret),
      agentId
    );
    console.log(`${agentId} new token: ${token}`);
    log('info', 'token.rotated', { agent_id: agentId });
  }
} finally {
  db.close();
}
