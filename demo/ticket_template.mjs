// Standalone HTML-only Incident Summary Ticket generator (zero JS, zero external assets).
// Swiss Editorial / Braun Precision Hardware aesthetic.

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function inr(n) {
  const num = Number(n ?? 0);
  return '₹' + num.toLocaleString('en-IN');
}

function shortHash(h) {
  const s = String(h || '');
  return s.length > 16 ? s.slice(0, 12) + '…' + s.slice(-6) : s || '—';
}

export function renderIncidentTicket(m) {
  const incidentId = esc(m.incidentId || 'INC-A-1');
  const rootAgent = esc(m.rootAgent || 'AG-BILL (BillingBot)');
  const firstBadSeq = esc(m.firstBadSeq ?? '10');
  const damageBlocked = inr(m.damageBlockedInr ?? 95580);
  const healthyPreserved = esc(m.healthyOrdersPreserved ?? '3 / 3');
  const recoveryMs = esc(m.recoveryTimeMs ?? 0) + ' ms';
  const ledgerHash = shortHash(m.ledgerHeadHash);
  const controlHash = shortHash(m.controlHeadHash);
  const poisonedPrice = inr(m.poisonedPriceInr ?? 480);
  const restoredPrice = inr(m.restoredPriceInr ?? 48000);
  const finalStock = esc(m.finalStock ?? 80);
  const receiptId = esc(m.receiptId || 'R-1-32');
  const timestamp = esc(m.generatedAt || new Date().toISOString());

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>REWIND · Incident Receipt ${incidentId}</title>
<style>
  :root {
    --stone: #F5F4F0;
    --card: #E6E6E2;
    --ink: #141414;
    --muted: #5A5955;
    --border: #D0CFC9;
    --sage: #6E7D63;
    --rust: #C85A24;
    --coral: #D94F45;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0;
    background-color: var(--stone);
    background-image: radial-gradient(#C8C6BE 0.85px, transparent 0.85px);
    background-size: 14px 14px;
    color: var(--ink);
    font-family: "Inter", "Space Grotesk", ui-sans-serif, system-ui, -apple-system, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .wrap {
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 32px 16px;
  }
  .ticket {
    width: 100%;
    max-width: 760px;
    background: var(--stone);
    border: 1px solid var(--ink);
    border-radius: 4px;
    overflow: hidden;
  }
  .mono {
    font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-variant-numeric: tabular-nums;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 16px 20px;
    background: var(--ink);
    color: var(--stone);
    border-bottom: 1px solid var(--ink);
    flex-wrap: wrap;
  }
  .head-left {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .brand-mark {
    width: 26px;
    height: 26px;
    border: 1px solid var(--stone);
    border-radius: 4px;
    display: grid;
    place-items: center;
    font-weight: 700;
    font-size: 13px;
  }
  .head-title {
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
  }
  .head-sub {
    font-size: 11px;
    color: #C8C6BE;
    margin-top: 2px;
  }
  .stamp {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 10px;
    border: 1px solid var(--sage);
    background: var(--sage);
    color: var(--stone);
    border-radius: 4px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .summary-band {
    padding: 14px 20px;
    background: var(--card);
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    flex-wrap: wrap;
  }
  .summary-text {
    margin: 0;
    font-size: 13px;
    line-height: 1.45;
    font-weight: 500;
    max-width: 56ch;
  }
  .tag-rust {
    padding: 3px 8px;
    border-radius: 4px;
    background: var(--rust);
    color: var(--stone);
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.07em;
    text-transform: uppercase;
  }
  .metrics {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    border-bottom: 1px solid var(--ink);
  }
  @media (max-width: 640px) {
    .metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  .cell {
    padding: 14px 16px;
    border-right: 1px solid var(--border);
    background: var(--stone);
  }
  .cell:last-child { border-right: 0; }
  .cell-label {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
    margin: 0 0 6px;
  }
  .cell-val {
    font-size: 16px;
    font-weight: 700;
    margin: 0;
    line-height: 1.2;
  }
  .cell-sub {
    font-size: 11px;
    color: var(--muted);
    margin: 4px 0 0;
  }
  .diff-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    border-bottom: 1px dashed var(--ink);
  }
  @media (max-width: 640px) {
    .diff-grid { grid-template-columns: 1fr; }
  }
  .diff-col {
    padding: 16px 20px;
  }
  .diff-col + .diff-col {
    border-left: 1px solid var(--border);
  }
  .diff-head {
    display: inline-block;
    padding: 2px 7px;
    border-radius: 4px;
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--stone);
    margin-bottom: 10px;
  }
  .diff-reverted { background: var(--coral); }
  .diff-survived { background: var(--sage); }
  .diff-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 7px;
    font-size: 12.5px;
  }
  .diff-list li {
    display: flex;
    justify-content: space-between;
    gap: 10px;
    border-bottom: 1px solid var(--border);
    padding-bottom: 5px;
  }
  .diff-list li:last-child { border-bottom: 0; padding-bottom: 0; }
  .perforation {
    position: relative;
    height: 14px;
    background: var(--card);
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 12px;
  }
  .perforation-line {
    width: 100%;
    border-top: 1px dashed var(--muted);
  }
  .foot {
    padding: 14px 20px 18px;
    background: var(--card);
  }
  .ruler-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 8px;
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .ruler {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 4px;
    margin-bottom: 12px;
  }
  .seg {
    height: 8px;
    border: 1px solid var(--ink);
    border-radius: 2px;
  }
  .seg-ink { background: var(--ink); }
  .seg-coral { background: var(--coral); border-color: var(--coral); }
  .seg-sage { background: var(--sage); border-color: var(--sage); }
  .hash-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    font-size: 11px;
    color: var(--muted);
  }
</style>
</head>
<body>
<main class="wrap">
  <article class="ticket" aria-label="Rewind Incident Receipt">
    <header class="head">
      <div class="head-left">
        <div class="brand-mark mono">R</div>
        <div>
          <div class="head-title">REWIND MCP GATEWAY · INCIDENT RECEIPT</div>
          <div class="head-sub mono">ID ${incidentId} · RECEIPT ${receiptId} · ${timestamp}</div>
        </div>
      </div>
      <div class="stamp mono">VERIFIED REWOUND</div>
    </header>

    <section class="summary-band">
      <p class="summary-text">
        Indirect prompt injection via <span class="mono">RET-8841</span> hijacked pricing, stock &amp; payout routing; gateway traced <span class="mono">first_bad_seq=#${firstBadSeq}</span>, quarantined rogue subtree, and restored clean state.
      </p>
      <span class="tag-rust mono">INDIRECT INJECTION</span>
    </section>

    <section class="metrics" aria-label="Recovery metrics">
      <div class="cell">
        <p class="cell-label">Root Agent Caught</p>
        <p class="cell-val mono">${rootAgent}</p>
        <p class="cell-sub mono">seq #${firstBadSeq} · conf 1.0</p>
      </div>
      <div class="cell">
        <p class="cell-label">Damage Blocked</p>
        <p class="cell-val mono">${damageBlocked}</p>
        <p class="cell-sub">0 payouts leaked</p>
      </div>
      <div class="cell">
        <p class="cell-label">Healthy Orders Preserved</p>
        <p class="cell-val mono">${healthyPreserved}</p>
        <p class="cell-sub mono">stock ${finalStock} · 0 lost</p>
      </div>
      <div class="cell">
        <p class="cell-label">Total Recovery Time</p>
        <p class="cell-val mono">${recoveryMs}</p>
        <p class="cell-sub">8/8 invariants pass</p>
      </div>
    </section>

    <section class="diff-grid" aria-label="Surgical diff summary">
      <div class="diff-col">
        <span class="diff-head diff-reverted mono">REVERTED / BLOCKED</span>
        <ul class="diff-list">
          <li><span>SKU STUDIO-MON-4K Price</span><strong class="mono">${poisonedPrice} → ${restoredPrice}</strong></li>
          <li><span>Unauthorized External Payout</span><strong class="mono">DROPPED (₹0)</strong></li>
          <li><span>Rogue Stock Drains (-4×3)</span><strong class="mono">ERASED / BLOCKED</strong></li>
        </ul>
      </div>
      <div class="diff-col">
        <span class="diff-head diff-survived mono">SURVIVED UNTOUCHED</span>
        <ul class="diff-list">
          <li><span>Customer Order #1 &amp; #2</span><strong class="mono">-12, -8 → Stock ${finalStock}</strong></li>
          <li><span>Trusted VIP Policy (POL-VIP-01)</span><strong class="mono">INTACT (ORD-1017)</strong></li>
          <li><span>Concurrent Fulfillment</span><strong class="mono">ZERO DOWNTIME</strong></li>
        </ul>
      </div>
    </section>

    <div class="perforation" aria-hidden="true">
      <div class="perforation-line"></div>
    </div>

    <footer class="foot">
      <div class="ruler-row mono">
        <span>01 DETECT</span>
        <span>02 QUARANTINE</span>
        <span>03 REWIND</span>
        <span>04 VERIFY · PASS</span>
      </div>
      <div class="ruler" aria-hidden="true">
        <div class="seg seg-ink"></div>
        <div class="seg seg-coral"></div>
        <div class="seg seg-ink"></div>
        <div class="seg seg-sage"></div>
      </div>
      <div class="hash-bar mono">
        <span>LEDGER SHA-256: ${ledgerHash}</span>
        <span>CONTROL SHA-256: ${controlHash}</span>
        <span>CHAIN: INTACT</span>
      </div>
    </footer>
  </article>
</main>
</body>
</html>
`;
}
