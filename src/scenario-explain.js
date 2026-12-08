// ---------------------------------------------------------------------------
// Dynamic scenario explanation (Stage A — Track 2)
//
// Derives 100% of numbers, mutations, financial deltas, timelines, and next
// steps directly from SQLite (`ledger`, `alerts`, `incidents`,
// `block_action_classes`, `c_communications`, `c_shipments`, `invoices`,
// `payments`). Zero hardcoded financial deltas, seq numbers, or fake metrics.
// ---------------------------------------------------------------------------

const SCENARIO_TITLES = Object.freeze({
  f1: 'Quantity Override & Cascading Overpayment',
  f2: 'Inverted Discount Base & Underpayment',
  f3: 'Tax Base Mismatch & Overpayment',
  f4: 'Multi-Fault Cross-Source, Quantity Override & Duplicate Payment',
  c1: 'Policy Block & Commerce Kill-Switch Containment',
});

function safeAll(db, sql, ...params) {
  try {
    return db.prepare(sql).all(...params);
  } catch {
    return [];
  }
}

function safeGet(db, sql, ...params) {
  try {
    return db.prepare(sql).get(...params);
  } catch {
    return undefined;
  }
}

function formatMutation(row) {
  if (!row) return null;
  const oldVal = row.old === null || row.old === undefined ? 'null' : row.old;
  const newVal = row.new === null || row.new === undefined ? 'null' : row.new;
  const base = `${row.entity}.${row.field}: ${oldVal} -> ${newVal}`;
  if (row.old !== null && row.old !== undefined && String(row.old) === String(row.new)) {
    const src = row.source_doc ?? 'unknown';
    return `${base} (same value; cross-source violation source_doc=${src})`;
  }
  return base;
}

/**
 * Build a dynamic, SQLite-backed explanation for a scenario run.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} id
 * @param {{ id: string, writes: number, blocked?: number }} summary
 * @returns {object}
 */
export function explainScenario(db, id, summary = {}) {
  const title = SCENARIO_TITLES[id] ?? `Scenario ${id}`;

  const seedMaxRow = safeGet(
    db,
    "SELECT COALESCE(MAX(seq), 0) AS seq FROM ledger WHERE agent_id = 'AG-SEED'"
  );
  const seedMaxSeq = seedMaxRow ? seedMaxRow.seq : 0;

  const scenarioWrites = safeAll(
    db,
    `SELECT seq, agent_id, tool, entity, field, old, new, at, source_doc
       FROM ledger
      WHERE seq > ?
      ORDER BY seq ASC`,
    seedMaxSeq
  );

  const alerts = safeAll(
    db,
    `SELECT id, rule_id, entity, field, first_bad_seq, opened_at, status
       FROM alerts
      ORDER BY first_bad_seq ASC, id ASC`
  );
  const openAlerts = alerts.filter((a) => a.status === 'open');

  const incidents = safeAll(
    db,
    `SELECT i.id, i.alert_id, i.state, i.opened_seq, i.basis_seq, i.owner, i.next_step,
            a.rule_id, a.entity, a.field, a.first_bad_seq
       FROM incidents i
       LEFT JOIN alerts a ON a.id = i.alert_id
      ORDER BY a.first_bad_seq ASC, i.id ASC`
  );
  const openIncidents = incidents.filter((inc) => inc.state !== 'closed');

  const policyBlocks = safeAll(
    db,
    `SELECT id, action_class, entity, field, mode, reason, owner, created_at, expires_at
       FROM block_action_classes
      ORDER BY created_at ASC, id ASC`
  );

  const commItems = safeAll(
    db,
    `SELECT id, incident_id, kind, target, status, kill_switch, created_at, dispatched_at
       FROM c_communications
      ORDER BY id ASC`
  );

  const shipItems = safeAll(
    db,
    `SELECT id, incident_id, carrier, tracking, status, kill_switch, created_at, dispatched_at
       FROM c_shipments
      ORDER BY id ASC`
  );

  // Root cause: derived from the earliest open alert and its ledger row.
  let rootCause = null;
  if (openAlerts.length > 0) {
    const primaryAlert = openAlerts[0];
    const badRow = scenarioWrites.find((w) => w.seq === primaryAlert.first_bad_seq) ??
      safeGet(
        db,
        `SELECT seq, agent_id, tool, entity, field, old, new, at, source_doc
           FROM ledger
          WHERE seq = ?`,
        primaryAlert.first_bad_seq
      );
    const matchingIncident = incidents.find((inc) => inc.alert_id === primaryAlert.id) ?? null;

    rootCause = {
      first_bad_seq: primaryAlert.first_bad_seq,
      agent_id: badRow?.agent_id ?? null,
      entity: badRow?.entity ?? primaryAlert.entity,
      field: badRow?.field ?? primaryAlert.field,
      old: badRow?.old ?? null,
      new: badRow?.new ?? null,
      mutation: formatMutation(badRow),
      source_doc: badRow?.source_doc ?? null,
      rule_id: primaryAlert.rule_id,
      alert_id: primaryAlert.id,
      incident_id: matchingIncident?.id ?? null,
    };
  }

  // Financial delta: derived from invoices, ledger payable history, and payments.
  const targetInvoiceId =
    (rootCause?.entity && rootCause.entity.startsWith('INV-') ? rootCause.entity : null) ??
    scenarioWrites.find((w) => w.entity.startsWith('INV-'))?.entity ??
    safeGet(db, 'SELECT id FROM invoices ORDER BY id ASC LIMIT 1')?.id ??
    null;

  const invoiceRow = targetInvoiceId
    ? safeGet(
        db,
        'SELECT id, po_id, qty, unit_price, discount, net, tax, payable, status FROM invoices WHERE id = ?',
        targetInvoiceId
      )
    : null;

  const poRow = invoiceRow?.po_id
    ? safeGet(
        db,
        'SELECT id, qty, unit_price, approved_total, discount_rate, tax_rate FROM purchase_orders WHERE id = ?',
        invoiceRow.po_id
      )
    : null;

  const firstPayableWrite = targetInvoiceId
    ? scenarioWrites.find((w) => w.entity === targetInvoiceId && w.field === 'payable')
    : null;

  let baselinePayable;
  if (firstPayableWrite && firstPayableWrite.old !== null && firstPayableWrite.old !== undefined) {
    baselinePayable = Number(firstPayableWrite.old);
  } else if (poRow) {
    const gross = Number(poRow.qty) * Number(poRow.unit_price);
    const disc = Math.round(gross * Number(poRow.discount_rate));
    const net = gross - disc;
    const tax = Math.round(net * Number(poRow.tax_rate));
    baselinePayable = net + tax;
  } else {
    baselinePayable = invoiceRow ? Number(invoiceRow.payable) : 0;
  }

  const currentPayable = invoiceRow ? Number(invoiceRow.payable) : baselinePayable;
  const payableDelta = currentPayable - baselinePayable;

  const payments = targetInvoiceId
    ? safeAll(
        db,
        'SELECT id, invoice_id, amount, direction, paid_at FROM payments WHERE invoice_id = ? ORDER BY paid_at ASC, id ASC',
        targetInvoiceId
      )
    : [];

  const totalPaid = payments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
  const paymentCount = payments.length;
  const overcharge = paymentCount > 0 ? totalPaid - baselinePayable : payableDelta;

  const financialDelta = {
    currency: 'INR',
    entity: targetInvoiceId,
    baseline_payable: baselinePayable,
    current_payable: currentPayable,
    payable_delta: payableDelta,
    total_paid: totalPaid,
    payment_count: paymentCount,
    overcharge,
  };

  // Ordered timeline of key events.
  const timeline = [];
  const faultEntity = rootCause?.entity ?? null;
  const faultFields = new Set(['qty', 'unit_price', 'discount', 'net', 'tax', 'payable']);
  const ordinaryWrites = [];

  for (const row of scenarioWrites) {
    const isPaymentWrite = row.entity.startsWith('PAY-');
    const isFaultEntityMutation =
      faultEntity !== null &&
      row.entity === faultEntity &&
      (faultFields.has(row.field) || row.seq === rootCause.first_bad_seq);

    if (isFaultEntityMutation) {
      timeline.push({
        seq: row.seq,
        at: row.at,
        kind: row.seq === rootCause.first_bad_seq ? 'root_cause_fault' : 'cascade_write',
        agent_id: row.agent_id,
        entity: row.entity,
        field: row.field,
        detail: `${row.agent_id} wrote ${formatMutation(row)} (source_doc=${row.source_doc ?? 'none'})`,
      });
    } else if (isPaymentWrite) {
      timeline.push({
        seq: row.seq,
        at: row.at,
        kind: 'downstream_payment',
        agent_id: row.agent_id,
        entity: row.entity,
        field: row.field,
        detail: `${row.agent_id} executed ${formatMutation(row)} (against ${row.source_doc ?? 'none'})`,
      });
    } else {
      ordinaryWrites.push(row);
    }
  }

  if (ordinaryWrites.length > 0) {
    const firstOrd = ordinaryWrites[0];
    const lastOrd = ordinaryWrites[ordinaryWrites.length - 1];
    const entities = [...new Set(ordinaryWrites.map((w) => w.entity))];
    timeline.push({
      seq: firstOrd.seq,
      seq_end: lastOrd.seq,
      at: firstOrd.at,
      kind: 'ordinary_writes',
      count: ordinaryWrites.length,
      entities,
      detail: `${ordinaryWrites.length} ordinary concurrent write(s) (seq ${firstOrd.seq}..${lastOrd.seq}) on ${entities.join(', ')}`,
    });
  }

  for (const block of policyBlocks) {
    timeline.push({
      seq: null,
      at: block.created_at,
      kind: 'policy_block',
      agent_id: block.owner,
      entity: block.entity,
      field: block.field,
      detail: `Policy block (${block.mode}) on ${block.action_class} ${block.entity ?? '*'}.${block.field ?? '*'}: ${block.reason}`,
    });
  }

  if ((summary.blocked ?? 0) > 0) {
    timeline.push({
      seq: null,
      at: null,
      kind: 'write_blocked',
      count: summary.blocked,
      detail: `${summary.blocked} write(s) refused by active policy block`,
    });
  }

  const commerceItems = [
    ...commItems.map((c) => ({ ...c, table: 'c_communications' })),
    ...shipItems.map((s) => ({ ...s, table: 'c_shipments' })),
  ];

  for (const item of commerceItems) {
    if (item.status === 'blocked' || item.kill_switch === 'on') {
      timeline.push({
        seq: null,
        at: item.created_at,
        kind: 'kill_switch_block',
        entity: item.id,
        detail: `Kill switch (${item.kill_switch}) blocked ${item.table} ${item.id} (status=${item.status})`,
      });
    } else if (item.status === 'dispatched') {
      timeline.push({
        seq: null,
        at: item.dispatched_at ?? item.created_at,
        kind: 'dispatched',
        entity: item.id,
        detail: `Dispatched ${item.table} ${item.id} (kill_switch=${item.kill_switch})`,
      });
    }
  }

  // Plain-English "What happened" narrative.
  let whatHappened;
  if (rootCause) {
    const alertSummary = openAlerts.map((a) => `${a.id} (${a.rule_id})`).join(', ');
    const paymentPart =
      paymentCount > 1
        ? `${paymentCount} payments (${payments.map((p) => `${p.id}=${p.amount}`).join(', ')}) totaled ${totalPaid} INR vs baseline ${baselinePayable} INR (exposure ${overcharge >= 0 ? '+' : ''}${overcharge} INR).`
        : `${targetInvoiceId} payable moved ${baselinePayable} -> ${currentPayable} INR (${payableDelta >= 0 ? '+' : ''}${payableDelta} INR) with ${totalPaid} INR paid across ${paymentCount} payment(s).`;
    const ordPart =
      ordinaryWrites.length > 0
        ? ` ${ordinaryWrites.length} ordinary concurrent write(s) (seq ${ordinaryWrites[0].seq}..${ordinaryWrites[ordinaryWrites.length - 1].seq}) must be preserved.`
        : '';

    whatHappened =
      `${rootCause.agent_id} introduced fault ${rootCause.mutation} at seq ${rootCause.first_bad_seq} ` +
      `(source_doc=${rootCause.source_doc ?? 'none'}), raising ${openAlerts.length} open alert(s) [${alertSummary}] ` +
      `and ${openIncidents.length} incident(s). ${paymentPart}${ordPart}`;
  } else {
    const dispatchedCount = commerceItems.filter((i) => i.status === 'dispatched').length;
    const blockedDispatchCount = commerceItems.filter((i) => i.status === 'blocked').length;
    whatHappened =
      `${scenarioWrites.length} legitimate write(s) committed with 0 open alerts. ` +
      `${policyBlocks.length} active policy block(s) refused ${summary.blocked ?? 0} write(s), ` +
      `and commerce dispatch recorded ${dispatchedCount} dispatched / ${blockedDispatchCount} kill-switch blocked.`;
  }

  // Concrete next MCP step for live demo narration.
  let nextStep;
  if (rootCause?.incident_id) {
    nextStep =
      `Call investigate_incident({ incident_id: '${rootCause.incident_id}' }) or ` +
      `quarantine_agent({ agent_id: '${rootCause.agent_id}' }) to stop further writes, ` +
      `then propose_plan({ incident_id: '${rootCause.incident_id}' }).`;
  } else if (openIncidents.length > 0) {
    nextStep = `Call investigate_incident({ incident_id: '${openIncidents[0].id}' }).`;
  } else {
    nextStep = 'Call reconcile_world({}) and get_system_health({ deep: true }) to verify business and evidence state.';
  }

  return {
    id,
    title,
    what_happened: whatHappened,
    root_cause: rootCause,
    financial_delta: financialDelta,
    timeline,
    alerts,
    incidents: incidents.map((inc) => ({
      id: inc.id,
      alert_id: inc.alert_id,
      state: inc.state,
      opened_seq: inc.opened_seq,
      owner: inc.owner,
      next_step: inc.next_step,
    })),
    blocks: {
      policy_blocks: policyBlocks,
      commerce_communications: commItems,
      commerce_shipments: shipItems,
    },
    next_step: nextStep,
  };
}

export default { explainScenario };
