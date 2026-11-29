import { dirname, join } from 'node:path';
export const DEV_SECRET = 'dev-only-token-secret-not-for-production-0000';

// DNS-rebinding protection: the only authorities this server answers for.
// Host and Origin share the list; the SDK compares hostnames (port-agnostic),
// and IPv6 entries keep their brackets.
export const ALLOWED_HOSTS = Object.freeze([
  'rewind-ledger.fly.dev',
  'localhost',
  '127.0.0.1',
  '[::1]',
]);
export const ALLOWED_ORIGINS = Object.freeze([
  'rewind-ledger.fly.dev',
  'localhost',
  '127.0.0.1',
  '[::1]',
]);
const bool = (v, d) => (v === undefined || v === '' ? d : ['1', 'true', 'yes'].includes(String(v).toLowerCase()));
export function loadConfig(env = process.env) {
  const errors = [];
  const rewindEnv = env.REWIND_ENV || 'development';
  if (!['development', 'test', 'production'].includes(rewindEnv)) errors.push('REWIND_ENV must be development|test|production');
  const prod = rewindEnv === 'production';
  const port = Number(env.PORT || env.MCP_PORT || 8790);
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push('PORT must be an integer 1-65535');
  const writes = env.MCP_WRITES || (prod ? 'bearer' : 'open');
  if (!['bearer', 'open'].includes(writes)) errors.push('MCP_WRITES must be bearer|open');
  const tokenSecret = env.TOKEN_SECRET || (prod ? '' : DEV_SECRET);
  if (tokenSecret.length < 32) errors.push('TOKEN_SECRET must be at least 32 characters (required in production)');
  const adminToken = env.ADMIN_TOKEN || (prod ? '' : 'dev-admin-token-0000');
  if (writes === 'bearer' && !/^[A-Za-z0-9_-]{16,}$/.test(adminToken)) errors.push('ADMIN_TOKEN must be 16+ chars of [A-Za-z0-9_-] when MCP_WRITES=bearer');
  const logLevel = env.LOG_LEVEL || 'info';
  if (!['debug', 'info', 'warn', 'error'].includes(logLevel)) errors.push('LOG_LEVEL must be debug|info|warn|error');
  if (errors.length) throw new Error('config: ' + errors.join('; '));
  const dbPath = env.DB_PATH || './data/world.db';
  return Object.freeze({ env: rewindEnv, host: env.HOST || '127.0.0.1', port, dbPath,
    archiveDir: env.ARCHIVE_DIR || join(dirname(dbPath), 'archive'), logLevel, tokenSecret, adminToken, writes,
    allowReset: bool(env.ALLOW_RESET, !prod), busyTimeoutMs: Number(env.BUSY_TIMEOUT_MS || 5000),
    shutdownGraceMs: Number(env.SHUTDOWN_GRACE_MS || 10000) });
}
