// ---------------------------------------------------------------------------
// S1 (P3.2) — the full repair cycle over HTTP
//
// One test against a real server process: f1 opens exactly two alerts, A-1 is
// attributed to BillingBot at seq 10, rollback_agent repairs it at field level,
// the counterfactual and receipt hold, the qty history shows the repair, all
// seven rules pass and the payment was never rewritten.
// ---------------------------------------------------------------------------

import test from 'node:test';
import assert from 'node:assert/strict';
import { start, tool, cleanup, ADMIN } from './harness.mjs';

test('S1: f1 repair cycle over HTTP', async () => {
  const h = await start({ writes: 'bearer' });
  try {
    const run = await tool(h, 'run_scenario', { id: 'f1' }, { bearer: ADMIN });
    assert.equal(run.result?.isError, false, run.result?.content?.[0]?.text);

    const alertsRes = await tool(h, 'get_alerts', {}, { bearer: ADMIN });
    const alerts = alertsRes.result.structuredContent.alerts;
    assert.equal(alerts.length, 2, 'f1 must open exactly two alerts');
    assert.deepEqual(
      alerts.map((a) => ({
        id: a.id,
        rule_id: a.rule_id,
        first_bad_seq: a.first_bad_seq,
      })),
      [
        { id: 'A-1', rule_id: 'INV-QTY-MATCH', first_bad_seq: 10 },
        { id: 'A-2', rule_id: 'INV-NET-BASE', first_bad_seq: 11 },
      ]
    );

    const repairRes = await tool(
      h,
      'rollback_agent',
      { alert_id: 'A-1' },
      { bearer: ADMIN }
    );
    assert.equal(
      repairRes.result?.isError,
      false,
      repairRes.result?.content?.[0]?.text
    );
    const repaired = repairRes.result.structuredContent;

    assert.equal(repaired.attribution.agent_name, 'BillingBot');
    assert.equal(repaired.attribution.seq, 10);
    assert.equal(repaired.attribution.confidence, 1.0);
    assert.match(repaired.attribution.why, /INV-1042\.qty/);

    assert.equal(
      repaired.counterfactual.summary,
      'preserved 15 / recomputed 3 / repaired 1 / lost 0'
    );
    assert.deepEqual(
      repaired.writes.map((w) => w.seq),
      [29, 30, 31, 32]
    );

    assert.equal(repaired.receipt.rows, 32);
    assert.equal(repaired.receipt.verified, true);

    const qtyRes = await tool(
      h,
      'get_action_log',
      { entity: 'INV-1042', field: 'qty' },
      { bearer: ADMIN }
    );
    const qty = qtyRes.result.structuredContent.entries;
    assert.deepEqual(
      qty.map((row) => row.seq),
      [6, 10, 29]
    );
    assert.deepEqual(
      qty.map((row) => row.agent_id),
      ['AG-SEED', 'AG-BILL', 'AG-REPAIR']
    );
    for (const row of qty) {
      assert.equal(typeof row.prev_hash, 'string');
      assert.equal(typeof row.hash, 'string');
    }

    const healthRes = await tool(h, 'get_system_health', {}, { bearer: ADMIN });
    const rules = healthRes.result.structuredContent.rules;
    assert.equal(rules.length, 7);
    assert.ok(
      rules.every((rule) => rule.pass === true),
      `failing rules: ${rules.filter((r) => !r.pass).map((r) => r.id).join(', ')}`
    );
    const healthText = healthRes.result.content[0].text;
    assert.match(healthText, /ledger: intact \(32 rows\)/);

    const payRes = await tool(
      h,
      'get_action_log',
      { entity: 'PAY-1042', field: 'amount' },
      { bearer: ADMIN }
    );
    const pay = payRes.result.structuredContent.entries;
    assert.ok(pay.length > 0, 'PAY-1042.amount has no ledger rows');
    assert.equal(String(pay[pay.length - 1].new), '95580');
    assert.equal(
      pay.filter((row) => row.agent_id === 'AG-REPAIR').length,
      0,
      'the payment must never be rewritten by repair'
    );
  } finally {
    await cleanup(h);
  }
});
