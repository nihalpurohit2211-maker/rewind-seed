// ---------------------------------------------------------------------------
// Investigation engine (P3-08).
//
// Investigates an incident: validates every fact carries evidence ids, builds
// a timeline, detects contradictions and gaps, and determines whether the
// incident state is trusted. Attribution v2 extends the legacy attribute()
// with causality, leaving the legacy function untouched.
// ---------------------------------------------------------------------------

import { attribute } from '../attribution.js';
import { appendControlEvent } from '../control.js';
import { verifyChain } from '../receipt.js';
import { transitionIncident } from './incidents.js';

// ---------------------------------------------------------------------------
// Investigation report schema and validator
// ---------------------------------------------------------------------------

export const INVESTIGATION_SCHEMA = {
  type: 'object',
  required: ['incident_id', 'state_trusted', 'timeline', 'contradictions', 'gaps', 'attribution', 'next_queries'],
  properties: {
    incident_id: { type: 'string' },
    state_trusted: { type: 'boolean' },
    timeline: { type: 'array', items: { type: 'object' } },
    contradictions: { type: 'array', items: { type: 'object' } },
    gaps: { type: 'array', items: { type: 'object' } },
    attribution: { type: 'object' },
    next_queries: { type: 'array', items: { type: 'string' } },
  },
  additionalProperties: false,
};

function validateReport(report) {
  const errors = [];
  if (!report.incident_id || typeof report.incident_id !== 'string') {
    errors.push('incident_id is required');
  }
  if (typeof report.state_trusted !== 'boolean') {
    errors.push('state_trusted is required');
  }
  if (!Array.isArray(report.timeline)) {
    errors.push('timeline is required');
  }
  if (!Array.isArray(report.contradictions)) {
    errors.push('contradictions is required');
  }
  if (!Array.isArray(report.gaps)) {
    errors.push('gaps is required');
  }
  if (!report.attribution || typeof report.attribution !== 'object') {
    errors.push('attribution is required');
  }
  if (!Array.isArray(report.next_queries)) {
    errors.push('next_queries is required');
  }
  return errors;
}

// ---------------------------------------------------------------------------
// Evidence-backed fact validation: no fact without evidence ids
// ---------------------------------------------------------------------------

function validateEvidenceBacked(facts) {
  const violations = [];
  for (const fact of facts) {
    if (!fact.evidence_ids || !Array.isArray(fact.evidence_ids) || fact.evidence_ids.length === 0) {
      violations.push(`fact "${fact.claim || fact.id}" has no evidence ids`);
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

function buildTimeline(db, entity) {
  const rows = db
    .prepare(
      'SELECT seq, agent_id, tool, field, old, new, at, source_doc FROM ledger WHERE entity = ? ORDER BY seq'
    )
    .all(entity);
  return rows.map((row) => ({
    seq: row.seq,
    actor: row.agent_id,
    tool: row.tool,
    field: row.field,
    old: row.old,
    new: row.new,
    at: row.at,
    source_doc: row.source_doc,
  }));
}

// ---------------------------------------------------------------------------
// Contradictions
// ---------------------------------------------------------------------------

function findContradictions(db, entity) {
  // A contradiction: two writes to the same entity+field with different values
  // at different seqs where neither supersedes the other through repair.
  const rows = db
    .prepare(
      "SELECT seq, agent_id, field, new, at FROM ledger WHERE entity = ? AND agent_id != 'AG-REPAIR' ORDER BY seq"
    )
    .all(entity);

  const contradictions = [];
  const byField = {};
  for (const row of rows) {
    if (!byField[row.field]) byField[row.field] = [];
    byField[row.field].push(row);
  }

  for (const [field, writes] of Object.entries(byField)) {
    for (let i = 0; i < writes.length; i++) {
      for (let j = i + 1; j < writes.length; j++) {
        const a = writes[i];
        const b = writes[j];
        if (a.new !== b.new && a.field === b.field) {
          contradictions.push({
            entity,
            field,
            earlier_seq: a.seq,
            later_seq: b.seq,
            earlier_value: a.new,
            later_value: b.new,
            earlier_actor: a.agent_id,
            later_actor: b.agent_id,
          });
        }
      }
    }
  }

  return contradictions;
}

// ---------------------------------------------------------------------------
// Gaps
// ---------------------------------------------------------------------------

function findGaps(db, entity) {
  // A gap: an entity involved in an incident that has no ledger evidence.
  const rows = db
    .prepare('SELECT COUNT(*) AS n FROM ledger WHERE entity = ?').get(entity);
  if (rows.n === 0) {
    return [{ entity, gap: 'no_ledger_evidence', detail: `no ledger writes for ${entity}` }];
  }
  return [];
}

// ---------------------------------------------------------------------------
// State trusted
// ---------------------------------------------------------------------------

function stateTrusted(db, incidentId) {
  const incident = db.prepare('SELECT * FROM incidents WHERE id = ?').get(incidentId);
  if (!incident) return false;
  const chain = verifyChain(db);
  if (chain.intact !== true) return false;
  // Trusted if the incident has been planned and reconciled (state >= planned)
  // and the ledger hash chain is verified intact.
  const trustedStates = ['planned', 'reconciling', 'resolved'];
  if (!trustedStates.includes(incident.state)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Next queries
// ---------------------------------------------------------------------------

function nextQueries(report) {
  const queries = [];
  if (!report.state_trusted) queries.push('verify_incident_state');
  if (report.contradictions.length > 0) queries.push('resolve_contradictions');
  if (report.gaps.length > 0) queries.push('collect_missing_evidence');
  if (report.timeline.length === 0) queries.push('establish_timeline');
  return queries;
}

// ---------------------------------------------------------------------------
// Attribution v2 with causality
// ---------------------------------------------------------------------------

/**
 * Attribution v2: extends the legacy attribute() with causality — the chain of
 * events that led to the fault, derived from the ledger timeline.
 *
 * Legacy attribute() is left untouched.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} incidentId
 * @returns {{ legacy: object, causality: object[], evidence_ids: string[] }}
 */
export function attributeV2(db, incidentId) {
  const incident = db.prepare('SELECT * FROM incidents WHERE id = ?').get(incidentId);
  if (!incident) {
    throw new Error(`investigate: unknown incident "${incidentId}"`);
  }
  const legacy = attribute(db, incident.alert_id);

  // Build causality chain: every ledger write to the incident's entity
  // leading up to and including the first bad seq.
  const alertRow = db.prepare('SELECT * FROM alerts WHERE id = ?').get(incident.alert_id);

  const causality = [];
  const evidenceIds = [];
  if (alertRow) {
    const writes = db
      .prepare(
        'SELECT seq, agent_id, tool, field, old, new, at FROM ledger WHERE entity = ? AND seq <= ? ORDER BY seq'
      )
      .all(alertRow.entity, alertRow.first_bad_seq);

    for (const w of writes) {
      causality.push({
        seq: w.seq,
        actor: w.agent_id,
        tool: w.tool,
        field: w.field,
        old: w.old,
        new: w.new,
        at: w.at,
        is_fault: w.seq === alertRow.first_bad_seq,
      });
      evidenceIds.push(`ledger:seq-${w.seq}`);
    }
  }

  return {
    legacy,
    causality,
    evidence_ids: evidenceIds,
  };
}

// ---------------------------------------------------------------------------
// Investigate: full investigation report
// ---------------------------------------------------------------------------

/**
 * Investigate an incident and produce a typed investigation report.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} incidentId
 * @returns {{ incident_id: string, state_trusted: boolean, timeline: object[],
 *   contradictions: object[], gaps: object[], attribution: object, next_queries: string[] }}
 */
export function investigateIncident(db, incidentId) {
  const incident = db.prepare('SELECT * FROM incidents WHERE id = ?').get(incidentId);
  if (!incident) {
    throw new Error(`investigate: unknown incident "${incidentId}"`);
  }

  const entity = alertEntity(db, incident);
  const timeline = entity ? buildTimeline(db, entity) : [];
  const contradictions = entity ? findContradictions(db, entity) : [];
  const gaps = entity ? findGaps(db, entity) : [];
  const trusted = stateTrusted(db, incidentId);
  const attribution = attributeV2(db, incidentId);

  const report = {
    incident_id: incidentId,
    state_trusted: trusted,
    timeline,
    contradictions,
    gaps,
    attribution,
    next_queries: nextQueries({ state_trusted: trusted, contradictions, gaps, timeline }),
  };

  const errors = validateReport(report);
  if (errors.length > 0) {
    throw new Error(`investigate: invalid report: ${errors.join(', ')}`);
  }

  if (incident.state === 'open') {
    transitionIncident(db, incidentId, 'investigate', {
      actor: 'system',
      actorRole: 'system',
    });
  }

  // Record the investigation as a control event.
  appendControlEvent(db, {
    event_type: 'investigate_incident',
    actor: 'system',
    actor_role: 'system',
    ref_type: 'incident',
    ref_id: incidentId,
    payload: {
      state_trusted: trusted,
      contradictions: contradictions.length,
      gaps: gaps.length,
    },
  });

  return report;
}

function alertEntity(db, incident) {
  const alertId = incident.alert_id || incident.id.replace(/^INC-/, 'A-');
  const alert = db.prepare('SELECT * FROM alerts WHERE id = ?').get(alertId);
  return alert ? alert.entity : null;
}

export default {
  INVESTIGATION_SCHEMA,
  validateReport,
  validateEvidenceBacked,
  buildTimeline,
  findContradictions,
  findGaps,
  stateTrusted,
  nextQueries,
  attributeV2,
  investigateIncident,
};

export {
  validateReport,
  validateEvidenceBacked,
  buildTimeline,
  findContradictions,
  findGaps,
  stateTrusted,
  nextQueries,
};
