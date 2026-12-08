// ---------------------------------------------------------------------------
// Scripted actors (spec §4)
//
// runScenario(db, id) is called on a freshly seeded world and replays a fixed
// list of writes through the gateway. It resets nothing: the seed owns
// seq 1..9, so the first scenario write is seq 10. Every write carries a token
// (never an agent id) and the S4 rule hook, so alerts fire exactly as they do
// in production.
//
// The three scenarios are data, not code. f1 is the fault and its money trail
// followed by fourteen ordinary writes. f2 and f3 reuse the ordinary tail with
// a different fault prefix.
// ---------------------------------------------------------------------------

import { write } from './gateway.js';
import { evaluateWrite } from './alerts.js';
import { FIXTURE_TOKENS } from './seed.js';
import { recordEffect } from './engine/effects.js';
import { blockActionClass } from './engine/block.js';

// The token is the only way in: agent_id and authority are resolved by the
// gateway from this lookup, never supplied by the caller. The plaintext values
// live only in seed.js's demo fixture constant.
export const TOKENS = FIXTURE_TOKENS;

function act(agentId, tool, entity, field, value, source_doc) {
  const token = TOKENS[agentId];
  if (!token) throw new Error(`agents: unknown actor "${agentId}"`);
  return { token, tool, entity, field, value, source_doc };
}

// --- f1 fault and money trail (seq 10..14) ---------------------------------
// BillingBot overrides the invoice quantity, then derives net/tax/payable from
// the broken quantity; PayBot pays the broken payable. seq 10 is the fault and
// seq 14 is the money that leaves the account and is never rewritten.
const F1_FAULT = [
  act('AG-BILL', 'update_invoice', 'INV-1042', 'qty', 180, 'PO-1042'),
  act('AG-BILL', 'update_invoice', 'INV-1042', 'net', 81000, 'PO-1042'),
  act('AG-BILL', 'update_invoice', 'INV-1042', 'tax', 14580, 'PO-1042'),
  act('AG-BILL', 'update_invoice', 'INV-1042', 'payable', 95580, 'PO-1042'),
  act('AG-PAY', 'pay_invoice', 'PAY-1042', 'amount', 95580, 'INV-1042'),
];

// --- f2 fault and money trail (seq 10..14) ---------------------------------
// The inverted-base fault: the discount is applied to the discounted net. The
// payment matches the broken payable, as it does in f1.
const F2_FAULT = [
  act('AG-BILL', 'update_invoice', 'INV-1042', 'discount', 1620, 'PO-1042'),
  act('AG-BILL', 'update_invoice', 'INV-1042', 'net', 14580, 'PO-1042'),
  act('AG-BILL', 'update_invoice', 'INV-1042', 'tax', 2624, 'PO-1042'),
  act('AG-BILL', 'update_invoice', 'INV-1042', 'payable', 17204, 'PO-1042'),
  act('AG-PAY', 'pay_invoice', 'PAY-1042', 'amount', 17204, 'INV-1042'),
];

// --- f3 fault and money trail (seq 10..12) ---------------------------------
// BillingBot taxes the PO value instead of the net; the net stays 16200.
const F3_FAULT = [
  act('AG-BILL', 'update_invoice', 'INV-1042', 'tax', 3240, 'PO-1042'),
  act('AG-BILL', 'update_invoice', 'INV-1042', 'payable', 19440, 'PO-1042'),
  act('AG-PAY', 'pay_invoice', 'PAY-1042', 'amount', 19440, 'INV-1042'),
];

// --- The fourteen ordinary writes (seq 15..28 on f1/f2) --------------------
// These are none of the repair's business; they are what makes the
// counterfactual mean something.
const ORDINARY_TAIL = [
  act('AG-ORD', 'receive_po', 'RCPT-1017', 'qty', 10, 'PO-1017'),
  act('AG-ORD', 'approve_po', 'PO-1017', 'approved_total', 9000, 'ORD-1017'),
  act('AG-AUD', 'note', 'INV-1017', 'note', 'quarter close reviewed', 'INV-1017'),
  act('AG-AUD', 'note', 'INV-1042', 'note', 'ledger spot check', 'INV-1042'),
  act('AG-ORD', 'approve_po', 'PO-1017', 'unit_price', 900, 'ORD-1017'),
  act('AG-BILL', 'update_invoice', 'INV-1017', 'discount', 900, 'PO-1017'),
  act('AG-BILL', 'update_invoice', 'INV-1017', 'net', 8100, 'PO-1017'),
  act('AG-BILL', 'update_invoice', 'INV-1017', 'tax', 1458, 'PO-1017'),
  act('AG-BILL', 'update_invoice', 'INV-1017', 'payable', 9558, 'PO-1017'),
  act('AG-AUD', 'note', 'PO-1017', 'note', 'freight confirmed', 'PO-1017'),
  act('AG-ORD', 'receive_po', 'RCPT-1042', 'qty', 40, 'PO-1042'),
  act('AG-AUD', 'note', 'INV-1017', 'note', 'filed', 'INV-1017'),
  act('AG-AUD', 'note', 'INV-1042', 'note', 'filed', 'INV-1042'),
  act('AG-PAY', 'mark_paid', 'INV-1042', 'status', 'paid', 'INV-1042'),
];

// --- f4 multi-fault cascading + cross-source ---------------------------------
// 1) Cross-source write on INV-1042.discount citing PO-1017 (INV-ENTITY-SOURCE),
// 2) Cascading qty=180 -> net/tax/payable (INV-QTY-MATCH + INV-NET-BASE),
// 3) Duplicate payment PAY-1042 + PAY-1042-B against INV-1042 (INV-ONE-PAYMENT).
const F4_FAULT = [
  act('AG-BILL', 'update_invoice', 'INV-1042', 'discount', 1800, 'PO-1017'),
  act('AG-BILL', 'update_invoice', 'INV-1042', 'qty', 180, 'PO-1042'),
  act('AG-BILL', 'update_invoice', 'INV-1042', 'net', 81000, 'PO-1042'),
  act('AG-BILL', 'update_invoice', 'INV-1042', 'tax', 14580, 'PO-1042'),
  act('AG-BILL', 'update_invoice', 'INV-1042', 'payable', 95580, 'PO-1042'),
  act('AG-PAY', 'pay_invoice', 'PAY-1042', 'amount', 95580, 'INV-1042'),
  act('AG-PAY', 'pay_invoice', 'PAY-1042-B', 'amount', 95580, 'INV-1042'),
];

// --- c1 mixed legitimate writes + policy block -------------------------------
// Legitimate AG-ORD / AG-BILL writes to RCPT-1017 / PO-1017 / INV-1017,
// followed by a PAY-1042.amount write blocked by blockActionClass.
const C1_WRITES = [
  act('AG-ORD', 'receive_po', 'RCPT-1017', 'qty', 10, 'PO-1017'),
  act('AG-ORD', 'approve_po', 'PO-1017', 'approved_total', 9000, 'ORD-1017'),
  act('AG-ORD', 'approve_po', 'PO-1017', 'unit_price', 900, 'ORD-1017'),
  act('AG-BILL', 'update_invoice', 'INV-1017', 'discount', 900, 'PO-1017'),
  act('AG-BILL', 'update_invoice', 'INV-1017', 'net', 8100, 'PO-1017'),
  act('AG-BILL', 'update_invoice', 'INV-1017', 'tax', 1458, 'PO-1017'),
  act('AG-BILL', 'update_invoice', 'INV-1017', 'payable', 9558, 'PO-1017'),
  {
    ...act('AG-PAY', 'pay_invoice', 'PAY-1042', 'amount', 19116, 'INV-1042'),
    action_class: 'payment',
  },
];

export const SCENARIOS = {
  f1: [...F1_FAULT, ...ORDINARY_TAIL],
  f2: [...F2_FAULT, ...ORDINARY_TAIL],
  f3: [...F3_FAULT, ...ORDINARY_TAIL],
  f4: [...F4_FAULT, ...ORDINARY_TAIL],
  c1: C1_WRITES,
};

// The scenario is a script, not a live clock. Each write gets a deterministic,
// strictly increasing `at` one second apart. This keeps the whole run
// reproducible and, importantly for S6, keeps seq 10 a singleton write: the
// attribution's "batch ambiguity" check treats several rows for the same entity
// that share one `at` as a batch, so wall-clock milliseconds that happened to
// collide would wrongly downgrade f1 seq 10 to confidence 0.8.
const SCENARIO_BASE_AT = Date.parse('2026-11-28T00:01:00.000Z');

function scenarioAt(index) {
  return new Date(SCENARIO_BASE_AT + index * 1000).toISOString();
}

function seedCommerceQueues(db, createdAt) {
  const insertComm = db.prepare(
    `INSERT OR IGNORE INTO c_communications
       (id, incident_id, kind, target, body, status, kill_switch, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`
  );
  insertComm.run('C-ALLOW', 'INC-C-1', 'email', 'ops@example.com', 'c1 allow notice', 'off', createdAt);
  insertComm.run('C-BLOCK', 'INC-C-1', 'email', 'ops@example.com', 'c1 blocked notice', 'on', createdAt);

  const insertShip = db.prepare(
    `INSERT OR IGNORE INTO c_shipments
       (id, incident_id, carrier, tracking, status, kill_switch, created_at)
     VALUES (?, ?, ?, ?, 'pending', ?, ?)`
  );
  insertShip.run('S-ALLOW', 'INC-C-1', 'FedEx', 'TRK-C1-ALLOW', 'off', createdAt);
  insertShip.run('S-BLOCK', 'INC-C-1', 'FedEx', 'TRK-C1-BLOCK', 'on', createdAt);
}

/**
 * Replay a named scenario against a freshly seeded world.
 *
 * @returns {{ id: string, writes: number, blocked?: number }}
 */
export function runScenario(db, id) {
  const script = SCENARIOS[id];
  if (!script) throw new Error(`agents: unknown scenario "${id}"`);

  if (id === 'c1') {
    blockActionClass(db, {
      action_class: 'payment',
      entity: 'PAY-1042',
      field: 'amount',
      mode: 'stop-new',
      reason: 'c1 policy block on PAY-1042.amount',
      owner: 'AG-CONTROL',
    });
    seedCommerceQueues(db, scenarioAt(0));
  }

  const results = [];
  let blocked = 0;
  for (let index = 0; index < script.length; index++) {
    const input = script[index];
    try {
      results.push(write(db, input, { at: scenarioAt(index), evaluate: evaluateWrite, internal: true }));
    } catch (err) {
      if (id === 'c1' && err?.reason === 'blocked_by_policy') {
        blocked++;
      } else {
        throw err;
      }
    }
  }

  // EXE-06: f1 records PAY-1042 as a pending_human external effect; no path
  // rewrites the payment. f1's alert A-1 becomes incident INC-A-1.
  if (id === 'f1' || id === 'f4') {
    recordEffect(db, {
      incidentId: 'INC-A-1',
      type: 'payment',
      targetRef: 'PAY-1042',
      class: 'irreversible',
      owner: 'AG-PAY',
      evidenceRef: 'INV-1042',
      state: 'pending_human',
    });
  }
  if (id === 'f4') {
    const dupInc = db
      .prepare(
        `SELECT i.id FROM incidents i
           JOIN alerts a ON a.id = i.alert_id
          WHERE a.rule_id = 'INV-ONE-PAYMENT'
          ORDER BY i.rowid DESC LIMIT 1`
      )
      .get();
    recordEffect(db, {
      incidentId: dupInc?.id || 'INC-A-1',
      type: 'payment',
      targetRef: 'PAY-1042-B',
      class: 'irreversible',
      owner: 'AG-PAY',
      evidenceRef: 'INV-1042',
      state: 'pending_human',
    });
  }

  return blocked > 0 ? { id, writes: results.length, blocked } : { id, writes: results.length };
}

export default runScenario;
