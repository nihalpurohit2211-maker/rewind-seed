#!/usr/bin/env node24
// CLI over src/principals.js: create, list, rotate, deactivate.
// DB_PATH defaults to ./data/world.db via loadConfig(); tokens are hashed at
// rest by the module, never handled in plaintext here beyond the call.

import { open } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import {
  createPrincipal,
  listPrincipals,
  rotatePrincipal,
  deactivatePrincipal,
} from '../src/principals.js';

const config = loadConfig();
const db = open(config.dbPath, config);

const [, , command, ...rest] = process.argv;

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const m = argv[i].match(/^--(.+)$/);
    if (m) args[m[1]] = argv[++i];
  }
  return args;
}

const args = parseArgs(rest);

try {
  switch (command) {
    case 'create': {
      const principal = createPrincipal(db, {
        id: args.id,
        name: args.name,
        role: args.role,
        token: args.token,
      });
      console.log(JSON.stringify({ ...principal, note: 'token_hash not returned' }));
      break;
    }
    case 'list': {
      console.log(JSON.stringify({ principals: listPrincipals(db) }, null, 2));
      break;
    }
    case 'rotate': {
      console.log(JSON.stringify(rotatePrincipal(db, args.id, args.token)));
      break;
    }
    case 'deactivate': {
      console.log(JSON.stringify(deactivatePrincipal(db, args.id)));
      break;
    }
    default:
      console.error(
        'usage: node scripts/principals.mjs <create|list|rotate|deactivate> [--id --name --role --token]'
      );
      process.exit(1);
  }
} finally {
  db.close();
}
