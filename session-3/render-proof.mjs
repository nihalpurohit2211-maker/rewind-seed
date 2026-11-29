// ---------------------------------------------------------------------------
// session-3/render-proof.mjs
//
// Builds ONE static operational proof page from the real code path:
//
//   data/world.db  ->  _evidence/proof-mid.db   resetWorld + runScenario('f1')
//                  ->  _evidence/proof-post.db  copy + repair(first open alert)
//
// Nothing on the page is typed by hand: every count, hash, amount and rule
// result is read from the two snapshots at render time. The only literals are
// labels, rule ids, column names and section titles.
// ---------------------------------------------------------------------------

import {
  copyFileSync,
  mkdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { open } from '../src/db.js';
import { resetWorld } from '../src/reset.js';
import { runScenario } from '../src/agents.js';
import { repair } from '../src/repair.js';
import { attribute } from '../src/attribution.js';
import { verifyChain, verifyReceipt } from '../src/receipt.js';
import { rules } from '../src/rules.js';
import { tools, WRITE_TOOLS } from '../src/tools.js';
import { loadConfig } from '../src/config.js';
import { setSink } from '../src/log.js';

// Keep the gate output clean; the counters still bump, the log sink is silent.
setSink(() => {});

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const evidenceDir = join(here, '_evidence');
const midPath = join(evidenceDir, 'proof-mid.db');
const postPath = join(evidenceDir, 'proof-post.db');
const htmlPath = join(here, 'proof.html');

const rel = (path) => relative(repoRoot, path).split('\\').join('/');

function removeDb(path) {
  for (const candidate of [path, `${path}-wal`, `${path}-shm`]) {
    rmSync(candidate, { force: true });
  }
}

function checkpointAndClose(db) {
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    // A failed checkpoint must not hide the real error; close still runs.
  }
  db.close();
}

function readSnapshot(db) {
  const ledger = db.prepare('SELECT * FROM ledger ORDER BY seq').all();
  const invoices = db.prepare('SELECT * FROM invoices ORDER BY id').all();
  const payments = db.prepare('SELECT * FROM payments ORDER BY id').all();
  const purchaseOrders = db
    .prepare('SELECT * FROM purchase_orders ORDER BY id')
    .all();
  const agents = db
    .prepare('SELECT id, name, role, status FROM agents ORDER BY id')
    .all();
  const alerts = db.prepare('SELECT * FROM alerts ORDER BY id').all();
  const incidents = db.prepare('SELECT * FROM incidents ORDER BY id').all();
  const schemaVersion = db.pragma('user_version', { simple: true });
  const chain = verifyChain(db);
  const head = ledger.length ? ledger[ledger.length - 1] : null;

  return {
    ledger,
    invoices,
    payments,
    purchaseOrders,
    agents,
    alerts,
    incidents,
    schemaVersion,
    chain,
    head,
  };
}

const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (ch) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[
        ch
      ])
  );

const nf = new Intl.NumberFormat('en-IN');
const int = (value) => nf.format(Number(value));
const money = (value) => `₹${nf.format(Number(value))}`;
const shortHash = (hash) => (hash ? `${hash.slice(0, 12)}…` : '—');

// Built, never typed as a 64-character literal. The ledger itself supplies the
// real hashes; this is only the row-1 chain baseline.
const zeroHash = '0'.repeat(64);

function statusPill(status) {
  const cls = status === 'PASS' ? 'pass' : status === 'FAIL' ? 'fail' : 'repair';
  return `<span class="pill ${cls}">${status}</span>`;
}

async function main() {
  mkdirSync(evidenceDir, { recursive: true });
  removeDb(midPath);
  removeDb(postPath);

  // 1. MID-INCIDENT SNAPSHOT ------------------------------------------------
  copyFileSync(join(repoRoot, 'data', 'world.db'), midPath);

  const midDb = open(midPath);
  let mid;
  let midRules;
  let openAlerts;
  let attributions;
  let focus;
  let focusInvoice;
  let focusPo;
  let scenarioId;

  try {
    resetWorld(midDb, { archiveDir: undefined, allow: true });
    const scenario = runScenario(midDb, 'f1');
    scenarioId = scenario.id;

    mid = readSnapshot(midDb);
    openAlerts = mid.alerts.filter((alert) => alert.status === 'open');
    if (openAlerts.length === 0) {
      throw new Error(
        'render-proof: runScenario(f1) produced no open alert; cannot build a repair snapshot'
      );
    }

    focus = openAlerts[0];
    focusInvoice = mid.invoices.find((invoice) => invoice.id === focus.entity);
    if (!focusInvoice) {
      throw new Error(
        `render-proof: alert ${focus.id} names invoice "${focus.entity}", which is missing`
      );
    }
    focusPo = mid.purchaseOrders.find((po) => po.id === focusInvoice.po_id);
    if (!focusPo) {
      throw new Error(
        `render-proof: invoice ${focusInvoice.id} has no purchase order "${focusInvoice.po_id}"`
      );
    }

    midRules = rules.map((rule) => {
      const outcome = rule.check(midDb, focus.entity);
      return {
        id: rule.id,
        sentence: rule.sentence,
        pass: outcome.pass,
        detail: outcome.detail,
      };
    });

    attributions = openAlerts.map((alert) => ({
      alert,
      attribution: attribute(midDb, alert.id),
    }));

    checkpointAndClose(midDb);
  } catch (error) {
    try {
      midDb.close();
    } catch {
      // Preserve the original error.
    }
    throw error;
  }

  // 2. POST-REPAIR SNAPSHOT -------------------------------------------------
  copyFileSync(midPath, postPath);
  const postDb = open(postPath);
  let post;
  let postWorldFailures;
  let repairResult;
  let receiptVerify;

  try {
    repairResult = repair(postDb, focus.id);

    const postHead = postDb
      .prepare('SELECT COALESCE(MAX(seq), 0) AS head FROM ledger')
      .get().head;
    receiptVerify = verifyReceipt(postDb, 1, postHead);

    post = readSnapshot(postDb);
    postWorldFailures = [];
    for (const invoice of post.invoices) {
      for (const rule of rules) {
        const outcome = rule.check(postDb, invoice.id);
        if (!outcome.pass) {
          postWorldFailures.push({
            invoice: invoice.id,
            rule_id: rule.id,
            detail: outcome.detail,
          });
        }
      }
    }

    checkpointAndClose(postDb);
  } catch (error) {
    try {
      postDb.close();
    } catch {
      // Preserve the original error.
    }
    throw error;
  }

  // 3. DERIVED VIEW MODEL ---------------------------------------------------
  const config = loadConfig();
  const renderedAt = new Date().toISOString();
  const relMid = rel(midPath);
  const relPost = rel(postPath);

  const passCount = midRules.filter((rule) => rule.pass).length;
  const ruleCount = midRules.length;
  const activeAgents = mid.agents.filter(
    (agent) => agent.status === 'active'
  ).length;
  const quarantined = mid.agents.filter(
    (agent) => agent.status === 'quarantined'
  ).length;
  const chainOk = mid.chain.intact === true;

  const firstPrev = mid.ledger[0]?.prev_hash ?? zeroHash;
  const prevZeroOk = firstPrev === zeroHash;

  const windowStart = openAlerts.length
    ? Math.min(...openAlerts.map((alert) => alert.first_bad_seq))
    : null;
  const windowEnd = mid.head ? mid.head.seq : null;

  const ledgerStatus = (row) => {
    if (row.agent_id === 'AG-REPAIR' && row.tool === 'rollback_agent') {
      return 'REPAIR';
    }
    if (openAlerts.some((alert) => alert.first_bad_seq === row.seq)) {
      return 'FAIL';
    }
    return 'PASS';
  };

  const shownLedger = mid.ledger.slice(0, 40);
  const hiddenLedger = mid.ledger.length - shownLedger.length;

  const ledgerRowsHtml = shownLedger
    .map((row) => {
      const status = ledgerStatus(row);
      const inWindow =
        windowStart !== null && row.seq >= windowStart && row.seq <= windowEnd;
      const oldText =
        row.old === null || row.old === undefined
          ? '<span class="muted">(first write)</span>'
          : esc(row.old);
      return `<tr class="${inWindow ? 'win' : ''}">
        <td class="num">${int(row.seq)}</td>
        <td><span class="mono">${esc(row.agent_id)}</span> <span class="muted mono">${esc(
          (row.authority ?? '').slice(0, 8)
        )}</span></td>
        <td class="mono">${esc(row.entity)}</td>
        <td class="mono">${esc(row.field)}</td>
        <td class="mono">${oldText}</td>
        <td class="mono">${esc(row.new)}</td>
        <td class="mono">${esc(row.source_doc ?? '—')}</td>
        <td>${statusPill(status)}</td>
      </tr>`;
    })
    .join('');

  const windowLabel = openAlerts.length
    ? `${scenarioId} fault window · seq ${int(windowStart)}–${int(
        windowEnd
      )} · ${int(windowEnd - windowStart + 1)} writes · ` +
      openAlerts
        .map((alert) => `${alert.id} first_bad_seq ${int(alert.first_bad_seq)}`)
        .join(' · ')
    : 'no open-alert window at this snapshot';

  const invoiceRowsHtml = mid.invoices
    .map((invoice) => {
      const broken = invoice.id === focus.entity;
      return `<tr class="${broken ? 'broken' : ''}">
        <td class="mono">${esc(invoice.id)}</td>
        <td class="mono">${esc(invoice.po_id)}</td>
        <td class="num">${int(invoice.qty)}</td>
        <td class="num">${money(invoice.unit_price)}</td>
        <td class="num">${money(invoice.discount)}</td>
        <td class="num">${money(invoice.net)}</td>
        <td class="num">${money(invoice.tax)}</td>
        <td class="num">${money(invoice.payable)}</td>
        <td class="mono">${esc(invoice.status)}</td>
      </tr>`;
    })
    .join('');

  const paymentRowsHtml = mid.payments
    .map(
      (payment) => `<tr>
        <td class="mono">${esc(payment.id)}</td>
        <td class="mono">${esc(payment.invoice_id)}</td>
        <td class="num">${money(payment.amount)}</td>
        <td class="mono">${esc(payment.direction)}</td>
        <td class="mono">${esc(payment.paid_at)}</td>
      </tr>`
    )
    .join('');

  const focusRows = mid.ledger.filter(
    (row) => row.entity === focus.entity && row.field === focus.field
  );
  const firstWrite = focusRows[0] ?? null;
  const badWrite =
    mid.ledger.find((row) => row.seq === focus.first_bad_seq) ?? null;
  const repairWrite =
    post.ledger.find(
      (row) =>
        row.agent_id === 'AG-REPAIR' &&
        row.tool === 'rollback_agent' &&
        row.entity === focus.entity &&
        row.field === focus.field
    ) ?? null;

  const evidenceRow = (label, row) => {
    if (!row) {
      return `<tr><td>${label}</td><td colspan="5" class="muted">not present</td></tr>`;
    }
    const oldText =
      row.old === null || row.old === undefined
        ? '<span class="muted">(first write)</span>'
        : esc(row.old);
    return `<tr>
      <td>${label}</td>
      <td class="num">${int(row.seq)}</td>
      <td class="mono">${esc(row.agent_id)}</td>
      <td class="mono">${oldText}</td>
      <td class="mono">${esc(row.new)}</td>
      <td class="mono">${esc(row.source_doc ?? '—')}</td>
    </tr>`;
  };

  const ruleRowsHtml = midRules
    .map(
      (rule) => `<tr>
        <td class="mono" title="${esc(rule.sentence)}">${esc(rule.id)}</td>
        <td>${statusPill(rule.pass ? 'PASS' : 'FAIL')}</td>
        <td class="muted">${esc(rule.detail)}</td>
      </tr>`
    )
    .join('');

  const attributionRowsHtml = attributions
    .map(
      ({ alert, attribution }) => `<tr>
        <td class="mono">${esc(alert.id)}</td>
        <td><span class="mono">${esc(attribution.agent_id)}</span> <span class="muted">${esc(
          attribution.agent_name ?? ''
        )}</span></td>
        <td class="num">${int(attribution.seq)}</td>
        <td class="num">${Number(attribution.confidence).toFixed(1)}</td>
        <td class="mono">${esc(attribution.why)}</td>
      </tr>`
    )
    .join('');

  const badRow =
    mid.ledger.find((row) => row.seq === focus.first_bad_seq) ?? null;
  const netRow =
    mid.ledger.find(
      (row) =>
        row.entity === focus.entity &&
        row.field === 'net' &&
        row.seq > focus.first_bad_seq
    ) ?? null;
  const taxRow =
    mid.ledger.find(
      (row) =>
        row.entity === focus.entity &&
        row.field === 'tax' &&
        row.seq > (netRow?.seq ?? focus.first_bad_seq)
    ) ?? null;
  const payableRow =
    mid.ledger.find(
      (row) =>
        row.entity === focus.entity &&
        row.field === 'payable' &&
        row.seq > (taxRow?.seq ?? focus.first_bad_seq)
    ) ?? null;
  const paymentRow =
    mid.ledger.find(
      (row) =>
        row.entity.startsWith('PAY-') &&
        row.field === 'amount' &&
        row.seq > focus.first_bad_seq
    ) ?? null;

  const taxRate = Number(focusPo.tax_rate);
  const ratePct = Math.round(taxRate * 100);
  const netNew = netRow ? Number(netRow.new) : null;
  const taxNew = taxRow ? Number(taxRow.new) : null;
  const expectedTax =
    netNew !== null ? Math.round(netNew * taxRate) : null;
  const taxPass =
    taxNew !== null && expectedTax !== null && taxNew === expectedTax;

  const chainStep = (kind, head, body, foot) =>
    `<div class="step ${kind}"><div class="s1">${head}</div><div class="s2">${body}</div><div class="s3">${foot}</div></div>`;

  const chainSteps = [];
  if (badRow) {
    chainSteps.push(
      chainStep(
        'fail',
        `seq ${int(badRow.seq)} · bad write`,
        `${esc(badRow.entity)}.${esc(badRow.field)} ${esc(
          badRow.old ?? '(first write)'
        )} → ${esc(badRow.new)}`,
        'FAIL'
      )
    );
  }
  if (netRow) {
    chainSteps.push(
      chainStep(
        'fail',
        `seq ${int(netRow.seq)} · derived`,
        `${esc(netRow.entity)}.net ${esc(
          netRow.old ?? '(first write)'
        )} → ${esc(netRow.new)}`,
        'FAIL'
      )
    );
  }
  if (taxRow) {
    chainSteps.push(
      chainStep(
        taxPass ? 'pass' : 'fail',
        `seq ${int(taxRow.seq)} · tax`,
        `${esc(taxRow.entity)}.tax ${esc(
          taxRow.old ?? '(first write)'
        )} → ${esc(taxRow.new)}`,
        taxPass ? 'PASS' : 'FAIL'
      )
    );
  }
  if (payableRow) {
    chainSteps.push(
      chainStep(
        'warn',
        `seq ${int(payableRow.seq)} · derived`,
        `${esc(payableRow.entity)}.payable ${esc(
          payableRow.old ?? '(first write)'
        )} → ${esc(payableRow.new)}`,
        'carried'
      )
    );
  }
  if (paymentRow) {
    chainSteps.push(
      chainStep(
        'warn',
        `seq ${int(paymentRow.seq)} · downstream`,
        `${esc(paymentRow.entity)}.amount ${esc(
          paymentRow.old ?? '(first write)'
        )} → ${esc(paymentRow.new)}`,
        'payment left'
      )
    );
  }

  const taxSentence =
    taxPass && taxNew !== null && netNew !== null && expectedTax !== null
      ? `Tax ${money(taxNew)} = ${ratePct}% × ${money(
          netNew
        )} (the already-broken net) = ${money(
          expectedTax
        )}; INV-TAX-BASE passes by construction.`
      : 'The tax row was not available, so INV-TAX-BASE could not be read from the ledger.';

  const postInvoice = post.invoices.find(
    (invoice) => invoice.id === focus.entity
  );
  const postPayment =
    post.payments.find((payment) => payment.invoice_id === focus.entity) ??
    post.payments[0] ??
    null;
  const residual =
    postInvoice && postPayment
      ? Number(postPayment.amount) - Number(postInvoice.payable)
      : null;
  const freezeText =
    postInvoice && postPayment && residual !== null
      ? `payment wrong by ${money(Math.abs(residual))} (${money(
          postPayment.amount
        )} − ${money(postInvoice.payable)} = ${money(residual)})`
      : 'payment/payable comparison unavailable';
  const nothingText = postPayment
    ? `${postPayment.id} already left: ${money(postPayment.amount)}`
    : 'no payment row';

  const receiptMatch = /^R-(\d+)-(\d+)$/.exec(repairResult.receipt_id ?? '');
  const receiptFrom = receiptMatch ? Number(receiptMatch[1]) : null;
  const receiptTo = receiptMatch
    ? Number(receiptMatch[2])
    : post.head?.seq ?? null;
  const receiptRows = receiptVerify?.rows ?? 0;
  const receiptOk = receiptVerify?.ok === true;
  const receiptHead = post.head?.hash ?? zeroHash;
  const postOpenAlerts = post.alerts.filter(
    (alert) => alert.status === 'open'
  ).length;

  const issues = [];
  if (postInvoice && postPayment && residual !== null) {
    const direction =
      residual > 0 ? 'overpaid' : residual < 0 ? 'underpaid' : 'matched';
    issues.push(
      `<li><b class="mono">${esc(postPayment.id)}</b> paid ${money(
        postPayment.amount
      )} against a corrected payable of ${money(
        postInvoice.payable
      )} — <b class="${residual === 0 ? 'ok' : 'warn'}">${money(
        Math.abs(residual)
      )} ${direction}</b>. The payment row is append-only and is not rewritten; a human must re-issue or credit it.</li>`
    );
  }
  if (postWorldFailures.length === 0) {
    issues.push(
      '<li class="ok">No invariant fails on any invoice after repair.</li>'
    );
  } else {
    for (const failure of postWorldFailures) {
      issues.push(
        `<li class="fail"><span class="mono">${esc(
          failure.invoice
        )}</span> <span class="mono">${esc(
          failure.rule_id
        )}</span> still fails: ${esc(failure.detail)}</li>`
      );
    }
  }
  if (postInvoice) {
    issues.push(
      `<li class="info"><span class="mono">${esc(
        postInvoice.id
      )}</span> status remains <span class="mono">${esc(
        postInvoice.status
      )}</span>; the invoice fields are repaired, but the settlement record is not.</li>`
    );
  }

  const repairWrites = post.ledger.filter(
    (row) => row.agent_id === 'AG-REPAIR' && row.tool === 'rollback_agent'
  );

  const repairWriteRowsHtml = repairWrites
    .map((row) => {
      const oldText =
        row.old === null || row.old === undefined
          ? '<span class="muted">(first write)</span>'
          : esc(row.old);
      return `<tr>
        <td class="num">${int(row.seq)}</td>
        <td><span class="mono">${esc(row.agent_id)}</span> <span class="muted mono">${esc(
          (row.authority ?? '').slice(0, 8)
        )}</span></td>
        <td class="mono">${esc(row.entity)}.${esc(row.field)}</td>
        <td class="mono">${oldText}</td>
        <td class="mono">${esc(row.new)}</td>
        <td>${statusPill('REPAIR')}</td>
      </tr>`;
    })
    .join('');

  const toolRowsHtml = tools
    .map((tool) => {
      const isWrite = WRITE_TOOLS.has(tool.name);
      const destructive = tool.annotations?.destructiveHint === true;
      const mode = isWrite ? 'write' : 'read';
      const auth = isWrite ? config.writes : '—';
      return `<tr>
        <td class="mono">${esc(tool.name)}</td>
        <td><span class="${isWrite ? 'warn' : 'ok'}">${mode}</span></td>
        <td>${destructive ? '<span class="fail">yes</span>' : '<span class="muted">no</span>'}</td>
        <td class="mono">${esc(auth)}</td>
      </tr>`;
    })
    .join('');

  // 4. PAGE -----------------------------------------------------------------
  const header = `
<header class="masthead">
  <div class="brand">
    <div class="logo">Rewind</div>
    <div class="sub">Who broke this number, at which write, was it repaired at field level, and can you prove it later.</div>
  </div>
  <div class="chips">
    <span class="chip">gateway mode <b>${esc(config.writes)}</b></span>
    <span class="chip">ledger rows <b>${int(mid.ledger.length)}</b></span>
    <span class="chip ${passCount === ruleCount ? 'ok' : 'warn'}">rules <b>${int(
      passCount
    )}/${int(ruleCount)}</b></span>
    <span class="chip ${openAlerts.length ? 'warn' : 'ok'}">open alerts <b>${int(
      openAlerts.length
    )}</b></span>
    <span class="chip ${chainOk ? 'ok' : 'fail'}">chain <b>${
      chainOk ? 'intact' : 'broken'
    }</b></span>
    <span class="chip">schema <b>v${int(mid.schemaVersion)}</b></span>
  </div>
  <div class="renderline">rendered <span class="mono">${esc(
    renderedAt
  )}</span> from <span class="mono">${esc(
    relMid
  )}</span> · static snapshot, not live · local clock <span id="clock" class="mono">--:--:--</span></div>
</header>`;

  const tiles = `
<section class="tiles">
  <div class="tile"><div class="k">total gateway writes</div><div class="v">${int(
    mid.ledger.length
  )}</div><div class="s">ledger rows at mid-incident</div></div>
  <div class="tile"><div class="k">active agents</div><div class="v">${int(
    activeAgents
  )}</div><div class="s">${int(mid.agents.length)} total agents</div></div>
  <div class="tile"><div class="k">invariants passing</div><div class="v">${int(
    passCount
  )}/${int(ruleCount)}</div><div class="s">${int(
    ruleCount - passCount
  )} failing at this snapshot</div></div>
  <div class="tile"><div class="k">open alerts</div><div class="v">${int(
    openAlerts.length
  )}</div><div class="s">${esc(
    openAlerts.map((alert) => alert.id).join(', ') || 'none'
  )}</div></div>
  <div class="tile"><div class="k">quarantined agents</div><div class="v">${int(
    quarantined
  )}</div><div class="s">${quarantined ? 'writes rejected' : 'none'}</div></div>
  <div class="tile" title="${esc(mid.head?.hash ?? '')}"><div class="k">chain head</div><div class="v mono">${esc(
    shortHash(mid.head?.hash)
  )}</div><div class="s mono">seq ${int(mid.head?.seq ?? 0)}</div></div>
</section>`;

  const band1 = `
<section class="band">
  <div class="band-head">
    <h2>1 · Gateway write stream</h2>
    <div class="band-note">${int(mid.ledger.length)} rows in the snapshot · ${int(
      mid.ledger.filter((row) => ledgerStatus(row) === 'FAIL').length
    )} fault row(s) · ${int(
      mid.ledger.filter((row) => ledgerStatus(row) === 'REPAIR').length
    )} repair row(s)</div>
  </div>
  <div class="window-label">${esc(windowLabel)}</div>
  <table class="grid ledger">
    <thead><tr><th class="num">seq</th><th>actor</th><th>entity</th><th>field</th><th>old</th><th>new</th><th>source_doc</th><th>status</th></tr></thead>
    <tbody>${ledgerRowsHtml}</tbody>
  </table>
  ${
    hiddenLedger > 0
      ? `<div class="hidden-note">${int(
          hiddenLedger
        )} row(s) hidden; showing the first ${int(
          shownLedger.length
        )} of ${int(mid.ledger.length)}.</div>`
      : ''
  }
</section>`;

  const band2 = `
<section class="band">
  <div class="band-head"><h2>2 · World + ledger state</h2><div class="band-note">mid-incident snapshot · broken invoice ${esc(
    focus.entity
  )} tinted amber</div></div>
  <div class="cols">
    <div class="col">
      <h3>invoices</h3>
      <table class="grid">
        <thead><tr><th>id</th><th>po_id</th><th class="num">qty</th><th class="num">unit_price</th><th class="num">discount</th><th class="num">net</th><th class="num">tax</th><th class="num">payable</th><th>status</th></tr></thead>
        <tbody>${invoiceRowsHtml}</tbody>
      </table>
      <h3>payments</h3>
      <table class="grid">
        <thead><tr><th>id</th><th>invoice_id</th><th class="num">amount</th><th>direction</th><th>paid_at</th></tr></thead>
        <tbody>${paymentRowsHtml}</tbody>
      </table>
    </div>
    <div class="col">
      <h3>append-only ledger</h3>
      <dl class="kv">
        <dt>row count</dt><dd>${int(mid.ledger.length)}</dd>
        <dt>head seq</dt><dd>${int(mid.head?.seq ?? 0)}</dd>
        <dt>head hash</dt><dd>${esc(mid.head?.hash ?? zeroHash)}</dd>
        <dt>row 1 prev_hash</dt><dd>${esc(
          firstPrev
        )} <span class="${prevZeroOk ? 'ok' : 'fail'}">${
          prevZeroOk ? 'all zeros' : 'not zeros'
        }</span></dd>
      </dl>
      <h3>evidence · ${esc(focus.entity)}.${esc(focus.field)}</h3>
      <table class="grid">
        <thead><tr><th>role</th><th class="num">seq</th><th>actor</th><th>old</th><th>new</th><th>source_doc</th></tr></thead>
        <tbody>
          ${evidenceRow('first write', firstWrite)}
          ${evidenceRow('bad write', badWrite)}
          ${evidenceRow('repair write', repairWrite)}
        </tbody>
      </table>
    </div>
  </div>
</section>`;

  const band3 = `
<section class="band">
  <div class="band-head"><h2>3 · Forensics + invariants</h2><div class="band-note">evaluated against ${esc(
    focus.entity
  )} at the mid-incident snapshot</div></div>
  <div class="cols">
    <div class="col">
      <h3>seven invariants</h3>
      <table class="grid rules">
        <thead><tr><th>rule</th><th>state</th><th>detail</th></tr></thead>
        <tbody>${ruleRowsHtml}</tbody>
      </table>
    </div>
    <div class="col">
      <h3>attribution · open alerts</h3>
      <table class="grid">
        <thead><tr><th>alert</th><th>agent</th><th class="num">first_bad_seq</th><th class="num">confidence</th><th>why</th></tr></thead>
        <tbody>${attributionRowsHtml}</tbody>
      </table>
      <h3>causal chain</h3>
      <div class="chain">${chainSteps.join('')}</div>
      <p class="sentence">${esc(taxSentence)}</p>
    </div>
  </div>
</section>`;

  const band4 = `
<section class="band">
  <div class="band-head"><h2>4 · What the repair did + recovery modes</h2><div class="band-note">repair return: preserved ${int(
    repairResult.preserved
  )} / recomputed ${int(repairResult.recomputed)} / repaired ${int(
    repairResult.repaired
  )} / lost ${int(repairResult.lost)}</div></div>
  <h3>what the repair did · ${int(repairWrites.length)} write(s)</h3>
  <table class="grid">
    <thead><tr><th class="num">seq</th><th>actor</th><th>entity.field</th><th>old</th><th>new</th><th>status</th></tr></thead>
    <tbody>${repairWriteRowsHtml}</tbody>
  </table>
  <h3>recovery modes</h3>
  <table class="grid recovery">
    <thead><tr><th>mode</th><th>what survives</th><th>loss / residual</th><th>source</th></tr></thead>
    <tbody>
      <tr><td>snapshot restore</td><td>only writes up to the checkpoint</td><td class="fail">lost ${int(
        repairResult.snapshot_would_lose
      )} write(s)</td><td class="mono">repair.snapshot_would_lose</td></tr>
      <tr><td>field repair</td><td>every unrelated write; dependent fields replayed</td><td class="ok">lost ${int(
        repairResult.lost
      )}</td><td class="mono">repair.lost</td></tr>
      <tr><td>freeze-only</td><td>ledger untouched; no field corrected</td><td class="warn">${esc(
        freezeText
      )}</td><td class="mono">payment.amount − invoice.payable</td></tr>
      <tr><td>nothing possible</td><td>the payment has already left</td><td class="fail">${esc(
        nothingText
      )}</td><td class="mono">payments row</td></tr>
    </tbody>
  </table>
</section>`;

  const band5 = `
<section class="band">
  <div class="band-head"><h2>5 · Receipt + what is still wrong + MCP surface</h2><div class="band-note">post-repair snapshot · ${int(
    post.ledger.length
  )} ledger rows</div></div>
  <div class="cols">
    <div class="col">
      <h3>receipt</h3>
      <dl class="kv">
        <dt>receipt id</dt><dd>${esc(repairResult.receipt_id ?? '—')}</dd>
        <dt>from → to seq</dt><dd>${
          receiptFrom === null
            ? '—'
            : `${int(receiptFrom)} → ${int(receiptTo)}`
        }</dd>
        <dt>rows verified</dt><dd>${int(receiptRows)}</dd>
        <dt>verified</dt><dd><span class="${
          receiptOk ? 'ok' : 'fail'
        }">${receiptOk ? 'true' : 'false'}</span></dd>
        <dt>alerts after repair</dt><dd><span class="${
          postOpenAlerts === 0 ? 'ok' : 'fail'
        }">${int(postOpenAlerts)} open</span> / ${int(
          post.alerts.length
        )} total</dd>
        <dt>head hash</dt><dd>${esc(receiptHead)}</dd>
      </dl>
      <h3>still wrong after repair</h3>
      <ul class="issues">${issues.join('')}</ul>
    </div>
    <div class="col">
      <h3>MCP tools · write auth <span class="mono">${esc(
        config.writes
      )}</span></h3>
      <table class="grid tools">
        <thead><tr><th>name</th><th>read/write</th><th>destructive</th><th>auth</th></tr></thead>
        <tbody>${toolRowsHtml}</tbody>
      </table>
    </div>
  </div>
</section>`;

  const footer = `
<footer>
  <div>single gateway write path · token-resolved actors · zero LLM in the loop</div>
  <div class="mono">regenerate: node session-3/render-proof.mjs</div>
  <div class="muted">Static proof rendered from ${esc(
    relMid
  )} and ${esc(
    relPost
  )}. The mid-incident chain is deterministic across runs; the post-repair receipt head is recomputed on every run and is expected to differ. Alerts are closed by the repair; the payment row is never rewritten.</div>
</footer>`;

  const style = `
:root {
  --bg: #f6f7f9;
  --panel: #ffffff;
  --ink: #16181d;
  --muted: #5b6270;
  --line: #d8dce2;
  --line-strong: #c3c9d2;
  --green: #167a3a;
  --green-bg: #eaf6ee;
  --red: #b42318;
  --red-bg: #fdecea;
  --amber: #9a5b00;
  --amber-bg: #fff4dc;
  --blue: #1d4ed8;
  --blue-bg: #eef3ff;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--bg); color: var(--ink); font: 12px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; }
body { padding: 18px 20px 40px; }
.wrap { max-width: 1280px; margin: 0 auto; }
.mono { font-family: var(--mono); }
.muted { color: var(--muted); }
.ok { color: var(--green); }
.warn { color: var(--amber); }
.fail { color: var(--red); }
.info { color: var(--blue); }
.masthead { background: var(--panel); border: 1px solid var(--line); border-radius: 6px; padding: 14px 16px; margin-bottom: 12px; }
.brand { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; }
.logo { font-size: 22px; font-weight: 700; letter-spacing: -0.02em; }
.sub { color: var(--muted); }
.chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.chip { border: 1px solid var(--line); border-radius: 4px; padding: 3px 7px; background: #fbfcfd; color: var(--muted); }
.chip b { color: var(--ink); font-family: var(--mono); font-weight: 600; }
.chip.ok { border-color: #b7dfc2; background: var(--green-bg); color: var(--green); }
.chip.warn { border-color: #f0d29a; background: var(--amber-bg); color: var(--amber); }
.chip.fail { border-color: #f3b8b2; background: var(--red-bg); color: var(--red); }
.renderline { margin-top: 8px; color: var(--muted); font-size: 11px; }
.tiles { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 8px; margin-bottom: 12px; }
.tile { background: var(--panel); border: 1px solid var(--line); border-radius: 5px; padding: 9px 10px; min-height: 64px; }
.tile .k { color: var(--muted); font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; }
.tile .v { font-size: 20px; font-family: var(--mono); font-weight: 600; margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tile .s { color: var(--muted); font-size: 11px; margin-top: 2px; }
.band { background: var(--panel); border: 1px solid var(--line); border-radius: 6px; padding: 12px 14px; margin-bottom: 12px; }
.band h2 { font-size: 13px; margin: 0 0 8px; text-transform: uppercase; letter-spacing: 0.06em; }
.band h3 { font-size: 12px; margin: 12px 0 6px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
.band-head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; flex-wrap: wrap; }
.band-note { color: var(--muted); font-size: 11px; }
.window-label { border-left: 3px solid var(--blue); padding: 2px 0 2px 8px; margin: 0 0 6px; color: var(--blue); font-size: 11px; }
.hidden-note { margin-top: 6px; color: var(--muted); font-size: 11px; }
table.grid { width: 100%; border-collapse: collapse; font-size: 12px; }
table.grid th { text-align: left; font-weight: 600; color: var(--muted); background: #f8f9fb; border-bottom: 1px solid var(--line-strong); padding: 5px 7px; white-space: nowrap; }
table.grid td { border-bottom: 1px solid var(--line); padding: 4px 7px; vertical-align: top; }
table.grid tbody tr { height: 30px; }
table.grid tbody tr:hover td { background: #f2f5fa; }
table.grid tbody tr.js-hover td { background: #eaf0fa; }
table.grid td.num, table.grid th.num { text-align: right; font-family: var(--mono); }
table.grid tr.win td:first-child { border-left: 3px solid var(--blue); }
table.grid tr.win td { background: #fbfdff; }
table.grid tr.win:hover td { background: #eef4ff; }
table.grid tr.broken td { background: var(--amber-bg); }
table.grid tr.broken td:first-child { border-left: 3px solid var(--amber); }
table.grid tr.broken:hover td { background: #ffedc2; }
.pill { display: inline-block; border: 1px solid currentColor; border-radius: 3px; padding: 0 4px; font-size: 10px; line-height: 16px; font-family: var(--mono); font-weight: 600; }
.pill.pass { color: var(--green); background: var(--green-bg); }
.pill.fail { color: var(--red); background: var(--red-bg); }
.pill.repair { color: var(--amber); background: var(--amber-bg); }
.cols { display: grid; grid-template-columns: 1.15fr 0.85fr; gap: 16px; }
dl.kv { display: grid; grid-template-columns: max-content 1fr; gap: 3px 10px; margin: 0; font-size: 12px; }
dl.kv dt { color: var(--muted); }
dl.kv dd { margin: 0; font-family: var(--mono); word-break: break-all; }
.chain { display: flex; flex-wrap: wrap; align-items: stretch; gap: 0; margin: 4px 0 8px; }
.step { border: 1px solid var(--line); border-radius: 4px; padding: 6px 8px; min-width: 120px; background: #fbfcfd; }
.step + .step { margin-left: 14px; position: relative; }
.step + .step::before { content: "→"; position: absolute; left: -13px; top: 50%; transform: translateY(-50%); color: var(--muted); }
.step .s1 { font-family: var(--mono); font-size: 10px; color: var(--muted); }
.step .s2 { font-family: var(--mono); font-weight: 600; }
.step .s3 { font-size: 11px; }
.step.fail { border-color: #f3b8b2; background: var(--red-bg); }
.step.pass { border-color: #b7dfc2; background: var(--green-bg); }
.step.warn { border-color: #f0d29a; background: var(--amber-bg); }
.sentence { margin: 6px 0 0; color: var(--muted); }
ul.issues { margin: 0; padding-left: 16px; }
ul.issues li { margin: 3px 0; }
footer { max-width: 1280px; margin: 0 auto; border-top: 1px solid var(--line); padding-top: 10px; color: var(--muted); font-size: 11px; display: flex; flex-direction: column; gap: 3px; }
@media (max-width: 980px) {
  .cols { grid-template-columns: 1fr; }
  .tiles { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
`;

  const script = `
(function () {
  var clock = document.getElementById('clock');
  function tick() {
    if (!clock) return;
    clock.textContent = new Date().toLocaleTimeString([], { hour12: false });
  }
  tick();
  setInterval(tick, 1000);
  var rows = document.querySelectorAll('table.grid tbody tr');
  for (var i = 0; i < rows.length; i += 1) {
    rows[i].addEventListener('mouseenter', function () {
      this.classList.add('js-hover');
    });
    rows[i].addEventListener('mouseleave', function () {
      this.classList.remove('js-hover');
    });
  }
})();
`;

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rewind · operational proof</title>
<style>${style}</style>
</head>
<body>
<div class="wrap">
${header}
${tiles}
${band1}
${band2}
${band3}
${band4}
${band5}
${footer}
</div>
<script>${script}</script>
</body>
</html>
`;

  writeFileSync(htmlPath, html, 'utf8');

  // 5. HONEST RUN REPORT ----------------------------------------------------
  const size = statSync(htmlPath).size;
  console.log(`mid  : ${mid.ledger.length} ledger rows, ${openAlerts.length} open alerts`);
  console.log(
    `post : ${post.ledger.length} ledger rows, ${repairResult.preserved}/${repairResult.recomputed}/${repairResult.repaired}/${repairResult.lost} preserved/recomputed/repaired/lost`
  );
  console.log(
    `receipt: ${repairResult.receipt_id} rows=${receiptVerify.rows} verified=${receiptVerify.ok}`
  );
  console.log(`head mid : ${mid.head?.hash ?? '(none)'}`);
  console.log(`head post: ${post.head?.hash ?? '(none)'}`);
  console.log(`wrote ${rel(htmlPath)} (${size} bytes)`);
}

main().catch((error) => {
  console.error(`render-proof: ${error.message}`);
  console.error(error.stack);
  process.exit(1);
});
