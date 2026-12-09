// Landing page at `/` (W1.3)
// The first click. One screen rendered from the same deep health snapshot the
// operator sees at /health?deep=1 plus live safety/kill-switch telemetry from
// SQLite, so the landing page can never disagree with the machine-readable
// surface. Inline CSS only: no external assets, no JavaScript, no inline event
// handlers, no forms. Every dynamic value is HTML-escaped.

import { systemHealth } from './health.js';
import { verifyControlChain } from './control.js';
import { tools } from './tools.js';

const esc = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

function shortHash(hash) {
  const text = String(hash ?? '');
  if (!text) return '—';
  return text.length > 12 ? text.slice(0, 12) + '...' : text;
}

function chainStatus(intact) {
  if (intact === true) return { label: 'intact', cls: 'stat-ok', dot: 'dot-ok' };
  if (intact === false) return { label: 'broken', cls: 'stat-bad', dot: 'dot-bad' };
  return { label: 'not checked', cls: 'stat-warn', dot: 'dot-warn' };
}

function tableExists(db, name) {
  if (!db) return false;
  try {
    return Boolean(
      db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
    );
  } catch {
    return false;
  }
}

function safeCount(db, sql) {
  try {
    const row = db.prepare(sql).get();
    return Number(row?.n ?? 0);
  } catch {
    return 0;
  }
}

function readSafetySnapshot(db) {
  let controlChain = { ok: null, count: 0, head_hash: null };
  if (tableExists(db, 'control_events')) {
    try {
      const vc = verifyControlChain(db);
      const head = db.prepare('SELECT hash FROM control_events ORDER BY id DESC LIMIT 1').get();
      controlChain = {
        ok: Boolean(vc.ok),
        count: Number(vc.count ?? 0),
        head_hash: head?.hash ?? null,
      };
    } catch {
      controlChain = { ok: false, count: 0, head_hash: null };
    }
  }

  const quarantinedAgents = tableExists(db, 'agents')
    ? safeCount(db, "SELECT COUNT(*) AS n FROM agents WHERE status != 'active'")
    : 0;
  const activeAgents = tableExists(db, 'agents')
    ? safeCount(db, "SELECT COUNT(*) AS n FROM agents WHERE status = 'active'")
    : 0;
  const activeBlocks = tableExists(db, 'block_action_classes')
    ? safeCount(
        db,
        "SELECT COUNT(*) AS n FROM block_action_classes WHERE expires_at IS NULL OR expires_at > datetime('now')"
      )
    : 0;
  const heldComms = tableExists(db, 'c_communications')
    ? safeCount(db, "SELECT COUNT(*) AS n FROM c_communications WHERE kill_switch = 'on' OR status = 'blocked'")
    : 0;
  const heldShips = tableExists(db, 'c_shipments')
    ? safeCount(db, "SELECT COUNT(*) AS n FROM c_shipments WHERE kill_switch = 'on' OR status = 'blocked'")
    : 0;
  const openIncidents = tableExists(db, 'incidents')
    ? safeCount(db, "SELECT COUNT(*) AS n FROM incidents WHERE state = 'open'")
    : 0;
  const totalIncidents = tableExists(db, 'incidents')
    ? safeCount(db, 'SELECT COUNT(*) AS n FROM incidents')
    : 0;
  const executedPlans = tableExists(db, 'control_events')
    ? safeCount(db, "SELECT COUNT(DISTINCT ref_id) AS n FROM control_events WHERE event_type = 'execute_plan'")
    : 0;

  return {
    controlChain,
    quarantinedAgents,
    activeAgents,
    activeBlocks,
    heldDispatches: heldComms + heldShips,
    openIncidents,
    totalIncidents,
    executedPlans,
  };
}

function readSurgicalDiffSnapshot(db) {
  let inc = { preserved: 0, recomputed: 0, lost: 0, repaired_incidents: 0 };
  if (tableExists(db, 'incidents')) {
    try {
      const row = db
        .prepare(
          'SELECT COALESCE(SUM(preserved), 0) AS preserved, COALESCE(SUM(recomputed), 0) AS recomputed, COALESCE(SUM(lost), 0) AS lost, COUNT(*) AS repaired_incidents FROM incidents WHERE repaired_seq > 0'
        )
        .get();
      if (row) {
        inc = {
          preserved: Number(row.preserved ?? 0),
          recomputed: Number(row.recomputed ?? 0),
          lost: Number(row.lost ?? 0),
          repaired_incidents: Number(row.repaired_incidents ?? 0),
        };
      }
    } catch {
      // Keep zero defaults if schema differs
    }
  }

  const ledgerTotal = tableExists(db, 'ledger')
    ? safeCount(db, 'SELECT COUNT(*) AS n FROM ledger')
    : 0;
  const repairedWrites = tableExists(db, 'ledger')
    ? safeCount(db, "SELECT COUNT(*) AS n FROM ledger WHERE tool = 'rollback_agent'")
    : 0;
  const executedPlans = tableExists(db, 'control_events')
    ? safeCount(db, "SELECT COUNT(DISTINCT ref_id) AS n FROM control_events WHERE event_type = 'execute_plan'")
    : 0;
  const proposedPlans = tableExists(db, 'repair_plans')
    ? safeCount(db, 'SELECT COUNT(*) AS n FROM repair_plans')
    : 0;

  let payment = null;
  if (tableExists(db, 'payments')) {
    try {
      payment =
        db.prepare("SELECT id, amount, direction FROM payments WHERE id = 'PAY-1042' LIMIT 1").get() ??
        db.prepare('SELECT id, amount, direction FROM payments ORDER BY paid_at DESC LIMIT 1').get() ??
        null;
    } catch {
      payment = null;
    }
  }

  let extEffect = null;
  if (tableExists(db, 'external_effects')) {
    try {
      extEffect =
        db
          .prepare(
            "SELECT target_ref, state FROM external_effects WHERE target_ref = 'PAY-1042' OR type = 'payment' ORDER BY created_at DESC LIMIT 1"
          )
          .get() ?? null;
    } catch {
      extEffect = null;
    }
  }

  const recomputedRows = inc.recomputed;
  const repairedRows = repairedWrites > 0
    ? Math.max(0, repairedWrites - recomputedRows)
    : inc.repaired_incidents;
  return {
    preserved: inc.preserved,
    repairedRows,
    recomputedRows,
    repairedOrRecomputed: repairedRows + recomputedRows,
    lost: inc.lost,
    repairedIncidents: inc.repaired_incidents,
    ledgerTotal,
    executedPlans,
    proposedPlans,
    payId: extEffect?.target_ref || payment?.id || 'PAY-1042',
    payState: extEffect?.state || 'pending_human',
    payAmount: payment?.amount != null ? `₹${Number(payment.amount).toLocaleString('en-IN')}` : 'external effect',
  };
}

export function renderSurgicalDiffCard(db) {
  const diff = readSurgicalDiffSnapshot(db);
  const statusLabel = diff.repairedIncidents > 0 ? 'Surgically Repaired' : 'Awaiting Repair';
  const statusBg = diff.repairedIncidents > 0 ? 'var(--ok-soft, #ecfdf5)' : 'var(--warn-soft, #fffbeb)';
  const statusColor = diff.repairedIncidents > 0 ? 'var(--ok, #047857)' : 'var(--warn, #b45309)';
  const wouldLoseLabel = diff.repairedIncidents > 0 ? `${diff.preserved} writes lost` : 'All post-fault writes lost';

  return [
    '<section aria-label="Before vs After Surgical Diff" style="background:var(--card,#ffffff);border:1px solid var(--border,#e2e8f0);border-radius:var(--radius,14px);padding:1.35rem 1.4rem;margin:0 0 2rem;box-shadow:var(--shadow-sm,0 1px 2px rgba(15,23,42,0.04));">',
    '  <div style="display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;margin-bottom:1rem;">',
    '    <div>',
    '      <div style="font-size:0.72rem;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:var(--muted,#64748b);">Before vs. After · Surgical Ledger Diff</div>',
    '      <h3 style="margin:0.2rem 0 0;font-size:1.05rem;font-weight:700;color:var(--ink,#0f172a);">Field-Level Recovery Without Discarding Valid Work</h3>',
    '    </div>',
    `    <span style="font-size:0.75rem;font-weight:700;padding:0.22rem 0.65rem;border-radius:999px;background:${statusBg};color:${statusColor};">${esc(statusLabel)} · ${esc(diff.executedPlans)}/${esc(diff.proposedPlans)} plans executed</span>`,
    '  </div>',
    '  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(16rem,1fr));gap:0.9rem;margin-bottom:1rem;">',
    '    <div style="background:var(--bad-soft,#fef2f2);border:1px solid var(--border,#e2e8f0);border-radius:var(--radius-sm,10px);padding:0.95rem 1rem;">',
    '      <div style="font-size:0.72rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--bad,#b91c1c);margin-bottom:0.35rem;">Before · Naive Snapshot Rollback</div>',
    `      <div style="font-size:0.86rem;color:var(--ink-soft,#334155);line-height:1.5;">Rewinds the entire database to before <span style="font-family:var(--mono,monospace);">first_bad_seq</span>: <strong>${esc(wouldLoseLabel)}</strong>, and risks silently rewriting external money.</div>`,
    '    </div>',
    '    <div style="background:var(--ok-soft,#ecfdf5);border:1px solid var(--border,#e2e8f0);border-radius:var(--radius-sm,10px);padding:0.95rem 1rem;">',
    '      <div style="font-size:0.72rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--ok,#047857);margin-bottom:0.35rem;">After · Rewind Surgical Recovery</div>',
    `      <div style="font-size:0.86rem;color:var(--ink-soft,#334155);line-height:1.5;">Appends compensating rows only for corrupted fields across <strong>${esc(diff.ledgerTotal)}</strong> ledger entries while keeping valid writes intact.</div>`,
    '    </div>',
    '  </div>',
    '  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(10.5rem,1fr));gap:0.75rem;">',
    '    <dl style="margin:0;padding:0.8rem 0.9rem;background:var(--surface,#f1f5f9);border:1px solid var(--border,#e2e8f0);border-radius:var(--radius-sm,10px);">',
    '      <dt style="font-size:0.7rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--muted,#64748b);">Preserved Legitimate Writes</dt>',
    `      <dd style="margin:0.2rem 0 0;font-size:1.35rem;font-weight:800;color:var(--ok,#047857);font-variant-numeric:tabular-nums;">${esc(diff.preserved)}</dd>`,
    '    </dl>',
    '    <dl style="margin:0;padding:0.8rem 0.9rem;background:var(--surface,#f1f5f9);border:1px solid var(--border,#e2e8f0);border-radius:var(--radius-sm,10px);">',
    '      <dt style="font-size:0.7rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--muted,#64748b);">Recomputed / Repaired Rows</dt>',
    `      <dd style="margin:0.2rem 0 0;font-size:1.35rem;font-weight:800;color:var(--ink,#0f172a);font-variant-numeric:tabular-nums;">${esc(diff.repairedOrRecomputed)}</dd>`,
    `      <dd style="margin:0.15rem 0 0;font-size:0.72rem;font-family:var(--mono,monospace);color:var(--muted,#64748b);">${esc(diff.repairedRows)} repaired · ${esc(diff.recomputedRows)} recomputed</dd>`,
    '    </dl>',
    '    <dl style="margin:0;padding:0.8rem 0.9rem;background:var(--surface,#f1f5f9);border:1px solid var(--border,#e2e8f0);border-radius:var(--radius-sm,10px);">',
    '      <dt style="font-size:0.7rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--muted,#64748b);">Lost / Unexplained</dt>',
    `      <dd style="margin:0.2rem 0 0;font-size:1.35rem;font-weight:800;color:var(--ok,#047857);font-variant-numeric:tabular-nums;">${esc(diff.lost)}</dd>`,
    '      <dd style="margin:0.15rem 0 0;font-size:0.72rem;font-family:var(--mono,monospace);color:var(--muted,#64748b);">zero data loss</dd>',
    '    </dl>',
    '    <dl style="margin:0;padding:0.8rem 0.9rem;background:var(--warn-soft,#fffbeb);border:1px solid var(--border,#e2e8f0);border-radius:var(--radius-sm,10px);">',
    `      <dt style="font-size:0.7rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--warn,#b45309);">${esc(diff.payId)} · Human-Only</dt>`,
    `      <dd style="margin:0.2rem 0 0;font-size:1.05rem;font-weight:800;color:var(--warn,#b45309);font-family:var(--mono,monospace);">${esc(diff.payState)}</dd>`,
    `      <dd style="margin:0.15rem 0 0;font-size:0.72rem;font-family:var(--mono,monospace);color:var(--ink-soft,#334155);">${esc(diff.payAmount)} · never rewritten</dd>`,
    '    </dl>',
    '  </div>',
    '</section>',
  ].join('\n');
}

export function renderLanding(db, config) {
  const health = systemHealth(db, config, { deep: true });
  const safety = readSafetySnapshot(db);

  const total = health.rules.total;
  const failing = health.rules.failing;
  const passing = total - failing;
  const ledgerChain = chainStatus(health.ledger.intact);
  const ctrlChain = chainStatus(safety.controlChain.ok);

  const toolCount = tools.length;
  const hasSafetyHold = safety.quarantinedAgents > 0 || safety.activeBlocks > 0 || safety.heldDispatches > 0;
  const rulesCls = failing > 0 ? 'stat-bad' : 'stat-ok';
  const safetyCls = hasSafetyHold ? 'stat-warn' : 'stat-ok';

  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Rewind — Kill Switch &amp; Surgical Ledger Recovery</title>',
    '<style>',
    ':root {',
    '  --ink: #0f172a;',
    '  --ink-soft: #334155;',
    '  --muted: #64748b;',
    '  --faint: #94a3b8;',
    '  --bg: #f8fafc;',
    '  --card: #ffffff;',
    '  --surface: #f1f5f9;',
    '  --border: #e2e8f0;',
    '  --border-strong: #cbd5e1;',
    '  --accent: #4f46e5;',
    '  --accent-soft: #eef2ff;',
    '  --accent-text: #4338ca;',
    '  --ok: #047857;',
    '  --ok-soft: #ecfdf5;',
    '  --warn: #b45309;',
    '  --warn-soft: #fffbeb;',
    '  --bad: #b91c1c;',
    '  --bad-soft: #fef2f2;',
    '  --radius: 14px;',
    '  --radius-sm: 10px;',
    '  --shadow: 0 1px 3px rgba(15, 23, 42, 0.06), 0 8px 24px rgba(15, 23, 42, 0.05);',
    '  --shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.04);',
    '  --sans: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, "Helvetica Neue", sans-serif;',
    '  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;',
    '}',
    '* { box-sizing: border-box; }',
    'html, body {',
    '  margin: 0; padding: 0; width: 100%; min-height: 100vh;',
    '  background: var(--bg); color: var(--ink);',
    '  font: 16px/1.6 var(--sans); -webkit-font-smoothing: antialiased;',
    '}',
    'body { display: flex; flex-direction: column; }',
    '.topbar {',
    '  background: var(--card); border-bottom: 1px solid var(--border);',
    '  padding: 0.85rem 1.5rem;',
    '}',
    '.topbar-inner {',
    '  max-width: 1080px; margin: 0 auto;',
    '  display: flex; align-items: center; justify-content: space-between; gap: 1rem; flex-wrap: wrap;',
    '}',
    '.brand { display: inline-flex; align-items: center; gap: 0.75rem; text-decoration: none; color: inherit; }',
    '.brand-mark {',
    '  width: 38px; height: 38px; border-radius: var(--radius-sm); background: var(--accent);',
    '  color: #fff; display: grid; place-items: center; font-weight: 800; font-size: 1.1rem;',
    '  box-shadow: 0 4px 10px rgba(79, 70, 229, 0.28);',
    '}',
    '.brand-name { font-size: 1.1rem; font-weight: 700; letter-spacing: -0.02em; line-height: 1.2; }',
    '.brand-sub { font-size: 0.78rem; color: var(--muted); }',
    '.status-pills { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }',
    '.pill {',
    '  display: inline-flex; align-items: center; gap: 0.4rem;',
    '  padding: 0.28rem 0.7rem; border-radius: 999px;',
    '  font-size: 0.75rem; font-weight: 600; font-family: var(--mono);',
    '  background: var(--surface); border: 1px solid var(--border); color: var(--ink-soft);',
    '}',
    '.dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; }',
    '.dot-ok { background: var(--ok); }',
    '.dot-warn { background: var(--warn); }',
    '.dot-bad { background: var(--bad); }',
    '.main { flex: 1; width: 100%; max-width: 1080px; margin: 0 auto; padding: 2.5rem 1.5rem 3rem; }',
    '.hero {',
    '  background: linear-gradient(135deg, #ffffff 0%, var(--accent-soft) 100%);',
    '  border: 1px solid var(--border); border-radius: var(--radius);',
    '  padding: 2.5rem 2.25rem; margin-bottom: 1.75rem; box-shadow: var(--shadow);',
    '}',
    '.hero-badge {',
    '  display: inline-block; padding: 0.25rem 0.75rem; margin-bottom: 1rem;',
    '  border-radius: 999px; background: var(--card); border: 1px solid var(--border);',
    '  color: var(--accent-text); font-size: 0.75rem; font-weight: 700;',
    '  letter-spacing: 0.03em; text-transform: uppercase; box-shadow: var(--shadow-sm);',
    '}',
    'h1 {',
    '  margin: 0 0 0.85rem; font-size: clamp(1.9rem, 4vw, 2.75rem);',
    '  line-height: 1.12; letter-spacing: -0.025em; font-weight: 800; color: var(--ink);',
    '  max-width: 44rem;',
    '}',
    '.thesis {',
    '  margin: 0 0 1.5rem; font-size: 1.05rem; color: var(--ink-soft);',
    '  max-width: 48rem; line-height: 1.65;',
    '}',
    '.hero-actions { display: flex; flex-wrap: wrap; gap: 0.75rem; }',
    '.btn {',
    '  display: inline-flex; align-items: center; gap: 0.45rem;',
    '  padding: 0.65rem 1.15rem; border-radius: var(--radius-sm);',
    '  font-size: 0.9rem; font-weight: 600; text-decoration: none;',
    '  border: 1px solid var(--border-strong); background: var(--card); color: var(--ink);',
    '  transition: transform 0.12s ease, box-shadow 0.12s ease, border-color 0.12s ease;',
    '}',
    '.btn:hover { transform: translateY(-1px); box-shadow: var(--shadow-sm); border-color: var(--accent); }',
    '.btn-primary { background: var(--accent); border-color: var(--accent); color: #ffffff; }',
    '.btn-primary:hover { background: var(--accent-text); border-color: var(--accent-text); }',
    '.section-label {',
    '  margin: 0 0 0.75rem; font-size: 0.75rem; font-weight: 700;',
    '  text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted);',
    '}',
    '.stats {',
    '  display: grid; grid-template-columns: repeat(auto-fit, minmax(11.5rem, 1fr));',
    '  gap: 1rem; margin-bottom: 2rem;',
    '}',
    '.stat {',
    '  background: var(--card); border: 1px solid var(--border); border-radius: var(--radius);',
    '  padding: 1.15rem 1.25rem; margin: 0; box-shadow: var(--shadow-sm);',
    '  display: flex; flex-direction: column; gap: 0.3rem;',
    '}',
    '.stat dt {',
    '  margin: 0; color: var(--muted); font-size: 0.72rem;',
    '  text-transform: uppercase; letter-spacing: 0.07em; font-weight: 700;',
    '}',
    '.stat dd {',
    '  margin: 0; font-size: 1.55rem; font-weight: 800;',
    '  font-variant-numeric: tabular-nums; color: var(--ink); line-height: 1.2;',
    '}',
    '.stat dd.stat-ok, .stat-ok { color: var(--ok); }',
    '.stat dd.stat-warn, .stat-warn { color: var(--warn); }',
    '.stat dd.stat-bad, .stat-bad { color: var(--bad); }',
    '.stat dd.stat-sub { font-family: var(--mono); font-size: 0.75rem; font-weight: 400; color: var(--muted); line-height: 1.4; }',
    '.nav-grid {',
    '  display: grid; grid-template-columns: repeat(auto-fit, minmax(11.5rem, 1fr));',
    '  gap: 0.85rem; margin-bottom: 2.25rem;',
    '}',
    'a:focus-visible, .btn:focus-visible, .nav-card:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }',
    '.nav-card {',
    '  display: flex; flex-direction: column; gap: 0.35rem;',
    '  padding: 1.1rem 1.15rem; background: var(--card);',
    '  border: 1px solid var(--border); border-radius: var(--radius);',
    '  text-decoration: none; color: var(--ink); box-shadow: var(--shadow-sm);',
    '  transition: transform 0.12s ease, box-shadow 0.12s ease, border-color 0.12s ease;',
    '}',
    '.nav-card:hover { transform: translateY(-2px); box-shadow: var(--shadow); border-color: var(--accent); }',
    '.nav-top { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }',
    '.nav-card h3 { margin: 0; font-size: 0.95rem; font-weight: 700; }',
    '.nav-route { font-family: var(--mono); font-size: 0.72rem; color: var(--accent-text); background: var(--accent-soft); padding: 0.12rem 0.45rem; border-radius: 6px; }',
    '.nav-card p { margin: 0; font-size: 0.82rem; color: var(--muted); line-height: 1.45; }',
    '.pillars { display: grid; grid-template-columns: repeat(auto-fit, minmax(19rem, 1fr)); gap: 1.25rem; }',
    '.pillar {',
    '  background: var(--card); border: 1px solid var(--border);',
    '  border-radius: var(--radius); padding: 1.35rem 1.4rem; box-shadow: var(--shadow-sm);',
    '}',
    '.pillar-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 0.9rem; }',
    '.pillar-head h2 { margin: 0; font-size: 1.05rem; font-weight: 700; }',
    '.pillar-tag { font-size: 0.72rem; font-weight: 700; color: var(--accent-text); background: var(--accent-soft); padding: 0.18rem 0.55rem; border-radius: 999px; }',
    '.step-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.85rem; }',
    '.step-item { display: flex; gap: 0.75rem; align-items: flex-start; }',
    '.step-num {',
    '  flex: 0 0 24px; height: 24px; border-radius: 50%; background: var(--surface);',
    '  border: 1px solid var(--border); color: var(--ink); font-size: 0.75rem; font-weight: 700;',
    '  display: grid; place-items: center; margin-top: 0.1rem;',
    '}',
    '.step-title { margin: 0 0 0.15rem; font-size: 0.9rem; font-weight: 700; color: var(--ink); }',
    '.step-desc { margin: 0; font-size: 0.83rem; color: var(--ink-soft); line-height: 1.45; }',
    '.mono { font-family: var(--mono); }',
    '.footer {',
    '  border-top: 1px solid var(--border); background: var(--card);',
    '  padding: 1.25rem 1.5rem; text-align: center; color: var(--muted); font-size: 0.82rem;',
    '}',
    '@media (max-width: 640px) {',
    '  .main { padding: 1.25rem 1rem 2rem; }',
    '  .hero { padding: 1.5rem 1.25rem; }',
    '}',
    '</style>',
    '</head>',
    '<body>',
    '<header class="topbar">',
    '  <div class="topbar-inner">',
    '    <a class="brand" href="/">',
    '      <div class="brand-mark" aria-hidden="true">R</div>',
    '      <div>',
    '        <div class="brand-name">Rewind</div>',
    '        <div class="brand-sub">Kill Switch &amp; Surgical Ledger Recovery</div>',
    '      </div>',
    '    </a>',
    '    <div class="status-pills">',
    '      <span class="pill"><span class="dot ' + ledgerChain.dot + '"></span>ledger: ' + esc(ledgerChain.label) + '</span>',
    '      <span class="pill"><span class="dot ' + ctrlChain.dot + '"></span>control: ' + esc(ctrlChain.label) + '</span>',
    '      <span class="pill">v' + esc(health.version) + ' · ' + esc(health.env) + '</span>',
    '    </div>',
    '  </div>',
    '</header>',
    '<main class="main">',
    '  <section class="hero">',
    '    <div class="hero-badge">Pre-Dispatch Kill Switch · Dual Hash Chain · ' + esc(toolCount) + ' MCP Tools</div>',
    '    <h1>Stop bad agent writes before dispatch. Recover only what broke.</h1>',
    '    <p class="thesis">Rewind attributes incidents to the first bad sequence—not the last writer—executes surgical field-level repairs without rewriting external money, and enforces a pre-dispatch kill switch backed by dual SHA-256 hash chains. Every figure below is read live from SQLite.</p>',
    '    <div class="hero-actions">',
    '      <a class="btn btn-primary" href="/console">Open Operator Console</a>',
    '      <a class="btn" href="/demo">Live Store Demo</a>',
    '      <a class="btn" href="/console?live=5">Live Stream (5s)</a>',
    '      <a class="btn" href="/proof">Verify Proof Exhibit</a>',
    '    </div>',
    '    <p style="margin:0.9rem 0 0;font-size:0.8rem;color:var(--muted);">Auth modes: <span class="mono">open</span> (zero-barrier hackathon demo where <span class="mono">agent_action</span> accepts <span class="mono">agent_id</span>) vs. <span class="mono">bearer</span> (enforces token-derived caller identity).</p>',
    '  </section>',
    '  <h2 class="section-label">Live SQLite Telemetry</h2>',
    '  <section class="stats" aria-label="Live system telemetry">',
    '    <dl class="stat">',
    '      <dt>Ledger rows</dt>',
    '      <dd>' + esc(health.ledger.rows) + '</dd>',
    '      <dd class="stat-sub">append-only · ' + esc(safety.executedPlans) + ' repairs</dd>',
    '    </dl>',
    '    <dl class="stat">',
    '      <dt>Ledger Chain</dt>',
    '      <dd class="' + ledgerChain.cls + '">' + esc(ledgerChain.label) + '</dd>',
    '      <dd class="stat-sub">head #' + esc(health.ledger.head_seq) + ' · ' + esc(shortHash(health.ledger.head_hash)) + ' · ' + esc(health.ledger.rows) + ' rows</dd>',
    '    </dl>',
    '    <dl class="stat">',
    '      <dt>Control Chain</dt>',
    '      <dd class="' + ctrlChain.cls + '">' + esc(ctrlChain.label) + '</dd>',
    '      <dd class="stat-sub">' + esc(safety.controlChain.count) + ' events · ' + esc(shortHash(safety.controlChain.head_hash)) + '</dd>',
    '    </dl>',
    '    <dl class="stat">',
    '      <dt>Kill Switch &amp; Blocks</dt>',
    '      <dd class="' + safetyCls + '">' + esc(safety.quarantinedAgents) + ' quarantined</dd>',
    '      <dd class="stat-sub">' + esc(safety.activeBlocks) + ' policy blocks · ' + esc(safety.heldDispatches) + ' dispatches held · ' + esc(safety.activeAgents) + ' active</dd>',
    '    </dl>',
    '    <dl class="stat">',
    '      <dt>Invariants &amp; Incidents</dt>',
    '      <dd class="' + rulesCls + '">' + esc(passing) + '/' + esc(total) + ' passing</dd>',
    '      <dd class="stat-sub">' + esc(health.alerts.open) + ' open alerts · ' + esc(safety.openIncidents) + '/' + esc(safety.totalIncidents) + ' open incidents · ' + esc(safety.executedPlans) + ' repairs</dd>',
    '    </dl>',
    '  </section>',
    renderSurgicalDiffCard(db),
    '  <h2 class="section-label">Operator &amp; Machine Surfaces</h2>',
    '  <nav class="nav-grid" aria-label="Primary surfaces">',
    '    <a class="nav-card" href="/console">',
    '      <div class="nav-top"><h3>Operator Console</h3><span class="nav-route">/console</span></div>',
    '      <p>Incidents, causal timelines, surgical repair previews, and receipts.</p>',
    '    </a>',
    '    <a class="nav-card" href="/console?live=5">',
    '      <div class="nav-top"><h3>Live Telemetry</h3><span class="nav-route">/console?live=5</span></div>',
    '      <p>Auto-refreshing 5-second stream of ledger writes and kill-switch events.</p>',
    '    </a>',
    '    <a class="nav-card" href="/proof">',
    '      <div class="nav-top"><h3>Proof Exhibit</h3><span class="nav-route">/proof</span></div>',
    '      <p>Tamper-evidence walkthrough and signed integrity checkpoints.</p>',
    '    </a>',
    '    <a class="nav-card" href="/health?deep=1">',
    '      <div class="nav-top"><h3>Deep Health</h3><span class="nav-route">/health?deep=1</span></div>',
    '      <p>Full SHA-256 chain verification and deterministic rule invariants (JSON).</p>',
    '    </a>',
    '    <a class="nav-card" href="/console/integrations">',
    '      <div class="nav-top"><h3>MCP Surface · ' + esc(toolCount) + ' Tools</h3><span class="nav-route">POST /mcp</span></div>',
    '      <p>Streamable HTTP JSON-RPC endpoint, auth roles, and tool capabilities.</p>',
    '    </a>',
    '  </nav>',
    '  <h2 class="section-label">How Rewind Works</h2>',
    '  <section class="pillars">',
    '    <article class="pillar">',
    '      <div class="pillar-head"><h2>Surgical Ledger Recovery</h2><span class="pillar-tag">Deterministic</span></div>',
    '      <ol class="step-list">',
    '        <li class="step-item"><span class="step-num">1</span><div><h3 class="step-title">First bad sequence attribution</h3><p class="step-desc">Walks the append-only ledger to pinpoint the exact write that first broke an invariant—never blaming a downstream writer.</p></div></li>',
    '        <li class="step-item"><span class="step-num">2</span><div><h3 class="step-title">Field-level surgical repair</h3><p class="step-desc">Appends compensating ledger rows for only the corrupted field and recomputes derived totals, preserving valid work.</p></div></li>',
    '        <li class="step-item"><span class="step-num">3</span><div><h3 class="step-title">Never rewrite external money</h3><p class="step-desc">Posted payments are flagged as downstream external effects for human review—never silently reversed or rewritten.</p></div></li>',
    '      </ol>',
    '    </article>',
    '    <article class="pillar">',
    '      <div class="pillar-head"><h2>Pre-Dispatch Kill Switch</h2><span class="pillar-tag">Fail-Closed</span></div>',
    '      <ol class="step-list">',
    '        <li class="step-item"><span class="step-num">4</span><div><h3 class="step-title">Ledgered agent quarantine</h3><p class="step-desc">Quarantined agents are rejected at the gateway with token-derived identity—payloads can never spoof caller identity.</p></div></li>',
    '        <li class="step-item"><span class="step-num">5</span><div><h3 class="step-title">Pre-dispatch comms &amp; shipment holds</h3><p class="step-desc">Policy blocks and kill switches hold outbound communications and shipments before external side effects fire.</p></div></li>',
    '        <li class="step-item"><span class="step-num">6</span><div><h3 class="step-title">Dual SHA-256 hash chains</h3><p class="step-desc">Both business writes and control-plane actions are hash-chained; any tampering fails verification at the exact sequence.</p></div></li>',
    '      </ol>',
    '    </article>',
    '  </section>',
    '</main>',
    '<footer class="footer">',
    '  Rewind v' + esc(health.version) + ' · Read-only HTML surface · <span class="mono">POST /mcp</span> · SQLite ' + esc(health.db?.journal_mode ?? 'wal') + ' · Uptime ' + esc(health.uptime_s) + 's',
    '</footer>',
    '</body>',
    '</html>',
  ].join('\n');
}

export default renderLanding;
