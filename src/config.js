import { dirname, join } from 'node:path';
export const DEV_SECRET = 'dev-only-token-secret-not-for-production-0000';

// DNS-rebinding protection: the only authorities this server answers for.
// Host and Origin share the list; the SDK compares hostnames (port-agnostic),
// and IPv6 entries keep their brackets.
//
// The defaults cover the Render deployment, legacy Fly host, and local development.
// A deployment on another host adds its public hostname either through
// ALLOWED_HOSTS / ALLOWED_ORIGINS (comma-separated) or, on Render, automatically
// through the RENDER_EXTERNAL_HOSTNAME variable Render injects at runtime.
const DEFAULT_ALLOWED = [
  'rewind-py50.onrender.com',
  'rewind-ledger.fly.dev',
  'localhost',
  '127.0.0.1',
  '[::1]',
];
const splitList = (value) => {
  if (!value) return null;
  const items = value.split(',').map((item) => item.trim()).filter(Boolean);
  return items.length > 0 ? items : null;
};
const platformHosts = [process.env.RENDER_EXTERNAL_HOSTNAME].filter(Boolean);
const allowedHosts = [
  ...new Set([...(splitList(process.env.ALLOWED_HOSTS) || DEFAULT_ALLOWED), ...platformHosts]),
];
const allowedOrigins = [
  ...new Set([
    ...(splitList(process.env.ALLOWED_ORIGINS) || splitList(process.env.ALLOWED_HOSTS) || DEFAULT_ALLOWED),
    ...platformHosts,
  ]),
];
export const ALLOWED_HOSTS = Object.freeze(allowedHosts);
export const ALLOWED_ORIGINS = Object.freeze(allowedOrigins);
const bool = (v, d) => (v === undefined || v === '' ? d : ['1', 'true', 'yes'].includes(String(v).toLowerCase()));
export function loadConfig(env = process.env) {
  const errors = [];
  const rewindEnv = env.REWIND_ENV || 'development';
  if (!['development', 'test', 'production'].includes(rewindEnv)) errors.push('REWIND_ENV must be development|test|production');
  const prod = rewindEnv === 'production';
  const port = Number(env.PORT || env.MCP_PORT || 8790);
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push('PORT must be an integer 1-65535');
  // MCP_AUTH_MODE replaces MCP_WRITES (deprecated). 'open' = zero auth on all tools (demo),
  // 'bearer' = full RBAC with 401/403 (prod/lab).
  const authMode = env.MCP_AUTH_MODE || env.MCP_WRITES || (prod ? 'bearer' : 'open');
  if (!['bearer', 'open'].includes(authMode)) errors.push('MCP_AUTH_MODE must be bearer|open');
  const tokenSecret = env.TOKEN_SECRET || (prod ? '' : DEV_SECRET);
  if (tokenSecret.length < 32) errors.push('TOKEN_SECRET must be at least 32 characters (required in production)');
  const adminToken = env.ADMIN_TOKEN || (prod ? '' : 'dev-admin-token-0000');
  if (authMode === 'bearer' && !/^[A-Za-z0-9_-]{16,}$/.test(adminToken)) errors.push('ADMIN_TOKEN must be 16+ chars of [A-Za-z0-9_-] when MCP_AUTH_MODE=bearer');
  const logLevel = env.LOG_LEVEL || 'info';
  if (!['debug', 'info', 'warn', 'error'].includes(logLevel)) errors.push('LOG_LEVEL must be debug|info|warn|error');
  const profile = env.REWIND_PROFILE || 'demo';
  if (!['demo', 'none'].includes(profile)) errors.push('REWIND_PROFILE must be demo|none');
  const allowReset = bool(env.ALLOW_RESET, !prod);
  const allowFaults = bool(env.ALLOW_FAULTS, !prod);
  if (errors.length) throw new Error('config: ' + errors.join('; '));
  const rawPublicUrl =
    env.PUBLIC_URL ||
    (env.RENDER_EXTERNAL_HOSTNAME
      ? `https://${env.RENDER_EXTERNAL_HOSTNAME}`
      : 'https://rewind-py50.onrender.com');
  const publicUrl = rawPublicUrl.replace(/\/+$/, '');
  const dbPath = env.DB_PATH || './data/world.db';
  return Object.freeze({ env: rewindEnv, host: env.HOST || '127.0.0.1', port, dbPath,
    archiveDir: env.ARCHIVE_DIR || join(dirname(dbPath), 'archive'), logLevel, tokenSecret, adminToken,
    authMode, writes: authMode, profile, allowReset, allowFaults, publicUrl,
    busyTimeoutMs: Number(env.BUSY_TIMEOUT_MS || 5000),
    shutdownGraceMs: Number(env.SHUTDOWN_GRACE_MS || 10000) });
}
