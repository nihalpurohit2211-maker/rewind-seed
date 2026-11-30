// ---------------------------------------------------------------------------
// Landing page at `/` (W1.3)
//
// The first click. One screen rendered from the same deep health snapshot the
// operator sees at /health?deep=1, so the landing page can never disagree with
// the machine-readable surface. Inline CSS only: no assets, no JavaScript, no
// form, no button. Every dynamic value is HTML-escaped.
// ---------------------------------------------------------------------------

import { systemHealth } from './health.js';

const esc = (value) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

function shortHash(hash) {
  const text = String(hash ?? '');
  return text.length > 12 ? `${text.slice(0, 12)}...` : text;
}

function chainText(ledger) {
  const head = `head ${esc(ledger.head_seq)} · ${esc(shortHash(ledger.head_hash))}`;
  if (ledger.intact === true) return `intact · ${head}`;
  if (ledger.intact === false) {
    const at =
      ledger.first_bad_seq === undefined
        ? ''
        : ` at seq ${esc(ledger.first_bad_seq)}`;
    return `broken${at} · ${head}`;
  }
  return `not checked · ${head}`;
}

export function renderLanding(db, config) {
  const health = systemHealth(db, config, { deep: true });

  const total = health.rules.total;
  const failing = health.rules.failing;
  const passing = total - failing;
  const chainOk = health.ledger.intact === true;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rewind</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #0b0f14;
    color: #e6edf3;
    font: 16px/1.55 ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    padding: 2rem 1.25rem;
  }
  main { width: 100%; max-width: 44rem; }
  h1 { margin: 0; font-size: 2.6rem; letter-spacing: -0.02em; }
  .thesis { margin: 0.75rem 0 2rem; color: #9fb0c0; font-size: 1.05rem; }
  .stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
    gap: 1px;
    background: #1c2733;
    border: 1px solid #1c2733;
    border-radius: 10px;
    overflow: hidden;
  }
  .stat { background: #10161d; padding: 1rem 1.1rem; }
  .stat dt { margin: 0; color: #7f8fa0; font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.08em; }
  .stat dd { margin: 0.35rem 0 0; font-size: 1.3rem; font-variant-numeric: tabular-nums; }
  .ok { color: #5ddc9a; }
  .bad { color: #ff7b72; }
  .muted { color: #9fb0c0; }
  .hash { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.85rem; }
  nav { display: flex; flex-wrap: wrap; gap: 0.6rem; margin-top: 1.75rem; }
  nav a {
    display: inline-block;
    padding: 0.5rem 0.85rem;
    border: 1px solid #263445;
    border-radius: 8px;
    color: #cfe3f7;
    text-decoration: none;
  }
  nav a:hover { border-color: #3d5570; background: #141d27; }
</style>
</head>
<body>
<main>
  <header>
    <h1>Rewind</h1>
    <p class="thesis">Rewind names who broke the number at the first bad write, not the last writer, and proves it with a hash-chained ledger and a receipt.</p>
  </header>
  <section class="stats">
    <dl class="stat">
      <dt>Ledger rows</dt>
      <dd>${esc(health.ledger.rows)}</dd>
    </dl>
    <dl class="stat">
      <dt>Open alerts</dt>
      <dd>${esc(health.alerts.open)}</dd>
    </dl>
    <dl class="stat">
      <dt>Rules passing</dt>
      <dd>${esc(passing)}/${esc(total)}</dd>
    </dl>
    <dl class="stat">
      <dt>Chain</dt>
      <dd class="${chainOk ? 'ok' : 'bad'}"><span class="hash">${chainText(health.ledger)}</span></dd>
    </dl>
  </section>
  <nav>
    <a href="/console">Console</a>
    <a href="/health?deep=1">Health</a>
    <a href="/proof">Proof</a>
    <a href="/mcp">POST /mcp</a>
  </nav>
  <p class="muted">the MCP endpoint answers POST only</p>
</main>
</body>
</html>
`;
}

export default renderLanding;
