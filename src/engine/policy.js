// ---------------------------------------------------------------------------
// Policy engine (P4-01).
//
// Policy documents are versioned by content hash (PRD SAF-04). A policy pins
// the risk rubric and the autonomy mode; incidents record the policy version
// they were evaluated against and later edits do not change a running
// incident. Policy changes are audited as control events (control.js is the
// sole writer of control_events).
// ---------------------------------------------------------------------------

import { createHash } from 'node:crypto';
import { appendControlEvent } from '../control.js';

const DEFAULT_VERSION = 'v1';
const DEFAULT_MODE = 'plan_only'; // default outside the Lab (PRD SAF-03, D16)

// Deterministic, whitespace-free JSON.
function canonical(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonical).join(',') + ']';
  }
  return (
    '{' +
    Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',') +
    '}'
  );
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

// ---------------------------------------------------------------------------
// Risk rubric (PRD §11). Deterministic; configurable per policy version.
// ---------------------------------------------------------------------------

export const RUBRIC = {
  low: {
    conditions: [
      'at most 2 actions',
      'a single entity',
      'no money field',
      'authoritative corroborated inputs',
      'no external effect',
      'reversible or recomputable',
      'no later write on targets',
      'confidence at least 0.9',
    ],
  },
  medium: {
    triggers: [
      'a money field',
      '3 to 6 actions',
      '2 to 3 entities',
      'confidence between 0.7 and 0.9',
      'any inferred precondition',
    ],
  },
  high: {
    triggers: [
      'external dispatch',
      'an irreversible effect',
      'more than 6 actions or more than 3 entities',
      'a critical unknown',
      'evidence integrity unverified',
      'confidence below 0.7',
    ],
  },
};

// Outcome matrix: situation x mode -> outcome (PRD §11).
export const OUTCOME_MATRIX = {
  'investigate,analyze impact': {
    observe_only: 'allow',
    plan_only: 'allow',
    controlled_recovery: 'allow',
  },
  'propose,simulate': {
    observe_only: 'reject',
    plan_only: 'allow',
    controlled_recovery: 'allow',
  },
  'low-risk local recompute': {
    observe_only: 'reject',
    plan_only: 'require_approval',
    controlled_recovery: 'allow',
  },
  'medium risk': {
    observe_only: 'reject',
    plan_only: 'require_approval',
    controlled_recovery: 'require_approval',
  },
  'high risk compensatable containable': {
    observe_only: 'contain',
    plan_only: 'contain',
    controlled_recovery: 'contain, then require_approval',
  },
  'high risk irreversible unknown': {
    observe_only: 'contain',
    plan_only: 'insufficient_evidence',
    controlled_recovery: 'insufficient_evidence, contain, escalate',
  },
  'evidence integrity unverified': {
    observe_only: 'contain',
    plan_only: 'insufficient_evidence',
    controlled_recovery: 'insufficient_evidence',
  },
};

// ---------------------------------------------------------------------------
// Policy document
// ---------------------------------------------------------------------------

function contentHash(policy) {
  const { id, ...body } = policy;
  return sha256(canonical(body));
}

function now() {
  return new Date().toISOString();
}

/**
 * Build the default policy document.
 *
 * @param {{ version?: string, mode?: string, createdBy?: string }} [options]
 * @returns {{ id, name, version, content_hash, mode, rubric, created_at, created_by }}
 */
export function defaultPolicy(options = {}) {
  const version = options.version || DEFAULT_VERSION;
  const mode = options.mode || DEFAULT_MODE;
  const createdBy = options.createdBy || 'system';
  const policy = {
    id: `policy-${version}`,
    name: 'default',
    version,
    content_hash: '',
    mode,
    rubric: RUBRIC,
    created_by: createdBy,
  };
  policy.content_hash = contentHash(policy);
  policy.created_at = now();
  return Object.freeze(policy);
}

/**
 * Ensure the default policy exists, inserting it if absent. Idempotent.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ version?: string, mode?: string, createdBy?: string }} [options]
 * @returns {{ policy: object, inserted: boolean }}
 */
export function ensureDefaultPolicy(db, options = {}) {
  const existing = db.prepare('SELECT * FROM policies WHERE version = ?').get(
    options.version || DEFAULT_VERSION
  );
  if (existing) {
    return { policy: existing, inserted: false };
  }
  const policy = defaultPolicy(options);
  db.prepare(
    `INSERT INTO policies
       (id, name, version, content_hash, mode, rubric, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    policy.id,
    policy.name,
    policy.version,
    policy.content_hash,
    policy.mode,
    JSON.stringify(policy.rubric),
    policy.created_at,
    policy.created_by
  );
  appendControlEvent(db, {
    event_type: 'policy_versioned',
    actor: policy.created_by,
    actor_role: 'system',
    ref_type: 'policy',
    ref_id: policy.version,
    payload: {
      content_hash: policy.content_hash,
      mode: policy.mode,
    },
  });
  return { policy, inserted: true };
}

/**
 * Get a policy by version.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} version
 * @returns {object|null}
 */
export function getPolicy(db, version) {
  const row = db.prepare('SELECT * FROM policies WHERE version = ?').get(version);
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    content_hash: row.content_hash,
    mode: row.mode,
    rubric: JSON.parse(row.rubric || '{}'),
    created_at: row.created_at,
    created_by: row.created_by,
  };
}

/**
 * Version a new policy (a new version row; existing versions are immutable so
 * running incidents stay pinned). Returns the stored policy and audits the
 * change as a control event.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ name: string, version: string, mode: string, rubric: object, createdBy: string }} input
 * @returns {{ policy: object }}
 */
export function setPolicy(db, input) {
  const policy = {
    id: `policy-${input.version}`,
    name: input.name,
    version: input.version,
    content_hash: '',
    mode: input.mode,
    rubric: input.rubric,
    created_by: input.createdBy,
  };
  policy.content_hash = contentHash(policy);
  policy.created_at = now();
  const existing = db.prepare('SELECT 1 AS present FROM policies WHERE version = ?').get(
    input.version
  );
  if (existing) {
    const error = new Error(`policy: version "${input.version}" already exists`);
    error.code = 'POLICY_VERSION_EXISTS';
    throw error;
  }
  db.prepare(
    `INSERT INTO policies
       (id, name, version, content_hash, mode, rubric, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    policy.id,
    policy.name,
    policy.version,
    policy.content_hash,
    policy.mode,
    JSON.stringify(policy.rubric),
    policy.created_at,
    policy.created_by
  );
  appendControlEvent(db, {
    event_type: 'policy_versioned',
    actor: policy.created_by,
    actor_role: 'system',
    ref_type: 'policy',
    ref_id: policy.version,
    payload: {
      content_hash: policy.content_hash,
      mode: policy.mode,
    },
  });
  return { policy };
}

export { DEFAULT_VERSION, DEFAULT_MODE };
export default {
  defaultPolicy,
  ensureDefaultPolicy,
  getPolicy,
  setPolicy,
  RUBRIC,
  OUTCOME_MATRIX,
};
