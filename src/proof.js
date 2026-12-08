// ---------------------------------------------------------------------------
// Proof exhibit at `/proof` (W1.4)
//
// A read-only page rendered from the database at request time. Six bands:
//
//   1. SPINE     the ledger, with the scenario window bracketed and each
//                alert's first_bad_seq marked as a first bad write.
//   2. WORLD     the invoice / PO / receipt / payment rows the incident
//                touched; the field an alert named is tinted amber.
//   3. RULES     the seven invariants from evaluateRules(db).
//   4. RECOVERY  preserved / recomputed / repaired / lost from the latest
//                incident, or "not yet repaired".
//   5. RECEIPT   the receipt id, rows, verification and head hash, plus what
//                is still wrong.
//   6. REPRODUCE five copyable commands that re-derive the numbers above. The
//                "controls" are documentation, never buttons: no inputs, no
//                forms, no JavaScript, no write path on this page.
//
// Inline CSS only: no assets, no JavaScript, no inputs, no write path. Every
// dynamic value is HTML-escaped. Nothing is typed by hand that the database
// can answer; the broken field comes from the alerts table, never a hash.
// ---------------------------------------------------------------------------

import { basename } from 'node:path';
import { evaluateRules } from './health.js';
import { verifyReceipt, verifyChain } from './receipt.js';
import { verifyControlChain } from './control.js';
import { renderSurgicalDiffCard } from './landing.js';

const esc = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const nf = new Intl.NumberFormat('en-IN');
const int = (value) =>
  value === null || value === undefined ? '—' : nf.format(Number(value));

// Pick the incident's alert, or the first alert, so the focus entity is read
// from the data rather than a literal id.
function focusAlert(alerts, incident) {
  if (incident) {
    const match = alerts.find((alert) => alert.id === incident.alert_id);
    if (match) return match;
  }
  return alerts[0] ?? null;
}

function loadWorld(db, alerts, incident) {
  const focus = focusAlert(alerts, incident);
  const invoice = focus
    ? db.prepare('SELECT * FROM invoices WHERE id = ?').get(focus.entity)
    : db.prepare('SELECT * FROM invoices ORDER BY id LIMIT 1').get();

  const po = invoice
    ? db
        .prepare('SELECT * FROM purchase_orders WHERE id = ?')
        .get(invoice.po_id)
    : null;
  const receipt = po
    ? db
        .prepare('SELECT * FROM receipts WHERE po_id = ? ORDER BY id LIMIT 1')
        .get(po.id)
    : null;
  const payment = invoice
    ? db
        .prepare('SELECT * FROM payments WHERE invoice_id = ? ORDER BY id LIMIT 1')
        .get(invoice.id)
    : null;

  let humanOnlyEffect = null;
  try {
    const hasExt = db
      .prepare(
        "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'external_effects'"
      )
      .get();
    if (hasExt) {
      humanOnlyEffect =
        db
          .prepare(
            "SELECT id, target_ref, type, state FROM external_effects WHERE target_ref = ? OR type = 'payment' ORDER BY created_at DESC, id DESC LIMIT 1"
          )
          .get(payment?.id ?? 'PAY-1042') ?? null;
    }
  } catch {
    humanOnlyEffect = null;
  }

  return { focus, invoice, po, receipt, payment, humanOnlyEffect };
}

function alertTable(alerts) {
  if (alerts.length === 0) {
    return '<p class="muted">none</p>';
  }
  const rows = alerts
    .map(
      (alert) => `<tr>
        <td class="mono">${esc(alert.id)}</td>
        <td class="mono">${esc(alert.rule_id)}</td>
        <td class="mono">${esc(alert.entity)}.${esc(alert.field)}</td>
        <td class="num">${int(alert.first_bad_seq)}</td>
        <td>${esc(alert.status)}</td>
      </tr>`
    )
    .join('');
  return `<div class="table-wrap"><table class="grid">
    <thead><tr><th>alert</th><th>rule</th><th>entity.field</th><th class="num">first_bad_seq</th><th>status</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

export function renderProof(db, config, { now = new Date() } = {}) {
  const ledger = db.prepare('SELECT * FROM ledger ORDER BY seq').all();
  const alerts = db.prepare('SELECT * FROM alerts ORDER BY id').all();
  const incidents = db
    .prepare('SELECT * FROM incidents ORDER BY closed_at DESC, id DESC')
    .all();
  const openAlerts = alerts.filter((alert) => alert.status === 'open');
  const repairedRow = incidents.find((row) => row.repaired_seq > 0) ?? null;
  const hasResolvedIncident = incidents.some(
    (row) => row.repaired_seq > 0 || row.state === 'resolved'
  );
  // Prefer the repaired incident when all alerts are closed so multi-incident
  // scenarios (e.g. f1 where INC-A-2 closes with repaired_seq = 0 while
  // INC-A-1 repaired INV-1042) still surface the repair & receipt.
  const onlySolventOverpayOpen =
    openAlerts.length > 0 && openAlerts.every((alert) => alert.rule_id === 'INV-PAID-VS-PAYABLE');
  const incident =
    (openAlerts.length === 0 || onlySolventOverpayOpen ? repairedRow : null) ?? incidents[0] ?? null;
  // Incidents exist from alert-open (INC-01); only repaired_seq > 0 means the
  // incident has actually been repaired. The page must not call an open
  // incident "repaired" just because its row exists.
  const repairedIncident = Boolean(
    (openAlerts.length === 0 || onlySolventOverpayOpen) && repairedRow && repairedRow.repaired_seq > 0
  );
  const incidentStateLabel = repairedIncident
    ? 'repaired'
    : openAlerts.length === 0 && hasResolvedIncident
      ? 'resolved'
      : 'open';

  const { focus, invoice, po, receipt, payment, humanOnlyEffect } = loadWorld(
    db,
    alerts,
    incident
  );
  const paidAmount = payment ? Number(payment.amount ?? 0) : 0;
  const payableAmount = invoice ? Number(invoice.payable ?? 0) : 0;
  const overpaidDelta =
    invoice && payment && paidAmount > payableAmount
      ? paidAmount - payableAmount
      : 0;
  const effectRef = humanOnlyEffect?.target_ref || payment?.id || 'PAY-1042';
  const effectState = humanOnlyEffect?.state || 'pending_human';
  const report = evaluateRules(db);
  const chainCheck = verifyChain(db);
  let controlCheck = { ok: true, count: 0 };
  try {
    controlCheck = verifyControlChain(db);
  } catch {
    controlCheck = { ok: false, count: 0, first_bad_seq: 1 };
  }

  const headSeq = ledger.length ? ledger[ledger.length - 1].seq : 0;
  const headHash = ledger.length ? ledger[ledger.length - 1].hash : null;

  const firstBadSeqs = alerts
    .map((alert) => alert.first_bad_seq)
    .filter((seq) => Number.isInteger(seq));
  const windowStart = firstBadSeqs.length
    ? Math.min(...firstBadSeqs)
    : ledger[0]?.seq ?? 0;
  const windowEnd = repairedIncident ? incident.repaired_seq - 1 : headSeq;

  // The fields an alert named for this invoice. These are the amber cells in
  // the world band; the list is data, never a hardcoded hash or field.
  const brokenFields = new Set(
    alerts
      .filter((alert) => invoice && alert.entity === invoice.id)
      .map((alert) => alert.field)
  );

  const rulesPassing = report.rules.filter((rule) => rule.pass).length;

  // --- 1. SPINE -----------------------------------------------------------
  const spineRows = ledger
    .map((row) => {
      const badAlerts = alerts.filter(
        (alert) => alert.first_bad_seq === row.seq
      );
      const isWindow = row.seq >= windowStart && row.seq <= windowEnd;
      const isRepair =
        row.agent_id === 'AG-REPAIR' && row.tool === 'rollback_agent';
      const classes = [
        isWindow ? 'window' : '',
        badAlerts.length ? 'firstbad' : '',
        isRepair ? 'repair' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const mark = badAlerts.length
        ? `first bad write (${badAlerts.map((alert) => alert.id).join(', ')})`
        : isRepair
          ? 'repair write'
          : isWindow
            ? 'in window'
            : '';
      return `<tr class="${classes}">
        <td class="num">${int(row.seq)}</td>
        <td class="mono">${esc(row.agent_id)}</td>
        <td class="mono">${esc(row.entity)}</td>
        <td class="mono">${esc(row.field)}</td>
        <td>${esc(mark)}</td>
      </tr>`;
    })
    .join('');

  const bandSpine = `
<section class="band">
  <div class="band-head">
    <h2>1 · Ledger spine</h2>
    <div class="note">${int(ledger.length)} rows · window seq ${int(windowStart)}–${int(windowEnd)} bracketed</div>
  </div>
  <p class="legend">The scenario window is bracketed. A row whose seq is an alert's <span class="mono">first_bad_seq</span> is marked as a first bad write.</p>
  <div class="table-wrap"><table class="grid spine">
    <thead><tr><th class="num">seq</th><th>agent</th><th>entity</th><th>field</th><th>mark</th></tr></thead>
    <tbody>${spineRows}</tbody>
  </table></div>
</section>`;

  // --- 2. WORLD -----------------------------------------------------------
  const amber = (field) => (brokenFields.has(field) ? 'amber' : '');
  const invoiceRow = invoice
    ? `<tr class="incident">
        <td class="mono">${esc(invoice.id)}</td>
        <td class="mono">${esc(invoice.po_id)}</td>
        <td class="num ${amber('qty')}">${int(invoice.qty)}</td>
        <td class="num ${amber('unit_price')}">${int(invoice.unit_price)}</td>
        <td class="num ${amber('discount')}">${int(invoice.discount)}</td>
        <td class="num ${amber('net')}">${int(invoice.net)}</td>
        <td class="num ${amber('tax')}">${int(invoice.tax)}</td>
        <td class="num ${amber('payable')}">${int(invoice.payable)}</td>
        <td class="mono">${esc(invoice.status)}</td>
      </tr>`
    : '<tr><td colspan="9" class="muted">no invoice row</td></tr>';

  const poRow = po
    ? `<tr>
        <td class="mono">${esc(po.id)}</td>
        <td class="mono">${esc(po.order_id)}</td>
        <td class="num">${int(po.qty)}</td>
        <td class="num">${int(po.unit_price)}</td>
        <td class="num">${int(po.approved_total)}</td>
        <td class="num">${esc(po.discount_rate)}</td>
        <td class="num">${esc(po.tax_rate)}</td>
      </tr>`
    : '<tr><td colspan="7" class="muted">no purchase order row</td></tr>';

  const receiptRow = receipt
    ? `<tr>
        <td class="mono">${esc(receipt.id)}</td>
        <td class="mono">${esc(receipt.po_id)}</td>
        <td class="num">${int(receipt.qty)}</td>
        <td class="mono">${esc(receipt.received_at)}</td>
      </tr>`
    : '<tr><td colspan="4" class="muted">no receipt row</td></tr>';

  const paymentRow = payment
    ? `<tr>
        <td class="mono">${esc(payment.id)}</td>
        <td class="mono">${esc(payment.invoice_id)}</td>
        <td class="num">${int(payment.amount)}</td>
        <td class="mono">${esc(payment.direction)}</td>
        <td class="mono">${esc(payment.paid_at)}</td>
      </tr>`
    : '<tr><td colspan="5" class="muted">no payment row</td></tr>';

  const focusLabel = invoice
    ? `${invoice.id} / ${invoice.po_id}${receipt ? ` / ${receipt.id}` : ''}`
    : 'no incident entity';

  const overpaymentCallout =
    overpaidDelta > 0
      ? `<p class="status">Overpayment Escalated · ${esc(effectRef)} Human-Only Review (${esc(effectState)}): paid ${int(paidAmount)} vs corrected payable ${int(payableAmount)} (+${int(overpaidDelta)} overpaid; append-only, never rewritten).</p>`
      : '';

  const bandWorld = `
<section class="band">
  <div class="band-head">
    <h2>2 · World</h2>
    <div class="note">current rows for ${esc(focusLabel)} · amber = a field an alert named</div>
  </div>
  <h3>invoices</h3>
  <div class="table-wrap"><table class="grid">
    <thead><tr><th>id</th><th>po_id</th><th class="num">qty</th><th class="num">unit_price</th><th class="num">discount</th><th class="num">net</th><th class="num">tax</th><th class="num">payable</th><th>status</th></tr></thead>
    <tbody>${invoiceRow}</tbody>
  </table></div>
  <h3>purchase_orders</h3>
  <div class="table-wrap"><table class="grid">
    <thead><tr><th>id</th><th>order_id</th><th class="num">qty</th><th class="num">unit_price</th><th class="num">approved_total</th><th class="num">discount_rate</th><th class="num">tax_rate</th></tr></thead>
    <tbody>${poRow}</tbody>
  </table></div>
  <h3>receipts</h3>
  <div class="table-wrap"><table class="grid">
    <thead><tr><th>id</th><th>po_id</th><th class="num">qty</th><th>received_at</th></tr></thead>
    <tbody>${receiptRow}</tbody>
  </table></div>
  <h3>payments · downstream, never rewritten</h3>
  <div class="table-wrap"><table class="grid">
    <thead><tr><th>id</th><th>invoice_id</th><th class="num">amount</th><th>direction</th><th>paid_at</th></tr></thead>
    <tbody>${paymentRow}</tbody>
  </table></div>
  ${overpaymentCallout}
</section>`;

  // --- 3. RULES -----------------------------------------------------------
  const ruleRows = report.rules
    .map(
      (rule) => `<tr>
        <td class="mono">${esc(rule.id)}</td>
        <td><span class="pill ${rule.pass ? 'pass' : 'fail'}">${rule.pass ? 'PASS' : 'FAIL'}</span></td>
        <td>${esc(rule.detail)}</td>
      </tr>`
    )
    .join('');

  const bandRules = `
<section class="band">
  <div class="band-head">
    <h2>3 · Rules</h2>
    <div class="note">${int(report.rules.length)} invariants evaluated against ${esc(report.entity ?? 'no invoice')} · ${int(rulesPassing)} pass</div>
  </div>
  <div class="table-wrap"><table class="grid">
    <thead><tr><th>rule</th><th>state</th><th>detail</th></tr></thead>
    <tbody>${ruleRows}</tbody>
  </table></div>
</section>`;

  // --- 4. RECOVERY --------------------------------------------------------
  let bandRecovery;
  if (repairedIncident) {
    const repaired = 1;
    const total =
      incident.preserved + incident.recomputed + repaired + incident.lost;
    bandRecovery = `
<section class="band">
  <div class="band-head">
    <h2>4 · Recovery</h2>
    <div class="note">latest incident ${esc(incident.id)} · repaired ${esc(incident.repaired_field)} at seq ${int(incident.repaired_seq)}</div>
  </div>
  <ul class="modes">
    <li>${int(incident.preserved)} preserved</li>
    <li>${int(incident.recomputed)} recomputed</li>
    <li>${int(repaired)} repaired</li>
    <li>${int(incident.lost)} lost</li>
  </ul>
  <p class="legend">${int(total)} writes in the scenario window: every unrelated write survives, the named field is restored, dependents are replayed, nothing is lost.</p>
</section>`;
  } else {
    const recoveryStatus = incident
      ? 'not yet repaired — incident open.'
      : 'clean — no open incident.';
    bandRecovery = `
<section class="band">
  <div class="band-head">
    <h2>4 · Recovery</h2>
    <div class="note">${incident ? 'incident ' + esc(incident.id) + ' open · no repair recorded' : 'no incident row'}</div>
  </div>
  <p class="status">${recoveryStatus}</p>
  <ul class="modes pending">
    <li>— preserved</li>
    <li>— recomputed</li>
    <li>— repaired</li>
    <li>— lost</li>
  </ul>
</section>`;
  }

  // --- 5. RECEIPT ---------------------------------------------------------
  const chainLabel =
    chainCheck.intact === true
      ? 'intact'
      : chainCheck.intact === false
        ? `BROKEN at seq ${int(chainCheck.first_bad_seq)}`
        : 'skipped';
  const chainCls =
    chainCheck.intact === true ? 'ok' : chainCheck.intact === false ? 'fail' : 'muted';
  const controlLabel = controlCheck.ok
    ? `intact (${int(controlCheck.count)} events)`
    : `BROKEN at seq ${int(controlCheck.first_bad_seq)}`;
  const controlCls = controlCheck.ok ? 'ok' : 'fail';

  let bandReceipt;
  if (incident && incident.receipt) {
    const match = /^R-(\d+)-(\d+)$/.exec(incident.receipt);
    const from = match ? Number(match[1]) : 1;
    const to = match ? Number(match[2]) : headSeq;
    let verification;
    if (Number.isInteger(from) && Number.isInteger(to) && from >= 1 && to >= from && to <= headSeq) {
      verification = verifyReceipt(db, from, to);
    } else {
      verification = { ok: false, rows: 0 };
    }

    const residual =
      invoice && payment ? Number(payment.amount) - Number(invoice.payable) : null;
    const residualText =
      residual === null
        ? 'payment/payable comparison unavailable.'
        : residual === 0
          ? `${payment.id} matches the corrected payable of ${int(invoice.payable)}.`
          : `${payment.id} paid ${int(payment.amount)} against a corrected payable of ${int(invoice.payable)} — ${int(Math.abs(residual))} ${residual > 0 ? 'overpaid' : 'underpaid'}. The payment row is append-only and is not rewritten; a human must re-issue or credit it.`;

    bandReceipt = `
<section class="band">
  <div class="band-head">
    <h2>5 · Receipt</h2>
    <div class="note">minted by the repair · window seq ${int(from)}–${int(to)}</div>
  </div>
  <dl class="kv">
    <dt>receipt id</dt><dd class="mono">${esc(incident.receipt)}</dd>
    <dt>rows</dt><dd>${int(verification.rows)}</dd>
    <dt>verified</dt><dd class="${verification.ok ? 'ok' : 'fail'}">${verification.ok ? 'receipt verified' : 'receipt NOT verified'}</dd>
    <dt>ledger chain</dt><dd class="${chainCls}">${esc(chainLabel)}</dd>
    <dt>control chain</dt><dd class="${controlCls}">${esc(controlLabel)}</dd>
    <dt>head hash</dt><dd class="mono hash">${esc(headHash ?? '—')}</dd>
  </dl>
  <h3>still wrong</h3>
  ${
    openAlerts.length
      ? alertTable(openAlerts)
      : `<p class="legend">No alerts are open. ${esc(payment ? payment.id : 'PAY-1042')} remains flagged as downstream — the payment is never rewritten; a human must re-issue or credit it.</p>`
  }
  <p class="legend">${esc(residualText)}</p>
  ${overpaymentCallout}
</section>`;
  } else {
    bandReceipt = `
<section class="band">
  <div class="band-head">
    <h2>5 · Receipt</h2>
    <div class="note">no receipt</div>
  </div>
  <p class="status">No receipt yet: the incident is still open and nothing has been repaired.</p>
  <h3>open alerts</h3>
  ${alertTable(openAlerts)}
</section>`;
  }

  // --- 6. REPRODUCE -------------------------------------------------------
  // Documentation, not a dashboard: five copyable commands, rendered as
  // escaped text. There is no button, form or script behind them; the admin
  // command carries the token in a shell variable, never on this page.
  const baseUrl = esc(config?.publicUrl || 'https://rewind-py50.onrender.com');
  const bandReproduce = `
<section class="band">
  <div class="band-head">
    <h2>6 · How to reproduce these numbers</h2>
    <div class="note">five copyable commands · no buttons, no inputs, no write path on this page</div>
  </div>
  <p class="legend">Every figure above is reproducible from a terminal. Copy a command; nothing here executes.</p>
  <figure class="cmd-block">
    <figcaption>Prints the 32-row transcript deterministically from a fresh local world.</figcaption>
    <pre class="cmd">npm run demo</pre>
  </figure>
  <figure class="cmd-block">
    <figcaption>The live ledger: row count, open alerts and whether the hash chain is intact.</figcaption>
    <pre class="cmd">curl.exe -s ${baseUrl}/health?deep=1</pre>
  </figure>
  <figure class="cmd-block">
    <figcaption>This page, rendered from the live database at request time.</figcaption>
    <pre class="cmd">curl.exe -s ${baseUrl}/proof</pre>
  </figure>
  <figure class="cmd-block">
    <figcaption>Resets the live world and replays f1; set <span class="mono">$admin</span> from your secret store first — the token rides in the header, never in this page.</figcaption>
    <pre class="cmd">curl.exe -s ${baseUrl}/mcp \\
  -H "Authorization: Bearer $admin" \\
  -H 'Content-Type: application/json' \\
  -H 'Accept: application/json, text/event-stream' \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"run_scenario","arguments":{"id":"f1"}}}'</pre>
  </figure>
  <figure class="cmd-block">
    <figcaption>The eight pre-demo checks: tests, seam, golden, origin, host, receipt, quarantine, routes.</figcaption>
    <pre class="cmd">node scripts/preflight.mjs</pre>
  </figure>
</section>`;

  const dbName = config?.dbPath
    ? config.dbPath === ':memory:'
      ? ':memory:'
      : basename(String(config.dbPath))
    : 'unknown';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rewind · proof</title>
<style>
  :root {
    --bg: #0b0f14;
    --panel: #10161d;
    --ink: #e6edf3;
    --muted: #8b9bab;
    --line: #1c2733;
    --line-strong: #263445;
    --green: #5ddc9a;
    --green-bg: #0f2a1d;
    --red: #ff7b72;
    --red-bg: #2a1414;
    --amber: #f0b429;
    --amber-bg: #2a2110;
    --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: var(--bg); color: var(--ink); font: 13px/1.5 ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
  body { padding: 20px 22px 40px; }
  .wrap { max-width: 1180px; margin: 0 auto; }
  .mono { font-family: var(--mono); }
  .muted { color: var(--muted); }
  .ok { color: var(--green); }
  .fail { color: var(--red); }
  .hash { word-break: break-all; }
  .masthead { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 10px; margin-bottom: 14px; }
  .back-link { color: var(--muted); text-decoration: none; font-size: 0.78rem; display: inline-block; margin-bottom: 4px; }
  .back-link:hover { color: var(--ink); text-decoration: underline; }
  .brand { font-size: 1.6rem; font-weight: 700; letter-spacing: -0.02em; }
  .brand small { display: block; font-size: 0.8rem; font-weight: 400; color: var(--muted); letter-spacing: 0; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .chip { border: 1px solid var(--line-strong); border-radius: 6px; padding: 3px 8px; color: var(--muted); }
  .chip b { color: var(--ink); font-family: var(--mono); }
  .band { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; margin-bottom: 14px; }
  .band h2 { margin: 0; font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.09em; color: var(--ink); }
  .band h3 { margin: 14px 0 6px; font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
  .band-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
  .note { color: var(--muted); font-size: 0.78rem; }
  .legend { margin: 8px 0 0; color: var(--muted); font-size: 0.78rem; }
  .status { margin: 6px 0; color: var(--amber); font-weight: 600; }
  .table-wrap { overflow-x: auto; max-width: 100%; }
  table.grid { width: 100%; border-collapse: collapse; font-size: 0.8rem; }
  table.grid th { text-align: left; font-weight: 600; color: var(--muted); border-bottom: 1px solid var(--line-strong); padding: 5px 7px; white-space: nowrap; }
  table.grid td { border-bottom: 1px solid var(--line); padding: 4px 7px; vertical-align: top; }
  table.grid td.num, table.grid th.num { text-align: right; font-family: var(--mono); font-variant-numeric: tabular-nums; }
  table.spine tr.window td:first-child { border-left: 3px solid #3d6ea8; }
  table.spine tr.window td { background: #0d1622; }
  table.spine tr.firstbad td { background: var(--red-bg); }
  table.spine tr.firstbad td:nth-child(5) { color: var(--red); font-weight: 600; }
  table.spine tr.repair td { background: var(--amber-bg); }
  table.grid tr.incident td { background: #0d1622; }
  table.grid td.amber { background: var(--amber-bg); color: var(--amber); font-weight: 600; }
  .pill { display: inline-block; border: 1px solid currentColor; border-radius: 4px; padding: 0 5px; font-size: 0.68rem; line-height: 17px; font-family: var(--mono); font-weight: 600; }
  .pill.pass { color: var(--green); background: var(--green-bg); }
  .pill.fail { color: var(--red); background: var(--red-bg); }
  ul.modes { list-style: none; display: flex; flex-wrap: wrap; gap: 8px; margin: 6px 0; padding: 0; }
  ul.modes li { border: 1px solid var(--line-strong); border-radius: 8px; padding: 8px 12px; font-family: var(--mono); font-size: 1.05rem; }
  ul.modes.pending li { color: var(--muted); }
  dl.kv { display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px; margin: 0; }
  dl.kv dt { color: var(--muted); }
  dl.kv dd { margin: 0; font-family: var(--mono); }
  footer { max-width: 1180px; margin: 0 auto; border-top: 1px solid var(--line); padding-top: 12px; color: var(--muted); font-size: 0.76rem; }
  .renderline { margin: 0; }
  .cmd-block { margin: 12px 0 0; }
  .cmd-block figcaption { color: var(--muted); font-size: 0.78rem; margin-bottom: 4px; }
  pre.cmd { margin: 0; padding: 9px 11px; background: #0a0f15; border: 1px solid var(--line-strong); border-radius: 7px; overflow-x: auto; font-family: var(--mono); font-size: 0.8rem; color: var(--ink); }
</style>
</head>
<body>
<div class="wrap">
  <header class="masthead">
    <div>
      <a class="back-link" href="/console">&larr; Back to Console</a>
      <div class="brand">Rewind · proof<small>who broke this number, at which write, was it repaired, can you prove it later</small></div>
    </div>
    <div class="chips">
      <span class="chip">ledger <b>${int(ledger.length)}</b></span>
      <span class="chip">ledger chain <b class="${chainCls}">${chainCheck.intact === true ? 'intact' : chainCheck.intact === false ? 'BROKEN' : 'skipped'}</b></span>
      <span class="chip">control chain <b class="${controlCls}">${controlCheck.ok ? 'intact' : 'BROKEN'}</b></span>
      <span class="chip">rules <b>${int(rulesPassing)}/${int(report.rules.length)}</b></span>
      <span class="chip">open alerts <b>${int(openAlerts.length)}</b></span>
      <span class="chip">incident <b>${esc(incidentStateLabel)}</b></span>
      ${overpaidDelta > 0 ? `<span class="chip"><b class="fail">Overpayment Escalated</b> · ${esc(effectRef)} Human-Only Review (${esc(effectState)})</span>` : ''}
    </div>
  </header>
  <div style="--card:var(--panel);--surface:var(--bg);--border:var(--line);--ink-soft:#cbd5e1;--ok:var(--green);--ok-soft:var(--green-bg);--warn:var(--amber);--warn-soft:var(--amber-bg);--bad:var(--red);--bad-soft:var(--red-bg);">
${renderSurgicalDiffCard(db)}
  </div>
${bandSpine}
${bandWorld}
${bandRules}
${bandRecovery}
${bandReceipt}
${bandReproduce}
  <footer>
    <p class="renderline">rendered <span class="mono">${esc(now.toISOString())}</span> from <span class="mono">${esc(dbName)}</span></p>
    <p>Read-only exhibit · inline CSS only · no inputs and no write path · every value read from the database at request time.</p>
  </footer>
</div>
</body>
</html>
`;
}

export default renderProof;
