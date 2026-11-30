import { open } from '../src/db.js';
import { copyFileSync } from 'node:fs';
import { spawn } from 'node:child_process';

async function backup(dbPath, backupPath) {
  const db = open(dbPath, { readonly: true });
  try {
    const headSeq = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger').get().seq;
    const headHash = db.prepare('SELECT hash FROM ledger WHERE seq = ?').get(headSeq)?.hash;
    copyFileSync(dbPath, backupPath);
    return { ok: true, headSeq, headHash, path: backupPath };
  } finally {
    db.close();
  }
}

async function restore(backupPath, dbPath) {
  copyFileSync(backupPath, dbPath);
  const db = open(dbPath);
  try {
    const headSeq = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger').get().seq;
    const headHash = db.prepare('SELECT hash FROM ledger WHERE seq = ?').get(headSeq)?.hash;
    return { ok: true, headSeq, headHash, path: dbPath };
  } finally {
    db.close();
  }
}

async function verify(dbPath) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.argv[0], ['scripts/verify-control-chain.mjs', dbPath], {
      cwd: process.cwd(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ ok: true, out: out.trim() });
      } else {
        reject(new Error(`verify-control-chain failed: ${err || out}`));
      }
    });
  });
}

export { backup, restore, verify };

if (process.argv[1] === getFileUrl()) {
  const [cmd, src, dst] = process.argv.slice(2);
  switch (cmd) {
    case 'backup': {
      backup(src, dst).then((r) => {
        process.stdout.write(JSON.stringify({ ok: true, headSeq: r.headSeq, headHash: r.headHash, path: r.path }) + '\n');
      }).catch((e) => {
        process.stderr.write(e.message + '\n');
        process.exit(1);
      });
      break;
    }
    case 'restore': {
      restore(src, dst).then((r) => {
        process.stdout.write(JSON.stringify({ ok: true, headSeq: r.headSeq, headHash: r.headHash, path: r.path }) + '\n');
      }).catch((e) => {
        process.stderr.write(e.message + '\n');
        process.exit(1);
      });
      break;
    }
    case 'verify': {
      verify(src).then((r) => {
        process.stdout.write(JSON.stringify({ ok: true, headSeq: r.headSeq, headHash: r.headHash }) + '\n');
      }).catch((e) => {
        process.stderr.write(e.message + '\n');
        process.exit(1);
      });
      break;
    }
    default:
      process.stderr.write('Usage: scripts/backup.mjs <backup|restore|verify> <src> <dst>\n');
      process.exit(1);
  }
}

function getFileUrl() {
  return process.argv[1];
}
