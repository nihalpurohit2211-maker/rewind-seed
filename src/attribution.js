// ---------------------------------------------------------------------------
// Attribution (spec §7)
//
// attribute(db, alertId) answers "who broke this, and how sure are we?".
//
//   1. Read the alert row -> rule_id, entity, first_bad_seq.
//   2. Read the ledger row at first_bad_seq -> agent_id, tool, field, old, new.
//   3. Confidence:
//        1.0  a prior write to the same entity exists before first_bad_seq and
//             this write stands alone (the normal case).
//        0.8  batch ambiguity: several fields of the entity were written at the
//             same instant. `ledger.seq` is a unique primary key, so a literal
//             same-seq batch cannot exist. We therefore treat "same batch" as
//             "same entity and same `at` timestamp": if the bad write shares its
//             `at` with another row for that entity, the row is right but the
//             field within the batch is not certain.
//        0.5  no baseline: no ledger row for the entity predates first_bad_seq
//             (the rule had never passed for this entity).
//
// The seq is always alerts.first_bad_seq. It is never MAX(seq) or the last
// writer, which is exactly the mistake a call-log system makes: on f1 the last
// write to INV-1042 is PayBot at seq 28, while the fault is BillingBot at 10.
// ---------------------------------------------------------------------------

export function attribute(db, alertId) {
  const alert = db.prepare('SELECT * FROM alerts WHERE id = ?').get(alertId);
  if (!alert) {
    throw new Error(`attribution: unknown alert "${alertId}"`);
  }

  const row = db
    .prepare('SELECT * FROM ledger WHERE seq = ?')
    .get(alert.first_bad_seq);
  if (!row) {
    throw new Error(
      `attribution: no ledger row at seq ${alert.first_bad_seq} for alert ${alertId}`
    );
  }

  const agent = db
    .prepare('SELECT name FROM agents WHERE id = ?')
    .get(row.agent_id);

  // A baseline exists iff this entity was written before first_bad_seq.
  const prior = db
    .prepare(
      'SELECT 1 AS present FROM ledger WHERE entity = ? AND seq < ? LIMIT 1'
    )
    .get(alert.entity, row.seq);

  let confidence;
  if (!prior) {
    // The rule had never passed for this entity: nothing to compare against.
    confidence = 0.5;
  } else {
    // Check request_log for a multi-write batch containing this seq first
    // (excluding scenario/reset runners which replay historical sequences).
    const reqBatch = db
      .prepare(
        "SELECT 1 AS present FROM request_log WHERE first_seq <= ? AND last_seq >= ? AND first_seq < last_seq AND tool NOT IN ('run_scenario', 'reset_demo_data') LIMIT 1"
      )
      .get(row.seq, row.seq);
    if (reqBatch) {
      confidence = 0.8;
    } else {
      // Same-`at` batch: more than one row for this entity at this instant.
      const batch = db
        .prepare(
          'SELECT COUNT(*) AS n FROM ledger WHERE entity = ? AND at = ?'
        )
        .get(alert.entity, row.at).n;
      confidence = batch > 1 ? 0.8 : 1.0;
    }
  }

  let upstreamCause;
  if (row.source_doc) {
    const up = db
      .prepare(
        'SELECT seq, agent_id, tool FROM ledger WHERE entity = ? AND seq < ? ORDER BY seq DESC LIMIT 1'
      )
      .get(row.source_doc, row.seq);
    if (up) {
      upstreamCause = {
        entity: row.source_doc,
        seq: up.seq,
        agent_id: up.agent_id,
        tool: up.tool,
      };
    }
  }

  // One sentence naming the value that flipped. `old` is NULL for a first write.
  const oldText = row.old ?? '(first write)';
  const why = `${alert.entity}.${row.field} ${oldText} → ${row.new} broke ${alert.rule_id}`;

  const result = {
    agent_id: row.agent_id,
    agent_name: agent ? agent.name : null,
    seq: row.seq,
    tool: row.tool,
    confidence,
    why,
  };
  if (upstreamCause) {
    result.upstream_cause = upstreamCause;
  }
  return result;
}

export default attribute;
