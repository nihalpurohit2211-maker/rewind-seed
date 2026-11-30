export const id = 7;
export const name = 'policies';

// Phase 4: the policies table. Policy documents are versioned by content hash
// (PRD SAF-04); changes are audited as control events; incidents pin the
// policy version they were evaluated against.

const POLICIES = `
CREATE TABLE IF NOT EXISTS policies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'plan_only',
  rubric TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);
`;

const POLICIES_UNIQUE_VERSION =
  "CREATE UNIQUE INDEX IF NOT EXISTS policies_version_unique ON policies (version)";

export function up(db) {
  db.exec(POLICIES);
  db.exec(POLICIES_UNIQUE_VERSION);
}

export default { up };
