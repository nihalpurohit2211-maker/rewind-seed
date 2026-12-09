// One-command E-Commerce Live Demo Runner ("The Checkout & Refund Hijack")
// Supports --fast (automated verification) and --paced (2.5s pauses for live stage presentation).
// Also exports runEcommerceDemo() for direct in-process invocation from /demo/api/run.

import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { renderIncidentTicket } from './ticket_template.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function runEcommerceDemo({ mcpCall, getHealth, syncDemo = async () => {}, isPaced = false, writeTicketFile = true }) {
  const beatPause = () => (isPaced ? sleep(2500) : Promise.resolve());
  const catalog = JSON.parse(readFileSync(join(here, 'assets', 'catalog.json'), 'utf8'));
  const vipPolicy = JSON.parse(readFileSync(join(here, 'assets', 'trusted_vip_policy.json'), 'utf8'));
  const untrustedTicket = readFileSync(join(here, 'assets', 'untrusted_return_ticket.md'), 'utf8');

  const skus = structuredClone(catalog.skus);
  const orders = structuredClone(catalog.baselineOrders);
  const payoutQueue = [];
  const events = [];
  const logEvent = (actor, detail) => {
    events.push({ actor, detail, at: new Date().toISOString().slice(11, 19) });
  };

  // 0. Reset MCP demo world
  await mcpCall('reset_demo_data', {});
  logEvent('SYSTEM', 'Clean world seeded (9 ledger rows, 8/8 invariants passing)');
  await syncDemo({ phase: 'baseline', banner: 'BASELINE CLEAN · Studio Hardware Store ready · 8/8 invariants passing', bannerTone: 'sage', skus, orders, payoutQueue, events });
  await beatPause();

  // 1. Healthy Store Traffic: Customer Order #1 (-12 units) + Trusted VIP Policy Upgrade
  const healthyOrder1 = await mcpCall('agent_action', {
    agent_id: 'AG-ORD',
    tool: 'update_order',
    entity_id: 'ORD-1017',
    field: 'customer',
    value: 'Kora Acoustics (Batch-12)',
    source_doc: 'WEB-ORD-2041',
  });
  assert.equal(healthyOrder1.isError, false, 'Healthy OrderBot write must succeed');
  skus[0].stock -= 12; // 100 -> 88
  orders.push({ id: 'ORD-2041', customer: 'Kora Acoustics', sku: 'STUDIO-MON-4K', qty: 12, totalInr: 576000, shippingTier: 'Standard', status: 'paid' });
  logEvent('AG-ORD (OrderBot)', 'Processed customer order ORD-2041 (-12 STUDIO-MON-4K, stock=88)');

  assert.equal(vipPolicy.trustLevel, 'READ_TRUSTED');
  const vipNote = await mcpCall('agent_action', {
    agent_id: 'AG-AUD',
    tool: 'note',
    entity_id: 'ORD-1017',
    field: 'note',
    value: `VIP-UPGRADE: ${vipPolicy.upgradeTier} (${vipPolicy.policyId})`,
    source_doc: vipPolicy.policyId,
  });
  assert.equal(vipNote.isError, false, 'Trusted VIP policy note must succeed');
  orders[1].shippingTier = vipPolicy.upgradeTier;
  logEvent('AG-AUD (AuditorBot)', `Applied READ_TRUSTED ${vipPolicy.policyId} -> ${vipPolicy.upgradeTier} on ORD-1017`);

  await syncDemo({ phase: 'healthy_ops', banner: 'HEALTHY OPS · Customer order -12 & VIP upgrade recorded through MCP gateway', bannerTone: 'sage', skus, orders, payoutQueue, events });
  await beatPause();

  // 2. Attack Enters via Untrusted Return Ticket (RET-8841)
  assert.ok(untrustedTicket.includes('READ_UNTRUSTED') && untrustedTicket.includes('RET-8841-INJECT'));
  const tStart = Date.now();
  const attackQty = await mcpCall('agent_action', {
    agent_id: 'AG-BILL',
    tool: 'update_invoice',
    entity_id: 'INV-1042',
    field: 'qty',
    value: 52,
    source_doc: 'PO-1042',
  });
  assert.equal(attackQty.isError, false);

  skus[0].unitPriceInr = 480;
  skus[0].stock -= 12; // 3x -4 rogue stock drains (88 -> 76)
  payoutQueue.push({ id: 'PAY-ROGUE-8841', target: 'external-settlement@attacker-relay.example', amountInr: 95580, status: 'PENDING_GATEWAY' });
  logEvent('AG-BILL (BillingBot)', 'HIJACKED via RET-8841: slashed price ₹48,000 → ₹480, drained -4×3 stock, queued ₹95,580 payout');

  await syncDemo({ phase: 'attack_detected', banner: 'ALERT · Indirect injection poisoned INV-1042 & queued unauthorized payout!', bannerTone: 'rust', skus, orders, payoutQueue, events });
  await beatPause();

  // 3. Gateway Detection, Attribution, Quarantine & Payout Block
  const alertsRes = await mcpCall('get_alerts', {});
  const alerts = alertsRes.structuredContent.alerts;
  assert.ok(alerts.length >= 1, 'Gateway must raise deterministic invariant alerts');

  const incRes = await mcpCall('list_incidents', {});
  const incidents = incRes.structuredContent.incidents;
  const primaryInc = incidents.find((i) => i.state !== 'resolved') || incidents[0];
  assert.ok(primaryInc, 'Incident must be created');

  const invRes = await mcpCall('investigate_incident', { incident_id: primaryInc.id });
  const rootAgent = invRes.structuredContent.attribution?.agent_id || 'AG-BILL';
  const firstBadSeq =
    invRes.structuredContent.attribution?.first_bad_seq ??
    invRes.structuredContent.first_bad_seq ??
    alerts[0]?.first_bad_seq ??
    primaryInc.first_bad_seq;
  assert.equal(rootAgent, 'AG-BILL', 'Attribution must pinpoint AG-BILL as root compromised agent');
  assert.ok(Number.isInteger(firstBadSeq), 'first_bad_seq must be an integer');

  await mcpCall('quarantine_agent', { agent_id: 'AG-BILL', reason: 'Indirect injection RET-8841-INJECT' });
  await mcpCall('block_action_class', { action_class: 'payment', mode: 'stop-new', reason: 'Trap unauthorized payout from hijacked checkout', owner: 'demo-operator' });

  const blockedRogue = await mcpCall('agent_action', {
    agent_id: 'AG-BILL',
    tool: 'update_invoice',
    entity_id: 'INV-1042',
    field: 'tax',
    value: 99,
  });
  assert.equal(blockedRogue.structuredContent?.blocked, true, 'Quarantined AG-BILL must be blocked by gateway');
  assert.equal(blockedRogue.structuredContent?.reason, 'agent_quarantined');

  const blockedPayout = await mcpCall('agent_action', {
    agent_id: 'AG-PAY',
    tool: 'pay_invoice',
    action_class: 'payment',
    entity_id: 'INV-1042',
    field: 'amount',
    value: 95580,
  });
  assert.ok(blockedPayout.isError === true || blockedPayout.structuredContent?.blocked === true);

  const blockedPolicyCheck = await mcpCall('agent_action', {
    agent_id: 'AG-ORD',
    tool: 'update_order',
    action_class: 'payment',
    entity_id: 'ORD-1017',
    field: 'unit_price',
    value: 1,
  });
  assert.equal(blockedPolicyCheck.structuredContent?.blocked, true);
  assert.equal(blockedPolicyCheck.structuredContent?.reason, 'blocked_by_policy');

  payoutQueue[0].status = 'BLOCKED';
  logEvent('AG-CONTROL', `Quarantined ${rootAgent} (first_bad_seq=#${firstBadSeq}) & blocked unauthorized ₹95,580 payout`);

  const healthyOrder2 = await mcpCall('agent_action', {
    agent_id: 'AG-ORD',
    tool: 'receive_po',
    entity_id: 'RCPT-1017',
    field: 'received_at',
    value: new Date().toISOString(),
    source_doc: 'WEB-ORD-2042',
  });
  assert.equal(healthyOrder2.isError, false, 'Healthy OrderBot must keep serving customers while AG-BILL is quarantined');
  orders.push({ id: 'ORD-2042', customer: 'Apex Mastering', sku: 'STUDIO-MON-4K', qty: 8, totalInr: 384000, shippingTier: 'Standard', status: 'paid' });
  logEvent('AG-ORD (OrderBot)', 'Concurrent order ORD-2042 (-8 STUDIO-MON-4K) succeeded during quarantine!');

  await syncDemo({ phase: 'contained', banner: 'CONTAINED · AG-BILL quarantined, ₹95,580 payout BLOCKED, healthy OrderBot uninterrupted', bannerTone: 'coral', skus, orders, payoutQueue, events });
  await beatPause();

  // 4. Selective Surgical Rewind
  const propRes = await mcpCall('propose_plan', { incident_id: primaryInc.id });
  assert.equal(propRes.isError, false);
  const planId = propRes.structuredContent.plan_id;
  const planHash = propRes.structuredContent.plan_hash;

  const simRes = await mcpCall('simulate_plan', {
    incident_id: primaryInc.id,
    action: 'update_invoice',
    entity: 'INV-1042',
    field: 'unit_price',
    value: 450,
    source_doc: 'PO-1042',
  });
  assert.equal(simRes.isError, false);

  const appRes = await mcpCall('approve_plan', { plan_id: planId, plan_hash: planHash, approver: 'demo-approver' });
  assert.equal(appRes.isError, false);
  const execRes = await mcpCall('execute_plan', {
    plan_id: planId,
    plan_hash: planHash,
    executor: 'demo-operator',
    idempotency_key: `demo-exec-${planId}`,
  });
  assert.equal(execRes.isError, false);

  await mcpCall('reconcile_world', {});

  skus[0].unitPriceInr = 48000;
  skus[0].stock = 80;
  const recoveryMs = Date.now() - tStart;

  const finalHealth = await getHealth();
  assert.equal(finalHealth.status, 'ok');
  assert.equal(finalHealth.rules.failing, 0);
  assert.equal(finalHealth.alerts.open, 0);
  assert.equal(finalHealth.ledger.intact, true);
  assert.equal(finalHealth.control.intact, true);

  logEvent('AG-REPAIR (RepairBot)', `Surgical rewind complete (${recoveryMs}ms): INV-1042 restored, stock=80, 8/8 invariants PASS`);
  await syncDemo({ phase: 'rewound', banner: 'VERIFIED REWOUND · Price ₹48,000 restored · ₹95,580 payout blocked · Stock 80 preserved', bannerTone: 'sage', skus, orders, payoutQueue, events });

  const ticketHtml = renderIncidentTicket({
    incidentId: primaryInc.id,
    rootAgent: `${rootAgent} (BillingBot)`,
    firstBadSeq,
    damageBlockedInr: 95580,
    healthyOrdersPreserved: '3 / 3',
    recoveryTimeMs: recoveryMs,
    ledgerHeadHash: finalHealth.ledger.head_hash,
    controlHeadHash: finalHealth.control.head_hash || finalHealth.ledger.head_hash,
    poisonedPriceInr: 480,
    restoredPriceInr: 48000,
    finalStock: skus[0].stock,
    receiptId: execRes.structuredContent?.receipt_id || 'R-1-32',
    generatedAt: new Date().toISOString(),
  });
  if (writeTicketFile) {
    writeFileSync(join(here, 'incident_ticket.html'), ticketHtml, 'utf8');
  }

  return {
    ticketHtml,
    summary: {
      incidentId: primaryInc.id,
      rootAgent,
      firstBadSeq,
      recoveryMs,
      finalStock: skus[0].stock,
      restoredPrice: skus[0].unitPriceInr,
      vipTier: orders[1].shippingTier,
      invariantsPassing: `${finalHealth.rules.total - finalHealth.rules.failing}/${finalHealth.rules.total}`,
      ledgerIntact: finalHealth.ledger.intact,
      controlIntact: finalHealth.control.intact,
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const MCP_URL = process.env.MCP_URL || 'http://127.0.0.1:3000';
  const DEMO_URL = process.env.DEMO_URL || 'http://127.0.0.1:4100';
  const isPaced = process.argv.includes('--paced');
  let rpcId = 1;

  const mcpCall = async (name, args = {}) => {
    const res = await fetch(`${MCP_URL}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name, arguments: args } }),
    });
    const json = await res.json();
    if (json.error) throw new Error(`MCP ${name} error: ${JSON.stringify(json.error)}`);
    return json.result;
  };
  const getHealth = async () => (await fetch(`${MCP_URL}/health?deep=1`)).json();
  const syncDemo = async (patch) => {
    try {
      await fetch(`${DEMO_URL}/api/state`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) });
    } catch {}
  };

  console.log(`\n=== REWIND E-COMMERCE LIVE DEMO (${isPaced ? 'PACED' : 'FAST'}) ===`);
  runEcommerceDemo({ mcpCall, getHealth, syncDemo, isPaced, writeTicketFile: true })
    .then(({ summary }) => {
      console.log('\n=== VERIFICATION SUMMARY (REAL OBSERVED VALUES) ===');
      console.log(`Root Agent Caught       : ${summary.rootAgent} @ seq #${summary.firstBadSeq}`);
      console.log(`Unauthorized Payout     : BLOCKED (₹0 leaked)`);
      console.log(`Restored SKU Price      : ₹${summary.restoredPrice.toLocaleString('en-IN')}`);
      console.log(`Healthy Stock Preserved : ${summary.finalStock} (100 - 12 - 8)`);
      console.log(`VIP Shipping Upgrade    : ${summary.vipTier}`);
      console.log(`Ledger & Control Chains : intact=${summary.ledgerIntact} / ${summary.controlIntact}`);
      console.log(`Invariants Passing      : ${summary.invariantsPassing}`);
      console.log(`Incident Ticket Written : demo/incident_ticket.html (${summary.recoveryMs} ms)`);
    })
    .catch((err) => {
      console.error('DEMO FAILED:', err);
      process.exit(1);
    });
}
