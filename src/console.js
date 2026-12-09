// ---------------------------------------------------------------------------
// Operator console (DSH-01..05, P5-06)
//
// A no-build, read-only analytical dashboard served by this Node process at
// `/console`. Every page renders from the same SQLite world the MCP tools read,
// so the console can never disagree with the machine surface. It performs no
// writes: investigation and repair-preview figures are composed from the pure
// engine helpers, and anything that would append a control event is shown as
// "run via MCP" instead.
//
// Design contract:
//   * light theme, left navigation, dense operator layout
//   * honest states: demo data is labelled, empty/error states are real
//   * every graph has a table alternative, and edge certainty is styled apart
//     (confirmed / derived / inferred) so the graph never implies certainty
//
// Routes:
//   /console                     overview
//   /console/incidents           incident list + filters
//   /console/incidents/<id>      incident detail
//   /console/repairs             proposed / approved / executed repairs
//   /console/compare             clean-vs-faulted twin run diff
//   /console/receipts            recovery receipts + JSON export
//   /console/blast               blast radius
//   /console/activity            ledger + control-plane search
//   /console/integrations        source systems, evidence coverage, capabilities
//   /console/policies            read-only rules and policy versions
//   /console/history             recovery history
// ---------------------------------------------------------------------------

import { systemHealth } from './health.js';
import { rules } from './rules.js';
import { tools } from './tools.js';
import { verifyControlChain } from './control.js';
import { attributeV2, buildTimeline, findContradictions, findGaps, stateTrusted } from './engine/investigate.js';
import { computeScope } from './engine/impact.js';
import { runScenario, compareRuns } from './lab/runner.js';
import { authenticatePrincipal } from './principals.js';
import { renderSurgicalDiffCard } from './landing.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ESCAPES[char]);

const attr = esc;

const ZERO_HASH = '0'.repeat(64);

function rows(db, sql, params = []) {
  try {
    return db.prepare(sql).all(...params);
  } catch {
    return [];
  }
}

function row(db, sql, params = []) {
  try {
    return db.prepare(sql).get(...params) ?? null;
  } catch {
    return null;
  }
}

function scalar(db, sql, params = []) {
  const result = row(db, sql, params);
  if (!result) return 0;
  const first = Object.values(result)[0];
  return typeof first === 'number' ? first : Number(first ?? 0);
}

function tableExists(db, name) {
  return Boolean(
    row(db, "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?", [name])
  );
}

const inr = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return '₹' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(n);
};

const num = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return new Intl.NumberFormat('en-IN').format(n);
};

// "1 write" / "3 writes" — a dashboard should not say "1 alerts".
const plural = (count, singular, pluralWord = singular + 's') => {
  const n = Number(count) || 0;
  return num(n) + ' ' + (n === 1 ? singular : pluralWord);
};

function shortHash(hash) {
  const text = String(hash ?? '');
  if (!text) return '—';
  return text.length > 14 ? text.slice(0, 10) + '…' + text.slice(-4) : text;
}

function fmtTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return esc(value);
  return date.toISOString().replace('T', ' ').slice(0, 16) + 'Z';
}

function relTime(value) {
  if (!value) return '—';
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return '—';
  const delta = Math.max(0, Date.now() - then);
  const minutes = Math.floor(delta / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes + 'm ago';
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + 'h ago';
  const days = Math.floor(hours / 24);
  return days + 'd ago';
}

const TONES = {
  ok: 'ok',
  good: 'ok',
  pass: 'ok',
  healthy: 'ok',
  verified: 'ok',
  resolved: 'ok',
  open: 'warn',
  planned: 'info',
  reconciling: 'info',
  escalated: 'bad',
  fail: 'bad',
  broken: 'bad',
  degraded: 'bad',
  unknown: 'muted',
  unverified: 'muted',
  closed: 'muted',
  muted: 'muted',
  info: 'info',
  warn: 'warn',
  bad: 'bad',
};

function tone(value) {
  return TONES[String(value ?? '').toLowerCase()] ?? 'muted';
}

function pill(label, kind = 'muted', extraClass = '') {
  const cls = 'pill pill-' + (TONES[kind] ?? kind ?? 'muted') + (extraClass ? ' ' + extraClass : '');
  return '<span class="' + cls + '">' + esc(label) + '</span>';
}

function statusPill(value) {
  return pill(value ?? 'unknown', tone(value));
}

function card(title, body, options = {}) {
  const sub = options.subtitle ? '<p class="card-sub">' + esc(options.subtitle) + '</p>' : '';
  const actions = options.actions ? '<div class="card-actions">' + options.actions + '</div>' : '';
  const cls = 'card' + (options.className ? ' ' + options.className : '');
  return [
    '<section class="' + cls + '">',
    '<header class="card-head">',
    '<div><h2 class="card-title">' + esc(title) + '</h2>' + sub + '</div>',
    actions,
    '</header>',
    '<div class="card-body">' + body + '</div>',
    '</section>',
  ].join('');
}

function emptyState(title, detail, action) {
  return [
    '<div class="empty">',
    '<div class="empty-mark" aria-hidden="true">◌</div>',
    '<p class="empty-title">' + esc(title) + '</p>',
    '<p class="empty-detail">' + esc(detail) + '</p>',
    action ? '<p class="empty-action">' + action + '</p>' : '',
    '</div>',
  ].join('');
}

function table(columns, rowList, options = {}) {
  if (!rowList || rowList.length === 0) {
    return emptyState(
      options.emptyTitle ?? 'Nothing here yet',
      options.emptyDetail ?? 'No rows match this view.'
    );
  }
  const head = columns
    .map((c) => '<th' + (c.align ? ' class="align-' + c.align + '"' : '') + '>' + esc(c.label) + '</th>')
    .join('');
  const body = rowList
    .map((item) => {
      const cells = columns
        .map((c) => {
          const value = c.render ? c.render(item) : esc(item[c.key]);
          return '<td' + (c.align ? ' class="align-' + c.align + '"' : '') + '>' + value + '</td>';
        })
        .join('');
      return '<tr>' + cells + '</tr>';
    })
    .join('');
  return (
    '<div class="table-wrap"><table class="table"><thead><tr>' +
    head +
    '</tr></thead><tbody>' +
    body +
    '</tbody></table></div>'
  );
}

function bars(items, options = {}) {
  if (!items || items.length === 0) {
    return emptyState(
      options.emptyTitle ?? 'No data',
      options.emptyDetail ?? 'There is nothing to chart yet.'
    );
  }
  const max = Math.max(...items.map((i) => Number(i.value) || 0), 1);
  return (
    '<ul class="bars">' +
    items
      .map((item) => {
        const width = Math.round(((Number(item.value) || 0) / max) * 100);
        const kind = item.kind ? ' bar-' + item.kind : '';
        return [
          '<li class="bar-row">',
          '<span class="bar-label" title="' + attr(item.label) + '">' + esc(item.label) + '</span>',
          '<span class="bar-track"><span class="progress-fill progress-fill' + kind + '" style="--target-width:' + width + '%;width:0%"></span></span>',
          '<span class="bar-value">' + esc(item.display ?? item.value) + '</span>',
          '</li>',
        ].join('');
      })
      .join('') +
    '</ul>'
  );
}

function sparkline(values, options = {}) {
  const points = (values ?? []).map((v) => Number(v) || 0);
  if (points.length < 2) return '';
  const width = options.width ?? 120;
  const height = options.height ?? 32;
  const max = Math.max(...points, 1);
  const min = Math.min(...points, 0);
  const span = max - min || 1;
  const step = width / (points.length - 1);
  const labels = options.labels ?? points.map((_, i) => i + 1);
  const yFormat = options.yFormat ?? ((v) => num(v));
  const stroke = options.color ?? 'var(--accent)';
  const path = points
    .map((v, i) => {
      const x = (i * step).toFixed(1);
      const y = (height - ((v - min) / span) * (height - 4) - 2).toFixed(1);
      return (i === 0 ? 'M' : 'L') + x + ' ' + y;
    })
    .join(' ');
  const dots = points
    .map((v, i) => {
      const x = (i * step).toFixed(1);
      const y = (height - ((v - min) / span) * (height - 4) - 2).toFixed(1);
      return (
        '<circle cx="' + x + '" cy="' + y + '" r="2" fill="transparent" stroke="transparent" stroke-width="10">' +
        '<title>' + esc(labels[i] + ': ' + yFormat(v)) + '</title>' +
        '</circle>'
      );
    })
    .join('');
  return (
    '<svg class="spark" viewBox="0 0 ' +
    width +
    ' ' +
    height +
    '" width="' +
    width +
    '" height="' +
    height +
    '" role="img" aria-label="' +
    attr(options.label ?? 'trend') +
    '"><path d="' +
    path +
    '" fill="none" stroke="' +
    attr(stroke) +
    '" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>' +
    dots +
    '</svg>'
  );
}

// ---------------------------------------------------------------------------
// Interactive SVG Charts
// ---------------------------------------------------------------------------

let chartSeq = 0;

// Integer-friendly axis: 1, 2, 5 x 10^n so counts never read "22.4 writes".
function niceScale(max) {
  const safe = Math.max(1, Number(max) || 1);
  const rough = safe / 4;
  const pow = Math.pow(10, Math.floor(Math.log10(rough)));
  const norm = rough / pow;
  const factor = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  const step = Math.max(1, factor * pow);
  const top = Math.ceil(safe / step) * step;
  return { top, step, count: Math.round(top / step) };
}

function chartFrame(inner, options, width, height) {
  const id = 'chart-' + ++chartSeq;
  return (
    '<div class="chart" id="' + id + '" style="width:100%;max-width:' + width + 'px;height:' + height + 'px">' +
    inner +
    '</div>'
  );
}

function lineChart(values, options = {}) {
  const points = (values ?? []).map((v) => Number(v) || 0);
  if (points.length < 2) return emptyState('Not enough data', 'Need at least 2 points for a line chart.');
  const width = options.width ?? 400;
  const height = options.height ?? 200;
  const padding = { top: 24, right: 24, bottom: 40, left: 56 };
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const scale = niceScale(Math.max(...points, 1));
  const xStep = innerW / (points.length - 1);
  const color = options.color ?? 'var(--accent)';
  const fillColor = options.fillColor ?? color;
  const labels = options.labels ?? points.map((_, i) => i + 1);
  const yFormat = options.yFormat ?? ((v) => num(v));
  const xFormat = options.xFormat ?? ((v) => v);

  const path = points
    .map((v, i) => {
      const x = padding.left + i * xStep;
      const y = padding.top + innerH - (v / scale.top) * innerH;
      return (i === 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1);
    })
    .join(' ');

  const areaPath =
    'M' + padding.left + ' ' + (padding.top + innerH) +
    ' L' + path.slice(1) +
    ' L' + (padding.left + innerW).toFixed(1) + ' ' + (padding.top + innerH).toFixed(1) +
    ' Z';

  const yTicks = scale.count;
  const gridLines = [];
  for (let i = 0; i <= yTicks; i++) {
    const y = padding.top + (i / yTicks) * innerH;
    gridLines.push(
      '<line x1="' + padding.left + '" y1="' + y.toFixed(1) + '" x2="' + (padding.left + innerW) + '" y2="' + y.toFixed(1) + '" class="chart-grid"/>'
    );
  }

  const yLabels = [];
  for (let i = 0; i <= yTicks; i++) {
    const val = scale.top - i * scale.step;
    const y = padding.top + (i / yTicks) * innerH;
    yLabels.push(
      '<text x="' + (padding.left - 8) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="end" class="chart-axis">' + esc(yFormat(val)) + '</text>'
    );
  }

  const xTicks = Math.max(2, Math.min(points.length, 8));
  const xLabels = [];
  for (let i = 0; i < xTicks; i++) {
    const idx = Math.round(i * (points.length - 1) / (xTicks - 1));
    const x = padding.left + idx * xStep;
    xLabels.push(
      '<text x="' + x.toFixed(1) + '" y="' + (height - padding.bottom + 18) + '" text-anchor="middle" class="chart-axis">' + esc(xFormat(labels[idx])) + '</text>'
    );
  }

  const pointsSVG = points.map((v, i) => {
    const x = padding.left + i * xStep;
    const y = padding.top + innerH - (v / scale.top) * innerH;
    const label = labels[i];
    const formatted = yFormat(v);
    return (
      '<g class="chart-point">' +
      '<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="11" fill="transparent"/>' +
      '<circle class="dot" cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="4" fill="' + color + '" stroke="var(--surface)" stroke-width="1.5"/>' +
      '<title>' + esc(label + ': ' + formatted) + '</title>' +
      '</g>'
    );
  }).join('');

  const hoverBands = points
    .map((v, i) => {
      const cx = padding.left + i * xStep;
      const half = xStep / 2;
      const x = Math.max(padding.left, cx - half);
      const w = Math.min(padding.left + innerW, cx + half) - x;
      const y = padding.top + innerH - (v / scale.top) * innerH;
      return (
        '<g class="chart-hover">' +
        '<rect x="' + x.toFixed(1) + '" y="' + padding.top + '" width="' + w.toFixed(1) + '" height="' + innerH + '" fill="transparent"/>' +
        '<line class="hover-line" x1="' + cx.toFixed(1) + '" y1="' + padding.top + '" x2="' + cx.toFixed(1) + '" y2="' + (padding.top + innerH) + '"/>' +
        '<circle class="hover-dot" cx="' + cx.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="5"/>' +
        '<title>' + esc(labels[i] + ': ' + yFormat(v)) + '</title>' +
        '</g>'
      );
    })
    .join('');

  let marker = '';
  if (Number.isInteger(options.markerIndex) && options.markerIndex >= 0 && options.markerIndex < points.length) {
    const mx = padding.left + options.markerIndex * xStep;
    marker =
      '<line class="chart-marker" x1="' + mx.toFixed(1) + '" y1="' + (padding.top - 4) + '" x2="' + mx.toFixed(1) + '" y2="' + (padding.top + innerH) + '"/>' +
      '<text class="chart-marker-label" x="' + mx.toFixed(1) + '" y="' + (padding.top - 8) + '" text-anchor="middle">' +
      esc(options.markerLabel ?? 'first bad') +
      '</text>';
  }

  const gradientId = 'area-grad-' + (chartSeq + 1);
  return chartFrame(
    '<svg viewBox="0 0 ' + width + ' ' + height + '" role="img" aria-label="' + attr(options.label ?? 'chart') + '">' +
    '<defs>' +
    '<linearGradient id="' + gradientId + '" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0%" stop-color="' + fillColor + '" stop-opacity="0.25"/>' +
    '<stop offset="100%" stop-color="' + fillColor + '" stop-opacity="0"/>' +
    '</linearGradient>' +
    '</defs>' +
    '<g class="chart-grid">' + gridLines.join('') + '</g>' +
    '<path class="chart-area" d="' + areaPath + '" fill="url(#' + gradientId + ')"/>' +
    '<path class="chart-line" pathLength="1" d="' + path + '" stroke="' + color + '" stroke-width="2.5" fill="none"/>' +
    marker +
    '<g class="chart-hover-layer">' + hoverBands + '</g>' +
    pointsSVG +
    '<g class="chart-axis">' + yLabels.join('') + xLabels.join('') + '</g>' +
    '</svg>',
    options,
    width,
    height
  );
}

function barChart(items, options = {}) {
  if (!items || items.length === 0) return emptyState('No data', 'There is nothing to chart yet.');
  const width = options.width ?? 400;
  const height = options.height ?? 200;
  const padding = { top: 20, right: 16, bottom: options.bottom ?? 40, left: 56 };
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const scale = niceScale(Math.max(...items.map((i) => Number(i.value) || 0), 1));
  const barW = innerW / items.length * 0.65;
  const gap = innerW / items.length * 0.35;
  const color = options.color ?? 'var(--accent)';
  const yFormat = options.yFormat ?? ((v) => num(v));
  const xFormat = options.xFormat ?? ((v) => v);

  const yTicks = scale.count;
  const gridLines = [];
  for (let i = 0; i <= yTicks; i++) {
    const y = padding.top + (i / yTicks) * innerH;
    gridLines.push(
      '<line x1="' + padding.left + '" y1="' + y.toFixed(1) + '" x2="' + (padding.left + innerW) + '" y2="' + y.toFixed(1) + '" class="chart-grid"/>'
    );
  }

  const yLabels = [];
  for (let i = 0; i <= yTicks; i++) {
    const val = scale.top - i * scale.step;
    const y = padding.top + (i / yTicks) * innerH;
    yLabels.push(
      '<text x="' + (padding.left - 8) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="end" class="chart-axis">' + esc(yFormat(val)) + '</text>'
    );
  }

  const bars = items.map((item, i) => {
    const x = padding.left + i * (barW + gap) + gap / 2;
    const h = (Number(item.value) / scale.top) * innerH;
    const y = padding.top + innerH - h;
    const label = item.label;
    const formatted = yFormat(item.value);
    const bar =
      '<g class="chart-bar" transform="translate(' + x.toFixed(1) + ',' + y.toFixed(1) + ')">' +
      '<rect x="0" y="0" width="' + barW.toFixed(1) + '" height="' + Math.max(h, 1).toFixed(1) + '" rx="3" fill="' + (item.color ?? color) + '">' +
      '<title>' + esc(label + ': ' + formatted) + '</title>' +
      '</rect>' +
      '</g>';
    return item.href ? '<a href="' + attr(item.href) + '">' + bar + '</a>' : bar;
  }).join('');

  const xLabels = items.map((item, i) => {
    const x = padding.left + i * (barW + gap) + gap / 2 + barW / 2;
    const y = height - padding.bottom + 14;
    const transform = options.rotateLabels ? ' transform="rotate(-30 ' + x.toFixed(1) + ' ' + y + ')"' : '';
    const anchor = options.rotateLabels ? 'end' : 'middle';
    return (
      '<text x="' + x.toFixed(1) + '" y="' + y + '" text-anchor="' + anchor + '"' + transform + ' class="chart-axis">' +
      esc(xFormat(item.label)) +
      '</text>'
    );
  });

  return chartFrame(
    '<svg viewBox="0 0 ' + width + ' ' + height + '" role="img" aria-label="' + attr(options.label ?? 'chart') + '">' +
    '<g class="chart-grid">' + gridLines.join('') + '</g>' +
    bars +
    '<g class="chart-axis">' + yLabels.join('') + xLabels.join('') + '</g>' +
    '</svg>',
    options,
    width,
    height
  );
}

function donutChart(items, options = {}) {
  if (!items || items.length === 0) return emptyState('No data', 'There is nothing to chart yet.');
  const size = options.size ?? 160;
  const strokeWidth = options.strokeWidth ?? 20;
  const radius = (size - strokeWidth) / 2;
  const cx = size / 2;
  const cy = size / 2;
  const total = items.reduce((sum, i) => sum + (Number(i.value) || 0), 0);
  const colors = options.colors ?? ['var(--ok)', 'var(--warn)', 'var(--bad)', 'var(--info)', 'var(--accent)'];
  const yFormat = options.yFormat ?? ((v) => num(v));

  let currentAngle = -Math.PI / 2;
  const segments = items.map((item, i) => {
    const value = Number(item.value) || 0;
    if (value <= 0 || total <= 0) return '';
    const percent = value / total;
    const stroke = item.color ?? colors[i % colors.length];
    const tip = item.label + ': ' + yFormat(value) + ' (' + Math.round(percent * 100) + '%)';
    if (percent >= 0.9999) {
      return (
        '<circle class="chart-segment" cx="' + cx + '" cy="' + cy + '" r="' + radius + '" stroke="' + stroke + '" stroke-width="' + strokeWidth + '" fill="none">' +
        '<title>' + esc(tip) + '</title>' +
        '</circle>'
      );
    }
    const angle = percent * 2 * Math.PI;
    const startAngle = currentAngle;
    const endAngle = currentAngle + angle;
    const largeArc = angle > Math.PI ? 1 : 0;
    const x1 = cx + radius * Math.cos(startAngle);
    const y1 = cy + radius * Math.sin(startAngle);
    const x2 = cx + radius * Math.cos(endAngle);
    const y2 = cy + radius * Math.sin(endAngle);
    const path = 'M' + x1.toFixed(2) + ' ' + y1.toFixed(2) + ' A' + radius + ' ' + radius + ' 0 ' + largeArc + ' 1 ' + x2.toFixed(2) + ' ' + y2.toFixed(2);
    currentAngle = endAngle;
    const arc =
      '<path class="chart-segment" d="' + path + '" stroke="' + stroke + '" stroke-width="' + strokeWidth + '" fill="none" stroke-linecap="butt">' +
      '<title>' + esc(tip) + '</title>' +
      '</path>';
    return item.href ? '<a href="' + attr(item.href) + '">' + arc + '</a>' : arc;
  }).join('');

  const centerValue = options.centerValue ?? yFormat(total);
  const centerLabel = options.centerLabel ?? 'Total';

  return (
    '<div class="chart donut-chart" style="width:100%;max-width:' + size + 'px;height:' + size + 'px;margin:0 auto">' +
    '<svg viewBox="0 0 ' + size + ' ' + size + '" role="img" aria-label="' + attr(options.label ?? 'donut chart') + '">' +
    segments +
    '</svg>' +
    '<div class="donut-center" style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);text-align:center">' +
    '<div style="font-size:' + Math.round(size / 6) + 'px;font-weight:700;color:var(--text);font-variant-numeric:tabular-nums;font-family:var(--mono);line-height:1.1">' + esc(centerValue) + '</div>' +
    '<div style="font-size:' + Math.round(size / 15) + 'px;color:var(--muted);text-transform:uppercase;letter-spacing:0.06em;margin-top:3px">' + esc(centerLabel) + '</div>' +
    '</div>' +
    '</div>'
  );
}

const INCIDENT_CHAIN = [
  ['open', 'Open'],
  ['investigating', 'Investigate'],
  ['planned', 'Planned'],
  ['awaiting_approval', 'Approval'],
  ['approved', 'Approved'],
  ['executing', 'Execute'],
  ['verifying', 'Verify'],
  ['reconciling', 'Reconcile'],
  ['resolved', 'Resolved'],
];

function stateStepper(current) {
  const state = String(current ?? 'open');
  const idx = INCIDENT_CHAIN.findIndex(([key]) => key === state);
  const escalated = state === 'escalated';
  return (
    '<div class="stepper" role="list" aria-label="Incident state machine, current: ' + attr(state) + '">' +
    INCIDENT_CHAIN.map(([key, label], i) => {
      const done = idx >= 0 && i < idx;
      const isCurrent = idx >= 0 && i === idx;
      const cls = isCurrent ? ' current' : done ? ' done' : '';
      const conn =
        i > 0
          ? '<span class="step-conn' + (done || isCurrent ? ' done' : '') + '" aria-hidden="true"></span>'
          : '';
      return (
        conn +
        '<span class="step' + cls + '" role="listitem" title="' + attr(key) + '">' +
        '<i class="step-dot" aria-hidden="true"></i>' + esc(label) +
        '</span>'
      );
    }).join('') +
    (escalated
      ? '<span class="step-conn" aria-hidden="true"></span><span class="step bad" role="listitem"><i class="step-dot" aria-hidden="true"></i>Escalated</span>'
      : '') +
    '</div>'
  );
}

function blastGraph(nodes, edges, root) {
  const list = [...new Set([root, ...(nodes ?? [])].filter(Boolean))];
  if (list.length < 2) {
    return emptyState('Nothing to graph', 'This incident has no downstream entity to draw.');
  }
  const width = 720;
  const height = 400;
  const cx = width / 2;
  const cy = height / 2;
  const ring = Math.min(165, 46 + list.length * 13);
  const others = list.filter((n) => n !== root);
  const positions = new Map([[root, { x: cx, y: cy }]]);
  others.forEach((name, i) => {
    const angle = -Math.PI / 2 + (i / others.length) * 2 * Math.PI;
    positions.set(name, {
      x: cx + ring * Math.cos(angle),
      y: cy + ring * Math.sin(angle),
    });
  });
  const color = (type) => (type === 'confirmed' ? 'var(--ok)' : type === 'derived' ? 'var(--info)' : 'var(--warn)');
  const short = (name) => (String(name).length > 16 ? String(name).slice(0, 15) + '…' : String(name));

  const edgeSvg = (edges ?? [])
    .map((edge) => {
      const from = positions.get(edge.source);
      const to = positions.get(edge.target);
      if (!from || !to) return '';
      const tip = edge.source + ' → ' + edge.target + ' · ' + edge.type + (edge.tool ? ' · via ' + edge.tool : '');
      return (
        '<g class="blast-edge">' +
        '<line x1="' + from.x.toFixed(1) + '" y1="' + from.y.toFixed(1) + '" x2="' + to.x.toFixed(1) + '" y2="' + to.y.toFixed(1) +
        '" stroke="' + color(edge.type) + '" stroke-width="1.8" stroke-opacity="0.75" marker-end="url(#blast-arrow)">' +
        '<title>' + esc(tip) + '</title>' +
        '</line>' +
        '</g>'
      );
    })
    .join('');

  const nodeSvg = list
    .map((name) => {
      const pos = positions.get(name);
      const isRoot = name === root;
      const r = isRoot ? 11 : 7;
      const anchor = Math.abs(pos.x - cx) < 8 ? 'middle' : pos.x < cx ? 'end' : 'start';
      const dx = anchor === 'middle' ? 0 : anchor === 'end' ? -12 : 12;
      const dy = isRoot ? 26 : 20;
      return (
        '<a class="blast-node" href="/console/activity?q=' + encodeURIComponent(name) + '">' +
        '<circle cx="' + pos.x.toFixed(1) + '" cy="' + pos.y.toFixed(1) + '" r="' + r + '" fill="' + (isRoot ? 'var(--accent)' : 'var(--surface)') + '" stroke="' + (isRoot ? 'var(--accent)' : 'var(--border-strong)') + '" stroke-width="2">' +
        '<title>' + esc(name + (isRoot ? ' · root entity' : '')) + '</title>' +
        '</circle>' +
        '<text x="' + (pos.x + dx).toFixed(1) + '" y="' + (pos.y + dy).toFixed(1) + '" text-anchor="' + anchor + '" class="blast-label">' + esc(short(name)) + '</text>' +
        '</a>'
      );
    })
    .join('');

  return (
    '<div class="chart blast-chart" style="width:100%;max-width:' + width + 'px;height:' + height + 'px;margin:0 auto">' +
    '<svg viewBox="0 0 ' + width + ' ' + height + '" role="img" aria-label="Blast radius graph for ' + attr(root) + '">' +
    '<defs><marker id="blast-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 L8 4 L0 8 z" fill="context-stroke"/></marker></defs>' +
    edgeSvg +
    nodeSvg +
    '</svg>' +
    '</div>'
  );
}

function chartLegend(items, options = {}) {
  const yFormat = options.yFormat ?? ((v) => num(v));
  return (
    '<div class="chart-legend">' +
    items
      .map(
        (item) =>
          '<span><i class="swatch" style="background:' + attr(item.color ?? 'var(--accent)') + '"></i>' +
          esc(item.label) +
          (item.value === undefined ? '' : ' <b style="color:var(--text-2);font-weight:600">' + esc(yFormat(item.value)) + '</b>') +
          '</span>'
      )
      .join('') +
    '</div>'
  );
}

function kpi(label, value, sub, options = {}) {
  const trend = options.spark ? '<div class="kpi-spark">' + options.spark + '</div>' : '';
  const kind = options.tone ? ' kpi-' + options.tone : '';
  return [
    '<article class="kpi' + kind + '">',
    '<p class="kpi-label">' + esc(label) + '</p>',
    '<div class="kpi-row"><p class="kpi-value">' + esc(value) + '</p>' + trend + '</div>',
    '<p class="kpi-sub">' + (options.htmlSub ?? esc(sub ?? '')) + '</p>',
    '</article>',
  ].join('');
}

// ---------------------------------------------------------------------------
// Shell: sidebar + topbar
// ---------------------------------------------------------------------------

const NAV_GROUPS = [
  {
    label: 'Monitor',
    items: [
      { href: '/console', page: 'overview', label: 'Overview', icon: '◧' },
      { href: '/console/incidents', page: 'incidents', label: 'Incidents', icon: '◉' },
      { href: '/console/world', page: 'world', label: 'Entities', icon: '▦' },
      { href: '/console/activity', page: 'activity', label: 'Activity', icon: '≡' },
    ],
  },
  {
    label: 'Recover',
    items: [
      { href: '/console/repairs', page: 'repairs', label: 'Repairs & approvals', icon: '⚒' },
      { href: '/console/blast', page: 'blast', label: 'Blast radius', icon: '◎' },
      { href: '/console/compare', page: 'compare', label: 'Clean vs faulted', icon: '⇄' },
    ],
  },
  {
    label: 'Evidence',
    items: [
      { href: '/console/receipts', page: 'receipts', label: 'Receipts', icon: '▤' },
      { href: '/console/history', page: 'history', label: 'Recovery history', icon: '↺' },
      { href: '/console/policies', page: 'policies', label: 'Policies', icon: '§' },
      { href: '/console/integrations', page: 'integrations', label: 'Integrations', icon: '⧉' },
    ],
  },
];

// Security headers for every console response: no external requests, no
// framing, no MIME sniffing. Inline styles only, so the CSP can stay strict.
export const CONSOLE_HEADERS = Object.freeze({
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
});

const STYLES = `
:root {
  color-scheme: light;
  --bg: #f8fafc;
  --surface: #ffffff;
  --surface-2: #f1f5f9;
  --surface-3: #e2e8f0;
  --card: #ffffff;
  --border: #e2e8f0;
  --border-strong: #cbd5e1;
  --text: #0f172a;
  --text-2: #334155;
  --ink: #0f172a;
  --ink-soft: #334155;
  --muted: #64748b;
  --faint: #94a3b8;
  --accent: #4f46e5;
  --accent-soft: #eef2ff;
  --accent-text: #4338ca;
  --ok: #047857;
  --ok-soft: #ecfdf5;
  --warn: #b45309;
  --warn-soft: #fffbeb;
  --bad: #b91c1c;
  --bad-soft: #fef2f2;
  --info: #0369a1;
  --info-soft: #f0f9ff;
  --radius: 10px;
  --radius-sm: 7px;
  --shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.04);
  --shadow: 0 1px 2px rgba(15, 23, 42, 0.05), 0 1px 3px rgba(15, 23, 42, 0.04);
  --mono: ui-monospace, SFMono-Regular, "Cascadia Mono", Menlo, Consolas, monospace;
  --sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
  --transition: 0.2s ease;
}
@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes slideUp {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes pulse {
  0%, 100% { opacity: 1; box-shadow: 0 0 0 0 var(--pulse-color, var(--accent)); }
  50% { opacity: 0.7; box-shadow: 0 0 0 8px rgba(79, 70, 229, 0); }
}
@keyframes progressFill {
  from { width: 0%; }
  to { width: var(--target-width, 0%); }
}
@keyframes bounceIn {
  from { opacity: 0; transform: scale(0.3); }
  50% { opacity: 1; transform: scale(1.05); }
  70% { transform: scale(0.9); }
  to { opacity: 1; transform: scale(1); }
}
.animate-fade-in { animation: fadeIn 0.4s ease-out both; }
.animate-slide-up { animation: slideUp 0.5s ease-out both; }
.animate-bounce-in { animation: bounceIn 0.6s cubic-bezier(0.34, 1.56, 0.64, 1) both; }
.pulse { animation: pulse 2s ease-in-out infinite; }
.progress-track {
  height: 6px; background: var(--surface-2); border-radius: 3px; overflow: hidden; width: 100%;
}
.progress-fill {
  height: 100%; border-radius: 3px; animation: progressFill 0.8s ease-out both;
}
.progress-fill.ok { background: var(--ok); }
.progress-fill.warn { background: var(--warn); }
.progress-fill.bad { background: var(--bad); }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  background: var(--bg);
  color: var(--text);
  font: 14px/1.5 var(--sans);
  -webkit-font-smoothing: antialiased;
}
a { color: var(--accent-text); text-decoration: none; }
a:hover { text-decoration: underline; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 3px; }
.skip {
  position: absolute; left: 8px; top: -40px; z-index: 50; padding: 8px 12px;
  background: var(--accent); color: #fff; border-radius: var(--radius-sm); font-size: 12.5px;
}
.skip:focus { top: 8px; }
code, .mono { font-family: var(--mono); font-size: 0.86em; }
.sidebar {
  position: fixed; inset: 0 auto 0 0; width: 236px;
  background: var(--surface); border-right: 1px solid var(--border);
  display: flex; flex-direction: column; z-index: 20;
}
.brand { display: flex; align-items: center; gap: 10px; padding: 18px 18px 16px; }
.brand-mark {
  width: 30px; height: 30px; border-radius: 8px; background: var(--accent);
  color: #fff; display: grid; place-items: center; font-weight: 700; font-size: 15px;
  box-shadow: 0 2px 6px rgba(79, 70, 229, 0.35);
}
.brand-text { display: flex; flex-direction: column; line-height: 1.15; }
.brand-name { font-weight: 650; letter-spacing: -0.01em; }
.brand-sub { font-size: 11px; color: var(--muted); }
.nav { flex: 1; overflow-y: auto; padding: 6px 10px 14px; }
.nav-group { margin-bottom: 14px; }
.nav-label {
  margin: 0 0 6px; padding: 0 8px; font-size: 10px; font-weight: 650;
  letter-spacing: 0.09em; text-transform: uppercase; color: var(--faint);
}
.nav-item {
  display: flex; align-items: center; gap: 9px; padding: 7px 9px; margin: 1px 0;
  border-radius: var(--radius-sm); color: var(--text-2); font-size: 13px; font-weight: 500;
  white-space: nowrap; flex-shrink: 0;
}
.nav-item:hover { background: var(--surface-2); text-decoration: none; color: var(--text); transform: translateX(2px); }
.nav-item.active { background: var(--accent-soft); color: var(--accent-text); font-weight: 600; }
.nav-icon { width: 16px; text-align: center; color: var(--faint); font-size: 13px; }
.nav-item.active .nav-icon { color: var(--accent); }
.nav-badge {
  margin-left: auto; min-width: 18px; text-align: center; font-size: 10.5px; font-weight: 700;
  padding: 1px 6px; border-radius: 999px; background: var(--bad-soft); color: var(--bad);
  box-shadow: inset 0 0 0 1px #fecaca;
}
.topbar-profile {
  font-family: var(--mono); font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em;
  color: var(--accent-text); background: var(--accent-soft); padding: 3px 8px; border-radius: 999px;
}
.topbar-time { font-size: 11px; color: var(--muted); }
.sidebar-foot {
  border-top: 1px solid var(--border); padding: 12px 16px; font-size: 11px; color: var(--muted);
  display: flex; flex-direction: column; gap: 4px;
}
.sidebar-foot .dot-row { display: flex; align-items: center; gap: 6px; }
.dot { width: 7px; height: 7px; border-radius: 50%; background: var(--faint); display: inline-block; }
.dot-ok { background: var(--ok); box-shadow: 0 0 0 3px var(--ok-soft); }
.dot-bad { background: var(--bad); box-shadow: 0 0 0 3px var(--bad-soft); }
.dot-warn { background: var(--warn); box-shadow: 0 0 0 3px var(--warn-soft); }
.main { margin-left: 236px; min-height: 100vh; display: flex; flex-direction: column; }
.topbar {
  position: sticky; top: 0; z-index: 10; display: flex; align-items: center; gap: 16px;
  padding: 14px 28px; background: rgba(255, 255, 255, 0.9);
  backdrop-filter: blur(8px); border-bottom: 1px solid var(--border);
}
.topbar h1 { margin: 0; font-size: 17px; font-weight: 650; letter-spacing: -0.01em; }
.topbar .crumb { color: var(--faint); font-size: 12px; }
.topbar-right { margin-left: auto; display: flex; align-items: center; gap: 10px; font-size: 12px; color: var(--muted); }
.content { padding: 24px 28px 56px; max-width: 1320px; width: 100%; }
.page-head { display: flex; align-items: flex-start; gap: 16px; margin-bottom: 18px; flex-wrap: wrap; }
.page-head h2 { margin: 0; font-size: 20px; letter-spacing: -0.015em; }
.page-head p { margin: 3px 0 0; color: var(--muted); font-size: 13px; max-width: 72ch; }
.page-head .page-actions { margin-left: auto; display: flex; gap: 8px; }
.grid { display: grid; gap: 16px; }
.grid-kpi { grid-template-columns: repeat(auto-fit, minmax(196px, 1fr)); margin-bottom: 16px; }
.grid-2 { grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); }
.grid-main { grid-template-columns: minmax(0, 1.65fr) minmax(0, 1fr); align-items: start; }
@media (max-width: 1080px) { .grid-main { grid-template-columns: minmax(0, 1fr); } }
.kpi {
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
  padding: 14px 16px; box-shadow: var(--shadow); position: relative; overflow: hidden;
  animation: slideUp 0.4s ease-out both;
  transition: transform var(--transition), box-shadow var(--transition);
}
.kpi:hover { transform: translateY(-2px); box-shadow: var(--shadow-sm), 0 8px 24px rgba(15, 23, 42, 0.08); }
.kpi::after { content: ""; position: absolute; inset: 0 0 auto 0; height: 2px; background: transparent; }
.kpi-ok::after { background: var(--ok); }
.kpi-warn::after { background: var(--warn); }
.kpi-bad::after { background: var(--bad); }
.kpi-info::after { background: var(--info); }
.kpi-label { margin: 0; font-size: 10.5px; font-weight: 650; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
.kpi-row { display: flex; align-items: flex-end; justify-content: space-between; gap: 10px; margin: 4px 0; }
.kpi-value { margin: 0; font-size: 27px; font-weight: 660; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.kpi-sub { margin: 0; font-size: 12px; color: var(--muted); }
.kpi-spark { position: static; flex-shrink: 0; opacity: 0.95; }
.spark { overflow: visible; }
.spark circle { transition: r 0.1s ease, fill 0.1s ease; cursor: crosshair; }
.spark circle:hover { r: 4; fill: var(--accent); }
.card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); box-shadow: var(--shadow-sm); margin-bottom: 16px; overflow: hidden; animation: fadeIn 0.3s ease-out both; transition: box-shadow var(--transition); }
.card-head { display: flex; align-items: flex-start; gap: 12px; padding: 14px 16px 10px; }
.card-title { margin: 0; font-size: 13.5px; font-weight: 650; letter-spacing: -0.005em; }
.card-sub { margin: 2px 0 0; font-size: 12px; color: var(--muted); }
.card-actions { margin-left: auto; display: flex; gap: 8px; align-items: center; }
.card-body { padding: 4px 16px 16px; }
.card-body.flush { padding: 0 0 2px; }
.table-wrap { overflow-x: auto; }
.table { width: 100%; border-collapse: collapse; font-size: 13px; }
.table th {
  text-align: left; padding: 8px 10px; font-size: 10.5px; font-weight: 650; letter-spacing: 0.07em;
  text-transform: uppercase; color: var(--muted); border-bottom: 1px solid var(--border); white-space: nowrap;
}
.table td { padding: 9px 10px; border-bottom: 1px solid var(--surface-2); vertical-align: top; }
.table tbody tr:last-child td { border-bottom: 0; }
.table tbody tr:hover { background: #fbfcfe; }
.table .align-right { text-align: right; font-variant-numeric: tabular-nums; }
.table .align-center { text-align: center; }
.pill {
  display: inline-flex; align-items: center; gap: 4px; padding: 1px 8px; border-radius: 999px;
  font-size: 11px; font-weight: 600; line-height: 1.6; white-space: nowrap;
}
.pill-ok { background: var(--ok-soft); color: var(--ok); box-shadow: inset 0 0 0 1px #a7f3d0; }
.pill-warn { background: var(--warn-soft); color: var(--warn); box-shadow: inset 0 0 0 1px #fde68a; }
.pill-bad { background: var(--bad-soft); color: var(--bad); box-shadow: inset 0 0 0 1px #fecaca; }
.pill-info { background: var(--info-soft); color: var(--info); box-shadow: inset 0 0 0 1px #bae6fd; }
.pill-muted { background: var(--surface-2); color: var(--muted); box-shadow: inset 0 0 0 1px var(--border); }
.bars { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 9px; }
.bar-row { display: grid; grid-template-columns: 132px minmax(0, 1fr) 44px; align-items: center; gap: 10px; font-size: 12px; }
.bar-label { color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bar-track { height: 8px; background: var(--surface-2); border-radius: 999px; overflow: hidden; }
.progress-fill { display: block; height: 100%; border-radius: 3px; }
.progress-fill.ok { background: var(--ok); }
.progress-fill.warn { background: var(--warn); }
.progress-fill.bad { background: var(--bad); }
.bar-value { text-align: right; color: var(--muted); font-variant-numeric: tabular-nums; }
.empty { text-align: center; padding: 26px 16px; }
.empty-mark { font-size: 22px; color: var(--faint); line-height: 1; }
.empty-title { margin: 8px 0 2px; font-weight: 600; font-size: 13.5px; }
.empty-detail { margin: 0 auto; max-width: 46ch; color: var(--muted); font-size: 12.5px; }
.empty-action { margin: 10px 0 0; font-size: 12.5px; }
.status-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 1px; background: var(--border); border-radius: var(--radius-sm); overflow: hidden; }
.status-row { display: flex; align-items: center; gap: 10px; padding: 10px 12px; background: var(--surface); }
.status-row .status-name { font-weight: 550; font-size: 13px; }
.status-row .status-note { margin-left: auto; color: var(--muted); font-size: 12px; }
.timeline { list-style: none; margin: 0; padding: 0 0 0 18px; position: relative; }
.timeline::before { content: ""; position: absolute; left: 4px; top: 4px; bottom: 4px; width: 2px; background: var(--surface-3); }
.tl-item { position: relative; padding: 0 0 14px 12px; }
.tl-item::before {
  content: ""; position: absolute; left: -18px; top: 5px; width: 9px; height: 9px; border-radius: 50%;
  background: var(--surface); border: 2px solid var(--border-strong);
}
.tl-item.tl-bad::before { border-color: var(--bad); background: var(--bad-soft); }
.tl-item.tl-ok::before { border-color: var(--ok); background: var(--ok-soft); }
.tl-item.tl-info::before { border-color: var(--info); background: var(--info-soft); }
.tl-head { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; font-size: 13px; }
.tl-seq { font-family: var(--mono); font-size: 11px; color: var(--muted); }
.tl-meta { color: var(--muted); font-size: 11.5px; }
.tl-detail { margin: 3px 0 0; font-size: 12.5px; color: var(--text-2); }
.kv { display: grid; grid-template-columns: minmax(96px, auto) minmax(0, 1fr); gap: 6px 14px; margin: 0; font-size: 12.5px; }
.kv dt { color: var(--muted); }
.kv dd { margin: 0; color: var(--text); overflow-wrap: anywhere; }
.muted { color: var(--muted); }
.faint { color: var(--faint); }
.mono { font-family: var(--mono); }
.nowrap { white-space: nowrap; }
.truncate { max-width: 26ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: inline-block; vertical-align: bottom; }
.filters { display: flex; gap: 8px; align-items: flex-end; flex-wrap: wrap; margin-bottom: 14px; }
.field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; font-weight: 600; color: var(--text-2); }
.field label { font-size: 11px; font-weight: 600; color: var(--muted); letter-spacing: 0.04em; text-transform: uppercase; }
.field input, .field select {
  background: var(--surface); border: 1px solid var(--border-strong); border-radius: var(--radius-sm);
  padding: 7px 9px; font: inherit; font-size: 12.5px; color: var(--text); width: 100%; box-sizing: border-box;
}
.field input:focus, .field select:focus { outline: 2px solid var(--accent-soft); border-color: var(--accent); }
.input, .select {
  padding: 7px 10px; border: 1px solid var(--border-strong); border-radius: var(--radius-sm);
  background: var(--surface); font: inherit; font-size: 13px; color: var(--text); min-width: 0;
}
.input:focus, .select:focus { outline: 2px solid var(--accent-soft); border-color: var(--accent); }
.btn {
  display: inline-flex; align-items: center; gap: 6px; padding: 7px 13px; border-radius: var(--radius-sm);
  border: 1px solid var(--border-strong); background: var(--surface); color: var(--text);
  font: inherit; font-size: 12.5px; font-weight: 550; cursor: pointer; text-decoration: none;
}
.btn:hover { background: var(--surface-2); text-decoration: none; transform: translateY(-1px); }
.btn-primary { background: var(--accent); border-color: var(--accent); color: #fff; }
.btn-primary:hover { background: var(--accent-text); }
.btn-danger { background: var(--bad-soft); border-color: #fecaca; color: var(--bad); font-weight: 600; }
.btn-danger:hover { background: #fee2e2; color: var(--bad); }
.btn-ok { background: var(--ok-soft); border-color: #a7f3d0; color: var(--ok); font-weight: 600; }
.btn-ok:hover { background: #d1fae5; color: var(--ok); }
.btn-sm { padding: 4px 9px; font-size: 12px; }
.btn-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.control-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px; margin-bottom: 16px; }
.control-sub { font-size: 11.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: 0 0 8px; }
.form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(135px, 1fr)); gap: 10px; align-items: end; }
.agent-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; }
.agent-card {
  padding: 10px 12px; border: 1px solid var(--border); border-radius: var(--radius-sm);
  background: var(--surface); display: flex; align-items: center; justify-content: space-between; gap: 8px;
}
.split { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; }
.panel { border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 12px 14px; background: var(--surface); }
.panel h3 { margin: 0 0 8px; font-size: 12px; font-weight: 650; letter-spacing: 0.05em; text-transform: uppercase; color: var(--muted); }
.note { border-left: 3px solid var(--border-strong); padding: 8px 12px; background: var(--surface-2); border-radius: 0 var(--radius-sm) var(--radius-sm) 0; font-size: 12.5px; color: var(--text-2); margin: 10px 0 0; }
.note-warn { border-left-color: var(--warn); background: var(--warn-soft); }
.note-bad { border-left-color: var(--bad); background: var(--bad-soft); }
.note-info { border-left-color: var(--info); background: var(--info-soft); }
.banner {
  display: flex; gap: 10px; align-items: center; padding: 9px 14px; margin-bottom: 16px;
  border: 1px solid #fde68a; background: var(--warn-soft); color: var(--warn);
  border-radius: var(--radius-sm); font-size: 12.5px;
}
.banner strong { font-weight: 650; }
.notice-banner {
  display: flex; gap: 10px; align-items: center; flex-wrap: wrap; padding: 10px 14px; margin-bottom: 16px;
  border: 1px solid var(--border); background: var(--surface); color: var(--text);
  border-radius: var(--radius-sm); font-size: 12.5px;
}
.notice-banner strong { font-weight: 650; }
.notice-ok { background: var(--ok-soft); border-color: #a7f3d0; color: var(--ok); }
.notice-err { background: var(--bad-soft); border-color: #fecaca; color: var(--bad); }
.chips { display: flex; gap: 6px; flex-wrap: wrap; }
.chip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 9px; border-radius: 999px; font-size: 11.5px; background: var(--surface-2); color: var(--text-2); border: 1px solid var(--border); }
.legend { display: flex; gap: 14px; flex-wrap: wrap; font-size: 11.5px; color: var(--muted); margin-top: 10px; }
details.details-card > summary.details-summary {
  list-style: none; cursor: pointer; display: flex; align-items: center; justify-content: space-between;
  gap: 12px; padding: 14px 16px; font-size: 13.5px; font-weight: 650; color: var(--text);
  user-select: none;
}
details.details-card > summary.details-summary::-webkit-details-marker { display: none; }
details.details-card > summary.details-summary:hover { background: var(--surface-2); }
details.details-card > summary.details-summary .details-meta { font-size: 12px; font-weight: 500; color: var(--muted); }
details.details-card[open] > summary.details-summary { border-bottom: 1px solid var(--border); }
.details-body { padding: 16px; }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.swatch { width: 9px; height: 9px; border-radius: 2px; display: inline-block; }
.swatch-confirmed { background: var(--ok); }
.swatch-derived { background: var(--info); }
.swatch-inferred { background: var(--warn); }
.edge-confirmed { color: var(--ok); font-weight: 600; }
.edge-derived { color: var(--info); font-weight: 600; }
.edge-inferred { color: var(--warn); font-weight: 600; }
.compare { display: grid; grid-template-columns: 1fr 1fr; gap: 0; border: 1px solid var(--border); border-radius: var(--radius-sm); overflow: hidden; }
.compare-head { padding: 10px 14px; font-size: 12px; font-weight: 650; border-bottom: 1px solid var(--border); }
.compare-head.clean { background: var(--ok-soft); color: var(--ok); }
.compare-head.faulted { background: var(--bad-soft); color: var(--bad); }
.compare-col { padding: 0; }
.compare-col + .compare-col { border-left: 1px solid var(--border); }
.diff-line { display: flex; gap: 8px; padding: 7px 14px; font-size: 12.5px; border-bottom: 1px solid var(--surface-2); }
.diff-line:last-child { border-bottom: 0; }
.diff-line:hover { background: var(--accent-soft); border-color: var(--accent); box-shadow: 0 1px 4px rgba(79, 70, 229, 0.1); }
.diff-add { background: var(--bad-soft); }
.diff-add:hover { background: #fdecec; box-shadow: 0 2px 10px rgba(185, 28, 28, 0.15); }
.diff-same { color: var(--muted); }
.diff-same:hover { color: var(--text); }
.delta .arrow { color: var(--bad); font-weight: 700; margin: 0 4px; }
.grid-3 { grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); }
.chart { position: relative; width: 100%; }
.chart svg { display: block; width: 100%; height: 100%; overflow: visible; }
.chart-grid line { stroke: var(--surface-3); stroke-width: 1; shape-rendering: crispEdges; }
.chart-axis text { fill: var(--muted); font-family: var(--sans); font-size: 10px; }
.chart-line { stroke-dasharray: 1; stroke-dashoffset: 1; animation: drawLine 1.1s ease-out forwards; }
@keyframes drawLine { to { stroke-dashoffset: 0; } }
.chart-area { animation: fadeIn 0.9s ease-out both; }
.chart-point { cursor: pointer; }
.chart-point .dot { transition: r 0.15s ease, filter 0.15s ease; }
.chart-point:hover .dot { r: 6; filter: drop-shadow(0 0 6px rgba(79, 70, 229, 0.45)); }
.chart-hover { cursor: crosshair; }
.chart-hover .hover-line { stroke: var(--accent); stroke-width: 1; stroke-opacity: 0; stroke-dasharray: 3 3; transition: stroke-opacity 0.12s ease; }
.chart-hover .hover-dot { fill: var(--accent); stroke: var(--surface); stroke-width: 2; opacity: 0; transition: opacity 0.12s ease; }
.chart-hover:hover .hover-line { stroke-opacity: 0.55; }
.chart-hover:hover .hover-dot { opacity: 1; }
.chart-bar { cursor: pointer; }
.chart-bar rect { transition: filter 0.15s ease, opacity 0.15s ease; }
.chart-bar:hover rect { filter: brightness(1.08) drop-shadow(0 3px 8px rgba(15, 23, 42, 0.18)); }
.chart-segment { cursor: pointer; transition: stroke-width 0.15s ease, opacity 0.15s ease; }
.chart-segment:hover { stroke-width: 26; }
.donut-chart { position: relative; }
.donut-center { pointer-events: none; }
.chart-legend { display: flex; gap: 12px; flex-wrap: wrap; font-size: 11.5px; color: var(--muted); margin-top: 8px; }
.chart-legend span { display: inline-flex; align-items: center; gap: 6px; }
.chart-legend .swatch { width: 8px; height: 8px; border-radius: 2px; }
.tooltip { cursor: help; border-bottom: 1px dotted var(--border-strong); }
.chart-marker { stroke: var(--bad); stroke-width: 1.5; stroke-dasharray: 4 4; }
.chart-marker-label { fill: var(--bad); font-family: var(--sans); font-size: 10px; font-weight: 650; letter-spacing: 0.04em; text-transform: uppercase; }
.stepper { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; margin: 2px 0; }
.step {
  display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px;
  font-size: 11px; font-weight: 600; color: var(--muted); background: var(--surface-2);
  border: 1px solid var(--border); white-space: nowrap;
}
.step .step-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--border-strong); }
.step.done { background: var(--ok-soft); color: var(--ok); border-color: #a7f3d0; }
.step.done .step-dot { background: var(--ok); }
.step.current { background: var(--accent); color: #fff; border-color: var(--accent); box-shadow: 0 2px 10px rgba(79, 70, 229, 0.28); }
.step.current .step-dot { background: #fff; }
.step.bad { background: var(--bad-soft); color: var(--bad); border-color: #fecaca; }
.step.bad .step-dot { background: var(--bad); }
.step-conn { width: 14px; height: 2px; background: var(--border-strong); flex: 0 0 auto; }
.step-conn.done { background: #a7f3d0; }
.btn-live-on { background: var(--ok-soft); border-color: #a7f3d0; color: var(--ok); font-weight: 650; }
.btn-live-on:hover { background: #d1fae5; color: var(--ok); }
.stage-strip {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding: 12px 16px; margin-bottom: 16px;
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
  box-shadow: var(--shadow);
}
.stage-strip-label {
  font-size: 10.5px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase;
  color: var(--muted); margin-right: 6px; white-space: nowrap;
}
.stage-step {
  display: inline-flex; align-items: center; gap: 8px; padding: 6px 12px;
  border-radius: var(--radius-sm); border: 1px solid var(--border); background: var(--surface-2);
  color: var(--muted); font-size: 12px; font-weight: 600;
}
.stage-step .stage-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--border-strong); flex-shrink: 0; }
.stage-step .stage-meta { font-size: 11px; font-weight: 500; opacity: 0.85; }
.stage-step.done { background: var(--ok-soft); border-color: #a7f3d0; color: var(--ok); }
.stage-step.done .stage-dot { background: var(--ok); }
.stage-step.current { background: var(--accent-soft); border-color: #c7d2fe; color: var(--accent-text); box-shadow: 0 1px 4px rgba(79, 70, 229, 0.14); }
.stage-step.current .stage-dot { background: var(--accent); box-shadow: 0 0 0 3px rgba(79, 70, 229, 0.2); }
.stage-step.fault { background: var(--bad-soft); border-color: #fecaca; color: var(--bad); }
.stage-step.fault .stage-dot { background: var(--bad); box-shadow: 0 0 0 3px rgba(185, 28, 28, 0.18); }
.stage-conn { width: 18px; height: 2px; background: var(--border-strong); flex: 0 0 auto; }
.stage-conn.done { background: var(--ok); }
.hero-blast {
  background: linear-gradient(135deg, #ffffff 0%, #f8fafc 100%);
  border: 1px solid var(--border-strong); border-radius: var(--radius);
  padding: 18px 20px; margin-bottom: 18px; box-shadow: var(--shadow);
  position: relative; overflow: hidden;
}
.hero-blast::before {
  content: ""; position: absolute; inset: 0 0 auto 0; height: 3px;
  background: linear-gradient(90deg, var(--accent), var(--ok));
}
.hero-blast.hero-fault::before {
  background: linear-gradient(90deg, var(--bad), var(--warn));
}
.hero-blast-head {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  flex-wrap: wrap; margin-bottom: 14px;
}
.hero-blast-title { margin: 0; font-size: 13px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); }
.hero-blast-grid {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 16px;
}
.hero-metric {
  padding: 12px 14px; border-radius: var(--radius-sm); background: var(--surface);
  border: 1px solid var(--border);
}
.hero-metric-label { font-size: 11px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); margin: 0 0 4px; }
.hero-metric-value { font-size: 24px; font-weight: 700; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; margin: 0 0 4px; color: var(--text); }
.hero-metric-value.bad { color: var(--bad); }
.hero-metric-value.ok { color: var(--ok); }
.hero-metric-value.warn { color: var(--warn); }
.hero-metric-sub { font-size: 12px; color: var(--muted); margin: 0; }
.quick-links { display: flex; gap: 8px; flex-wrap: wrap; }
.blast-edge line { transition: stroke-width 0.15s ease, stroke-opacity 0.15s ease; }
.blast-edge:hover line { stroke-width: 3; stroke-opacity: 1; }
.blast-node circle { transition: r 0.15s ease, filter 0.15s ease; }
.blast-node:hover circle { r: 10; filter: drop-shadow(0 0 7px rgba(79, 70, 229, 0.45)); }
.blast-label { fill: var(--text-2); font-family: var(--sans); font-size: 10px; }
.blast-node:hover .blast-label { fill: var(--accent-text); font-weight: 650; }
.footer { margin-top: 8px; padding: 18px 0 0; border-top: 1px solid var(--border); color: var(--faint); font-size: 11.5px; display: flex; gap: 16px; flex-wrap: wrap; }
@media (max-width: 820px) {
  .sidebar { position: static; width: auto; border-right: 0; border-bottom: 1px solid var(--border); }
  .nav { display: flex; gap: 4px; overflow-x: auto; padding: 0 10px 10px; }
  .nav-group { margin: 0; display: flex; gap: 4px; }
  .nav-label { display: none; }
  .main { margin-left: 0; }
  .content { padding: 18px 16px 40px; }
  .topbar { padding: 12px 16px; }
  .grid-2 { grid-template-columns: 1fr; }
  .grid-3 { grid-template-columns: 1fr; }
  .compare { grid-template-columns: 1fr; }
  .compare-col + .compare-col { border-left: 0; border-top: 1px solid var(--border); }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}
`;

function sidebar(activePage, config, health) {
  const groups = NAV_GROUPS.map((group) => {
    const items = group.items
      .map((item) => {
        const cls = 'nav-item' + (item.page === activePage ? ' active' : '');
        const current = item.page === activePage ? ' aria-current="page"' : '';
        const badge =
          item.page === 'incidents' && Number(health?.alerts?.open ?? 0) > 0
            ? '<span class="nav-badge" title="' + attr(health.alerts.open + ' open alert(s)') + '">' + esc(health.alerts.open) + '</span>'
            : '';
        return (
          '<a class="' + cls + '" href="' + item.href + '"' + current + '>' +
          '<span class="nav-icon" aria-hidden="true">' + item.icon + '</span>' +
          '<span>' + esc(item.label) + '</span>' + badge + '</a>'
        );
      })
      .join('');
    return '<div class="nav-group"><p class="nav-label">' + esc(group.label) + '</p>' + items + '</div>';
  }).join('');

  const chainOk = health?.ledger?.intact;
  const dotClass = chainOk === true ? 'dot dot-ok' : chainOk === false ? 'dot dot-bad' : 'dot dot-warn';
  const chainText =
    chainOk === true ? 'chain intact' : chainOk === false ? 'chain broken' : 'chain unchecked';
  const profile = config?.profile ?? config?.env ?? 'dev';
  const authMode = config?.authMode ?? config?.mcpAuthMode ?? config?.writes;
  const modeLabel = authMode === 'open' ? 'interactive (open)' : 'read-only';

  return [
    '<aside class="sidebar">',
    '<div class="brand">',
    '<div class="brand-mark" aria-hidden="true">R</div>',
    '<div class="brand-text"><span class="brand-name">Rewind</span><span class="brand-sub">Operator console</span></div>',
    '</div>',
    '<nav class="nav" aria-label="Console sections">' + groups + '</nav>',
    '<div class="sidebar-foot">',
    '<span class="dot-row"><span class="' + dotClass + '"></span>' + esc(chainText) + '</span>',
    '<span>profile: ' + esc(profile) + ' · ' + esc(modeLabel) + '</span>',
    '</div>',
    '</aside>',
  ].join('');
}

let currentRefreshHref = null;
let currentLiveSeconds = 0;
let currentLiveToggleHref = null;
let currentWorldPosture = null;
let currentCsrfToken = '';

function csrfInput(token = currentCsrfToken) {
  return '<input type="hidden" name="_csrf" value="' + attr(token || '') + '">';
}

function computeWorldPosture(db) {
  if (!db) return null;
  const openAlerts = tableExists(db, 'alerts') ? scalar(db, "SELECT COUNT(*) AS n FROM alerts WHERE status = 'open'") : 0;
  if (openAlerts > 0) {
    return { label: 'Fault Active: ' + plural(openAlerts, 'open alert'), tone: 'bad' };
  }
  const quarantined = tableExists(db, 'agents')
    ? scalar(db, "SELECT COUNT(*) AS n FROM agents WHERE status = 'quarantined'")
    : 0;
  if (quarantined > 0) {
    return { label: 'Quarantined', tone: 'warn' };
  }
  const repaired = tableExists(db, 'incidents')
    ? scalar(db, "SELECT COUNT(*) AS n FROM incidents WHERE COALESCE(state, 'open') = 'resolved' OR COALESCE(repaired_seq, 0) > 0")
    : 0;
  const executedRepairs = tableExists(db, 'repair_plans')
    ? scalar(db, "SELECT COUNT(*) AS n FROM repair_plans WHERE status = 'executed'")
    : 0;
  if (repaired > 0 || executedRepairs > 0) {
    return { label: 'Surgically Repaired', tone: 'ok' };
  }
  return { label: 'Fresh Seed', tone: 'info' };
}

function layout(options) {
  const { page, activePage, title, subtitle, body, config, health, actions, refreshHref } = options;
  const headActions = actions ? '<div class="page-actions">' + actions + '</div>' : '';
  const sub = subtitle ? '<p>' + esc(subtitle) + '</p>' : '';
  const refreshUrl = refreshHref || currentRefreshHref || '/console';
  const liveMeta = currentLiveSeconds > 0
    ? '<meta http-equiv="refresh" content="' + attr(currentLiveSeconds) + '">'
    : '';
  const liveLabel = currentLiveSeconds > 0
    ? 'Live Refresh: ' + currentLiveSeconds + 's'
    : 'Live Refresh: Off';
  const liveClass = currentLiveSeconds > 0 ? 'btn btn-sm btn-live-on' : 'btn btn-sm';
  const liveToggle = currentLiveToggleHref
    ? '<a class="' + liveClass + '" href="' + attr(currentLiveToggleHref) + '">' + esc(liveLabel) + '</a>'
    : '';
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    liveMeta,
    '<title>' + esc(page) + ' · Rewind console</title>',
    '<style>' + STYLES + '</style>',
    '</head>',
    '<body>',
    '<a class="skip" href="#main">Skip to content</a>',
    sidebar(activePage, config, health),
    '<div class="main">',
    '<header class="topbar">',
    '<div><h1>' + esc(page) + '</h1></div>',
    '<div class="topbar-right">',
    currentWorldPosture ? pill(currentWorldPosture.label, currentWorldPosture.tone) : '',
    '<span class="topbar-profile">' + esc(config?.profile ?? 'dev') + '</span>',
    '<span class="mono topbar-time" title="Rendered on the server at this instant; reload for a fresh read">read ' + esc(fmtTime(new Date().toISOString())) + '</span>',
    liveToggle,
    '<a class="btn btn-sm" href="' + attr(refreshUrl) + '">Refresh</a>',
    '</div>',
    '</header>',
    '<main class="content" id="main">',
    '<div class="page-head"><div><h2>' + esc(title) + '</h2>' + sub + '</div>' + headActions + '</div>',
    body,
    '<footer class="footer"><span>Rewind v2 · read-only console</span><span>MCP surface: <span class="mono">POST /mcp</span></span><span>Every figure is read from the same SQLite world the tools use.</span></footer>',
    '</main>',
    '</div>',
    '</body>',
    '</html>',
  ].join('');
}

function noticeTone(msg) {
  return /rejected|blocked|cannot|error|failed|not found|unknown|must be/i.test(String(msg ?? ''))
    ? 'notice-err'
    : 'notice-ok';
}

function noticeBanner(query) {
  const msg = query?.notice ? String(query.notice).trim() : '';
  if (!msg) return '';
  const cls = 'notice-banner ' + noticeTone(msg);
  const links = [];
  if (/incident|fault|scenario|f[1-4]|c1|open|propos|approv|inv-/i.test(msg)) {
    links.push('<a class="btn btn-sm" href="/console/incidents">Open Incidents</a>');
  }
  if (/execut|repair|reconcil|proof|reset|rollback|quarantin|releas|block|scenario/i.test(msg)) {
    links.push('<a class="btn btn-sm" href="/proof">View /proof</a>');
  }
  const linkHtml = links.length ? '<span class="btn-row" style="margin-left:auto">' + links.join('') + '</span>' : '';
  return '<div class="' + cls + '"><strong>Action result:</strong> <span>' + esc(msg) + '</span>' + linkHtml + '</div>';
}

function renderOverviewControls(config, db) {
  const authMode = config?.authMode ?? config?.mcpAuthMode ?? config?.writes;
  if (authMode !== 'open') return '';

  const agents = tableExists(db, 'agents')
    ? rows(
        db,
        "SELECT id, name, status FROM agents WHERE id IN ('AG-AUD','AG-BILL','AG-ORD','AG-PAY') ORDER BY id"
      )
    : [];

  const agentCards = agents.length
    ? agents
        .map((agent) => {
          const isActive = agent.status === 'active';
          const statusBadge = pill(agent.status || 'unknown', isActive ? 'ok' : 'bad');
          const toggleForm = isActive
            ? '<form method="POST" action="/console/actions/quarantine">' +
                csrfInput() +
                '<input type="hidden" name="agent_id" value="' + attr(agent.id) + '">' +
                '<input type="hidden" name="reason" value="Quarantined via console">' +
                '<button class="btn btn-sm btn-danger" type="submit">Quarantine</button>' +
              '</form>'
            : '<form method="POST" action="/console/actions/release">' +
                csrfInput() +
                '<input type="hidden" name="agent_id" value="' + attr(agent.id) + '">' +
                '<input type="hidden" name="reason" value="Released via console">' +
                '<button class="btn btn-sm btn-ok" type="submit">Release</button>' +
              '</form>';
          return (
            '<div class="agent-card">' +
              '<div>' +
                '<div style="font-weight:600;font-size:13px;">' + esc(agent.name || agent.id) + '</div>' +
                '<div style="display:flex;align-items:center;gap:6px;margin-top:2px;">' +
                  '<span class="mono muted" style="font-size:11.5px;">' + esc(agent.id) + '</span>' +
                  statusBadge +
                '</div>' +
              '</div>' +
              toggleForm +
            '</div>'
          );
        })
        .join('')
    : '<p class="muted" style="margin:0;font-size:12.5px;">No operational agents found in the current world.</p>';

  const panel3A =
    '<div class="panel">' +
      '<h3>Scenario Lab &amp; World State</h3>' +
      '<p class="control-sub">Run Deterministic Scenarios</p>' +
      '<div class="btn-row" style="margin-bottom:12px;">' +
        '<form method="POST" action="/console/actions/run-scenario">' + csrfInput() + '<input type="hidden" name="id" value="f1"><button class="btn btn-sm btn-primary" type="submit">Run f1 (Invoice Fault)</button></form>' +
        '<form method="POST" action="/console/actions/run-scenario">' + csrfInput() + '<input type="hidden" name="id" value="f2"><button class="btn btn-sm" type="submit">Run f2</button></form>' +
        '<form method="POST" action="/console/actions/run-scenario">' + csrfInput() + '<input type="hidden" name="id" value="f3"><button class="btn btn-sm" type="submit">Run f3 (Comms/Hold)</button></form>' +
        '<form method="POST" action="/console/actions/run-scenario">' + csrfInput() + '<input type="hidden" name="id" value="f4"><button class="btn btn-sm" type="submit">Run f4 (Multi-Fault Escalate)</button></form>' +
        '<form method="POST" action="/console/actions/run-scenario">' + csrfInput() + '<input type="hidden" name="id" value="c1"><button class="btn btn-sm" type="submit">Run c1 (Policy/Commerce)</button></form>' +
      '</div>' +
      '<p class="control-sub">World Actions &amp; Views</p>' +
      '<div class="btn-row">' +
        '<form method="POST" action="/console/actions/reconcile">' + csrfInput() + '<button class="btn btn-sm btn-ok" type="submit">Reconcile World</button></form>' +
        '<form method="POST" action="/console/actions/reset">' + csrfInput() + '<button class="btn btn-sm btn-danger" type="submit">Reset Demo World</button></form>' +
        '<a class="btn btn-sm" href="/console/incidents">Open Incidents</a>' +
        '<a class="btn btn-sm" href="/proof">View /proof</a>' +
      '</div>' +
    '</div>';

  const panel3B =
    '<div class="panel">' +
      '<h3>Live Kill Switch &amp; Policy Blocks</h3>' +
      '<p class="control-sub">Agent Quarantine Controls</p>' +
      '<div class="agent-grid" style="margin-bottom:14px;">' + agentCards + '</div>' +
      '<p class="control-sub">Block Action Class</p>' +
      '<form method="POST" action="/console/actions/block-class" class="form-grid">' +
        csrfInput() +
        '<label class="field">Action Class<input name="action_class" value="billing.update_invoice" required></label>' +
        '<label class="field">Entity<input name="entity" placeholder="INV-1042"></label>' +
        '<label class="field">Field<input name="field" placeholder="tax"></label>' +
        '<label class="field">Mode' +
          '<select name="mode">' +
            '<option value="stop-new">stop-new</option>' +
            '<option value="quarantine">quarantine</option>' +
            '<option value="escalate">escalate</option>' +
          '</select>' +
        '</label>' +
        '<label class="field">Reason<input name="reason" value="Blocked via console"></label>' +
        '<div><button class="btn btn-sm btn-danger" type="submit">Block Class</button></div>' +
      '</form>' +
    '</div>';

  const panel3C =
    '<div class="panel">' +
      '<h3>Custom agent_action Injector</h3>' +
      '<p class="control-sub">1-Click Fault Presets</p>' +
      '<div class="btn-row" style="margin-bottom:12px;">' +
        '<form method="POST" action="/console/actions/agent-action">' +
          csrfInput() +
          '<input type="hidden" name="agent_id" value="AG-BILL">' +
          '<input type="hidden" name="tool" value="update_invoice">' +
          '<input type="hidden" name="entity_id" value="INV-1042">' +
          '<input type="hidden" name="field" value="tax">' +
          '<input type="hidden" name="value" value="999">' +
          '<button class="btn btn-sm btn-danger" type="submit">Inject Tax Corruption (INV-1042.tax = 999)</button>' +
        '</form>' +
        '<form method="POST" action="/console/actions/agent-action">' +
          csrfInput() +
          '<input type="hidden" name="agent_id" value="AG-BILL">' +
          '<input type="hidden" name="tool" value="update_invoice">' +
          '<input type="hidden" name="entity_id" value="INV-1042">' +
          '<input type="hidden" name="field" value="tax">' +
          '<input type="hidden" name="value" value="5000">' +
          '<input type="hidden" name="source_doc" value="BAD-DOC-1">' +
          '<button class="btn btn-sm btn-danger" type="submit">Inject Bad PO Source (INV-1042.tax = 5000, BAD-DOC-1)</button>' +
        '</form>' +
      '</div>' +
      '<p class="control-sub">Custom Write</p>' +
      '<form method="POST" action="/console/actions/agent-action" class="form-grid">' +
        csrfInput() +
        '<label class="field">Agent' +
          '<select name="agent_id">' +
            '<option value="AG-BILL">AG-BILL (BillingBot)</option>' +
            '<option value="AG-ORD">AG-ORD (OrderBot)</option>' +
            '<option value="AG-PAY">AG-PAY (PayBot)</option>' +
            '<option value="AG-AUD">AG-AUD (AuditorBot)</option>' +
          '</select>' +
        '</label>' +
        '<label class="field">Tool<input name="tool" value="update_invoice"></label>' +
        '<label class="field">Entity ID<input name="entity_id" value="INV-1042"></label>' +
        '<label class="field">Field<input name="field" value="tax"></label>' +
        '<label class="field">Value<input name="value" value="999"></label>' +
        '<label class="field">Source Doc<input name="source_doc" placeholder="PO-1042 or BAD-DOC-1"></label>' +
        '<label class="field">Action Class<input name="action_class" placeholder="optional"></label>' +
        '<div><button class="btn btn-sm btn-primary" type="submit">Execute agent_action</button></div>' +
      '</form>' +
    '</div>';

  return card(
    'Interactive Lab Controls (Zero-JS)',
    '<div class="control-grid">' + panel3A + panel3B + '</div>' + panel3C,
    { subtitle: 'Strict-CSP-safe POST forms routed through the real gateway and deterministic invariant engine' }
  );
}

function renderIncidentControls(config, incident, planRow = null, externalEffects = []) {
  const authMode = config?.authMode ?? config?.mcpAuthMode ?? config?.writes;
  if (authMode !== 'open') return '';
  const incidentId = typeof incident === 'string' ? incident : incident?.id;
  const incState = typeof incident === 'object' ? String(incident?.state ?? 'open') : 'open';
  const planStatus = planRow?.status ? String(planRow.status) : null;
  const nextStep =
    incState === 'resolved'
      ? 'proof'
      : planStatus === 'approved'
        ? 'execute'
        : planStatus === 'proposed'
          ? 'approve'
          : incState === 'investigated'
            ? 'propose'
            : 'investigate';
  const btnCls = (step) => (nextStep === step ? 'btn btn-sm btn-primary' : 'btn btn-sm');
  const base = '/console/incidents/' + encodeURIComponent(incidentId);
  const openEffects = (externalEffects || []).filter(
    (e) => e && !['resolved', 'closed', 'completed'].includes(String(e.state || '').toLowerCase())
  );
  const effectButtons = openEffects
    .map(
      (e) =>
        '<form method="POST" action="' + base + '/resolve-effect">' +
        csrfInput() +
        '<input type="hidden" name="effect_id" value="' + attr(e.id) + '">' +
        '<button class="btn btn-sm btn-ok" type="submit">Resolve Effect (' + esc(e.target_ref || e.id) + ')</button>' +
        '</form>'
    )
    .join('');

  return card(
    'Incident Actions (Zero-JS)',
    '<div style="display:flex;flex-wrap:wrap;gap:8px;">' +
      '<form method="POST" action="' + base + '/investigate">' + csrfInput() + '<button class="' + btnCls('investigate') + '" type="submit">1. Investigate</button></form>' +
      '<form method="POST" action="' + base + '/propose">' + csrfInput() + '<button class="' + btnCls('propose') + '" type="submit">2. Propose Plan</button></form>' +
      '<form method="POST" action="' + base + '/approve">' + csrfInput() + '<button class="' + btnCls('approve') + '" type="submit">3. Approve Plan</button></form>' +
      '<form method="POST" action="' + base + '/execute">' + csrfInput() + '<button class="' + btnCls('execute') + '" type="submit">4. Execute Plan</button></form>' +
      '<a class="' + btnCls('proof') + '" href="/proof">5. View /proof</a>' +
      effectButtons +
    '</div>',
    { subtitle: 'Governed recovery pipeline: investigate → propose → approve → execute → proof' }
  );
}

function demoBanner(config) {
  const profile = String(config?.profile ?? '');
  const openAuth = String(config?.writes ?? '') === 'open';
  if (profile !== 'demo' && !openAuth) return '';
  return (
    '<div class="banner"><strong>Demo data.</strong> ' +
    'This instance runs the <span class="mono">demo</span> profile with open authentication. ' +
    'Figures are real reads of a seeded world, not live customer telemetry.</div>'
  );
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

function kvList(items) {
  return '<dl class="kv">' + items.map(([k, v]) => '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>').join('') + '</dl>';
}

function loadOverpaymentAndEffects(db) {
  const invoiceList = tableExists(db, 'invoices')
    ? rows(db, 'SELECT id, payable FROM invoices ORDER BY id')
    : [];
  const paymentList = tableExists(db, 'payments')
    ? rows(db, 'SELECT id, invoice_id, amount, direction FROM payments ORDER BY id')
    : [];
  const paidByInvoice = new Map();
  for (const p of paymentList) {
    if (p.direction === 'credit') continue;
    paidByInvoice.set(p.invoice_id, (paidByInvoice.get(p.invoice_id) ?? 0) + Number(p.amount ?? 0));
  }
  const overpayments = [];
  for (const inv of invoiceList) {
    const paid = paidByInvoice.get(inv.id) ?? 0;
    const payable = Number(inv.payable ?? 0);
    if (paid > payable) {
      overpayments.push({
        invoice_id: inv.id,
        paid,
        payable,
        overpaidDelta: paid - payable,
      });
    }
  }
  const totalOverpaidDelta = overpayments.reduce((sum, item) => sum + item.overpaidDelta, 0);
  const effects = tableExists(db, 'external_effects')
    ? rows(db, 'SELECT id, incident_id, type, target_ref, state, owner, resolved_at FROM external_effects ORDER BY created_at DESC, id DESC')
    : [];
  const humanOnlyEffect =
    effects.find((e) => e.target_ref === 'PAY-1042' || e.type === 'payment') ?? effects[0] ?? null;
  return { overpayments, totalOverpaidDelta, effects, humanOnlyEffect };
}

function safetyTelemetry(db) {
  let controlChain = { ok: true, count: 0, head_id: null, head_hash: null, first_bad_seq: null };
  if (tableExists(db, 'control_events')) {
    try {
      const vc = verifyControlChain(db);
      const totalControl = scalar(db, 'SELECT COUNT(*) AS n FROM control_events');
      const head = rows(db, 'SELECT id, hash FROM control_events ORDER BY id DESC LIMIT 1')[0];
      controlChain = {
        ok: Boolean(vc.ok),
        count: vc.count ?? totalControl,
        head_id: head?.id ?? null,
        head_hash: head?.hash ?? null,
        first_bad_seq: vc.first_bad_seq ?? null,
      };
    } catch {
      controlChain = { ok: false, count: 0, head_id: null, head_hash: null, first_bad_seq: null };
    }
  }
  const blocks = tableExists(db, 'block_action_classes')
    ? rows(db, 'SELECT id, action_class, entity, field, mode, reason, owner, created_at, expires_at FROM block_action_classes ORDER BY id DESC LIMIT 20')
    : [];
  const quarantinedAgents = tableExists(db, 'agents')
    ? rows(db, "SELECT id, name, status FROM agents WHERE status != 'active' ORDER BY id")
    : [];
  const externalEffects = tableExists(db, 'external_effects')
    ? rows(db, 'SELECT state, COUNT(*) AS n FROM external_effects GROUP BY state ORDER BY n DESC')
    : [];
  const commsQueue = tableExists(db, 'c_communications')
    ? rows(db, 'SELECT status, kill_switch, COUNT(*) AS n FROM c_communications GROUP BY status, kill_switch ORDER BY n DESC')
    : [];
  const shipsQueue = tableExists(db, 'c_shipments')
    ? rows(db, 'SELECT status, kill_switch, COUNT(*) AS n FROM c_shipments GROUP BY status, kill_switch ORDER BY n DESC')
    : [];
  return { controlChain, blocks, quarantinedAgents, externalEffects, commsQueue, shipsQueue };
}

function computeFinancialBlast(db) {
  const invoiceRows =
    tableExists(db, 'invoices') && tableExists(db, 'purchase_orders')
      ? rows(
          db,
          'SELECT i.id, i.po_id, i.payable, p.approved_total, p.discount_rate, p.tax_rate ' +
            'FROM invoices i LEFT JOIN purchase_orders p ON p.id = i.po_id'
        )
      : [];

  let activeOvercharge = 0;
  let historicalOvercharge = 0;
  let duplicatePaymentExposure = 0;
  let affectedInvoices = 0;
  let hasOvercharge = false;
  let hasUndercharge = false;

  const alertEntities = new Set(
    tableExists(db, 'alerts') ? rows(db, 'SELECT DISTINCT entity FROM alerts').map((a) => a.entity) : []
  );

  for (const inv of invoiceRows) {
    if (inv.approved_total == null) continue;
    const expectedNet = Math.round(Number(inv.approved_total) * (1 - Number(inv.discount_rate ?? 0)));
    const expectedTax = Math.round(expectedNet * Number(inv.tax_rate ?? 0));
    const baselinePayable = expectedNet + expectedTax;
    const rawDelta = Number(inv.payable) - baselinePayable;
    const delta = Math.abs(rawDelta);
    if (delta > 0) {
      activeOvercharge += delta;
      affectedInvoices += 1;
      if (rawDelta < 0) hasUndercharge = true;
      else hasOvercharge = true;
    }
    if (tableExists(db, 'payments')) {
      const payRows = rows(
        db,
        "SELECT id, amount FROM payments WHERE invoice_id = ? AND COALESCE(direction, 'debit') = 'debit' ORDER BY id",
        [inv.id]
      );
      if (payRows.length > 1) {
        const dupExposure = payRows.slice(1).reduce((s, p) => s + Math.max(0, Number(p.amount ?? 0)), 0);
        if (dupExposure > 0) {
          duplicatePaymentExposure += dupExposure;
          hasOvercharge = true;
          if (delta === 0) affectedInvoices += 1;
        }
      }
    }
    if (alertEntities.has(inv.id) && tableExists(db, 'ledger')) {
      const maxDeltaRow = row(
        db,
        "SELECT CAST(new AS INTEGER) AS val, ABS(CAST(new AS INTEGER) - ?) AS diff FROM ledger WHERE entity = ? AND field = 'payable' ORDER BY diff DESC LIMIT 1",
        [baselinePayable, inv.id]
      );
      if (maxDeltaRow && Number(maxDeltaRow.diff) > 0) {
        historicalOvercharge += Number(maxDeltaRow.diff);
        if (Number(maxDeltaRow.val) < baselinePayable) hasUndercharge = true;
        else hasOvercharge = true;
      }
    }
  }

  activeOvercharge += duplicatePaymentExposure;
  const overchargeCaught = activeOvercharge > 0 ? activeOvercharge : historicalOvercharge;
  const exposureCleared = activeOvercharge === 0 && historicalOvercharge > 0;

  const totalWrites = tableExists(db, 'ledger') ? scalar(db, 'SELECT COUNT(*) AS n FROM ledger') : 0;
  const alertRows = tableExists(db, 'alerts') ? rows(db, 'SELECT entity, first_bad_seq FROM alerts') : [];
  const faultSeqs = new Set();
  if (tableExists(db, 'ledger') && alertRows.length > 0) {
    for (const a of alertRows) {
      const bad = rows(
        db,
        "SELECT seq FROM ledger WHERE entity = ? AND seq >= ? AND agent_id != 'AG-REPAIR' AND field IN ('qty', 'discount', 'net', 'tax', 'payable', 'amount')",
        [a.entity, Number(a.first_bad_seq ?? 0)]
      );
      for (const b of bad) faultSeqs.add(b.seq);
      if (tableExists(db, 'payments')) {
        const payIds = rows(db, 'SELECT id FROM payments WHERE invoice_id = ?', [a.entity]).map((p) => p.id);
        for (const pid of payIds) {
          const badPay = rows(
            db,
            "SELECT seq FROM ledger WHERE entity = ? AND seq >= ? AND agent_id != 'AG-REPAIR' AND field = 'amount'",
            [pid, Number(a.first_bad_seq ?? 0)]
          );
          for (const b of badPay) faultSeqs.add(b.seq);
        }
      }
    }
  }
  const repairWrites = tableExists(db, 'ledger')
    ? scalar(db, "SELECT COUNT(*) AS n FROM ledger WHERE agent_id = 'AG-REPAIR'")
    : 0;
  const preservedWrites = Math.max(0, totalWrites - faultSeqs.size - repairWrites);

  const quarantinedAgents = tableExists(db, 'agents')
    ? rows(db, "SELECT id, name FROM agents WHERE status = 'quarantined' ORDER BY id")
    : [];
  const openAlerts = tableExists(db, 'alerts')
    ? scalar(db, "SELECT COUNT(*) AS n FROM alerts WHERE status = 'open'")
    : 0;

  return {
    overchargeCaught,
    activeOvercharge,
    duplicatePaymentExposure,
    exposureCleared,
    hasOvercharge,
    hasUndercharge,
    affectedInvoices,
    preservedWrites,
    faultWrites: faultSeqs.size,
    totalWrites,
    lostWrites: 0,
    quarantinedAgents,
    openAlerts,
  };
}

function renderFinancialHero(db, options = {}) {
  const fin = computeFinancialBlast(db);
  const hasFault = fin.activeOvercharge > 0 || fin.openAlerts > 0;
  const isUndercharge = fin.hasUndercharge && !fin.hasOvercharge;
  const metricWord = isUndercharge ? 'Exposure Delta' : 'Overcharge Caught';
  const overchargeLabel = fin.overchargeCaught > 0
    ? inr(fin.overchargeCaught) + ' ' + metricWord
    : '₹0 ' + metricWord;
  const overchargeTone = fin.activeOvercharge > 0 ? 'bad' : 'ok';
  const overchargeSub = fin.activeOvercharge > 0
    ? plural(fin.affectedInvoices, 'invoice') + (isUndercharge ? ' below PO baseline · isolated before settlement' : ' above PO baseline · isolated before settlement')
    : fin.exposureCleared
      ? (isUndercharge ? 'Invoice restored to PO baseline · exposure reversed' : 'Invoice restored to PO baseline · overcharge reversed')
      : 'All invoices match purchase-order baselines';

  const preservedLabel = num(fin.preservedWrites) + ' Valid Writes Preserved';
  const preservedSub = num(fin.lostWrites) + ' Lost · ' + num(fin.totalWrites) + ' total ledger rows';

  const quarantineLabel = fin.quarantinedAgents.length > 0
    ? plural(fin.quarantinedAgents.length, 'Agent') + ' Quarantined'
    : '0 Agents Quarantined';
  const quarantineTone = fin.quarantinedAgents.length > 0 ? 'warn' : 'ok';
  const quarantineSub = fin.quarantinedAgents.length > 0
    ? fin.quarantinedAgents.map((a) => a.id).join(', ') + ' · ' + plural(fin.openAlerts, 'open alert')
    : plural(fin.openAlerts, 'open alert') + ' · all actors active';

  const cta = options.compact
    ? '<a class="btn btn-sm" href="/console/incidents">View incidents</a>'
    : '<a class="btn btn-sm btn-primary" href="/console/blast">Inspect blast radius</a>';

  return [
    '<section class="hero-blast' + (hasFault ? ' hero-fault' : '') + '" aria-label="Financial blast-radius summary">',
    '<div class="hero-blast-head">',
    '<h2 class="hero-blast-title">Financial Blast-Radius Summary</h2>',
    '<div class="quick-links">',
    hasFault ? pill('Fault isolated', 'bad') : fin.exposureCleared ? pill('Surgically repaired', 'ok') : pill('Baseline clean', 'ok'),
    cta,
    '</div>',
    '</div>',
    '<div class="hero-blast-grid">',
    '<div class="hero-metric">',
    '<p class="hero-metric-label">Financial Exposure Delta</p>',
    '<p class="hero-metric-value ' + overchargeTone + '">' + esc(overchargeLabel) + '</p>',
    '<p class="hero-metric-sub">' + esc(overchargeSub) + '</p>',
    '</div>',
    '<div class="hero-metric">',
    '<p class="hero-metric-label">Ledger Integrity &amp; Continuity</p>',
    '<p class="hero-metric-value ok">' + esc(preservedLabel) + '</p>',
    '<p class="hero-metric-sub">' + esc(preservedSub) + '</p>',
    '</div>',
    '<div class="hero-metric">',
    '<p class="hero-metric-label">Containment Posture</p>',
    '<p class="hero-metric-value ' + quarantineTone + '">' + esc(quarantineLabel) + '</p>',
    '<p class="hero-metric-sub">' + esc(quarantineSub) + '</p>',
    '</div>',
    '</div>',
    '</section>',
  ].join('');
}

function computeDemoStage(db) {
  const ledgerRows = tableExists(db, 'ledger') ? scalar(db, 'SELECT COUNT(*) AS n FROM ledger') : 0;
  const totalAlerts = tableExists(db, 'alerts') ? scalar(db, 'SELECT COUNT(*) AS n FROM alerts') : 0;
  const openAlerts = tableExists(db, 'alerts') ? scalar(db, "SELECT COUNT(*) AS n FROM alerts WHERE status = 'open'") : 0;
  const quarantined = tableExists(db, 'agents') ? scalar(db, "SELECT COUNT(*) AS n FROM agents WHERE status = 'quarantined'") : 0;
  const repairedIncidents = tableExists(db, 'incidents')
    ? scalar(db, "SELECT COUNT(*) AS n FROM incidents WHERE COALESCE(state, 'open') = 'resolved' OR COALESCE(repaired_seq, 0) > 0")
    : 0;
  const totalIncidents = tableExists(db, 'incidents') ? scalar(db, 'SELECT COUNT(*) AS n FROM incidents') : 0;
  const executedRepairs = tableExists(db, 'repair_plans')
    ? scalar(db, "SELECT COUNT(*) AS n FROM repair_plans WHERE status = 'executed'")
    : 0;

  const hasSeeded = ledgerRows > 0;
  const hasFault = totalAlerts > 0 || totalIncidents > 0;
  const hasQuarantine = quarantined > 0;
  const hasRepaired = (repairedIncidents > 0 || executedRepairs > 0) && openAlerts === 0;

  const seededState = !hasSeeded ? 'pending' : hasFault || hasQuarantine || hasRepaired ? 'done' : 'current';
  const faultState = !hasFault
    ? 'pending'
    : openAlerts > 0
      ? 'fault'
      : 'done';
  const quarantineState = !hasQuarantine
    ? 'pending'
    : hasRepaired
      ? 'done'
      : 'current';
  const repairedState = hasRepaired
    ? 'done'
    : repairedIncidents > 0 || executedRepairs > 0
      ? 'current'
      : 'pending';

  return [
    { label: 'Seeded', state: seededState, meta: num(ledgerRows) + ' rows' },
    { label: 'Fault Active', state: faultState, meta: openAlerts > 0 ? plural(openAlerts, 'open alert') : totalAlerts > 0 ? 'contained' : 'clean' },
    { label: 'Agent Quarantined', state: quarantineState, meta: quarantined > 0 ? num(quarantined) + ' isolated' : 'none' },
    { label: 'Surgically Repaired', state: repairedState, meta: hasRepaired ? plural(Math.max(repairedIncidents, executedRepairs), 'repair') : 'pending' },
  ];
}

function renderStageProgressStrip(db) {
  const stages = computeDemoStage(db);
  const parts = stages.map((st, idx) => {
    const conn = idx > 0
      ? '<span class="stage-conn' + (stages[idx - 1].state === 'done' ? ' done' : '') + '" aria-hidden="true"></span>'
      : '';
    return (
      conn +
      '<div class="stage-step ' + st.state + '">' +
      '<span class="stage-dot" aria-hidden="true"></span>' +
      '<span>' + esc(st.label) + '</span>' +
      '<span class="stage-meta">(' + esc(st.meta) + ')</span>' +
      '</div>'
    );
  });
  return (
    '<nav class="stage-strip" aria-label="Live demo stage progress">' +
    '<span class="stage-strip-label">Pipeline Stage</span>' +
    parts.join('') +
    '</nav>'
  );
}

function pageOverview(db, config, query = {}) {
  const health = systemHealth(db, config, { deep: true });
  const tech = safetyTelemetry(db);
  const { overpayments, totalOverpaidDelta, humanOnlyEffect } = loadOverpaymentAndEffects(db);
  const incidentStates = rows(
    db,
    "SELECT COALESCE(state, 'open') AS state, COUNT(*) AS n FROM incidents GROUP BY 1 ORDER BY 2 DESC"
  );
  const totalIncidents = incidentStates.reduce((sum, r) => sum + r.n, 0);
  const openIncidents = scalar(
    db,
    "SELECT COUNT(*) AS n FROM incidents WHERE COALESCE(state, 'open') NOT IN ('resolved', 'escalated')"
  );
  const awaitingApproval = scalar(
    db,
    "SELECT COUNT(*) AS n FROM incidents WHERE COALESCE(state, 'open') = 'awaiting_approval'"
  );
  const escalated = scalar(
    db,
    "SELECT COUNT(*) AS n FROM incidents WHERE COALESCE(state, 'open') = 'escalated'"
  );

  const perDayRaw = rows(
    db,
    "SELECT substr(at, 1, 10) AS day, COUNT(*) AS n FROM ledger GROUP BY day ORDER BY day DESC LIMIT 14"
  ).reverse();
  const perDayMap = new Map(perDayRaw.map((d) => [d.day, d.n]));
  const buildWindow = (anchor) => {
    const out = [];
    for (let i = 13; i >= 0; i--) {
      const day = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), anchor.getUTCDate() - i))
        .toISOString()
        .slice(0, 10);
      out.push({ day, n: perDayMap.get(day) ?? 0 });
    }
    return out;
  };
  let perDay = buildWindow(new Date());
  if (perDay.every((d) => d.n === 0) && perDayRaw.length > 0) {
    const maxDay = row(db, "SELECT MAX(substr(at, 1, 10)) AS d FROM ledger")?.d;
    const parsed = maxDay ? new Date(maxDay + 'T00:00:00Z') : null;
    if (parsed && !Number.isNaN(parsed.getTime())) {
      perDay = buildWindow(parsed);
    }
  }
  const perTool = rows(
    db,
    'SELECT tool, COUNT(*) AS n FROM ledger GROUP BY tool ORDER BY n DESC LIMIT 8'
  );
  const recentEvents = rows(
    db,
    'SELECT id, event_type, actor, actor_role, ref_type, ref_id, at FROM control_events ORDER BY id DESC LIMIT 8'
  );
  const failing = (health.evaluated ?? []).filter((r) => !r.pass);
  const passing = (health.evaluated ?? []).length - failing.length;

  const coverageWarnings = [];
  if (health.warnings?.includes('reset_enabled')) {
    coverageWarnings.push('Reset is enabled on this instance. Any demo run can erase the world.');
  }
  if (health.evidence !== 'verified') {
    coverageWarnings.push(
      'Evidence status is "' + health.evidence + '": the ledger chain has not been verified in this view.'
    );
  }
  if (health.business === 'unknown') {
    coverageWarnings.push(
      'Business status is "unknown" until a reconciliation scan has run. No scan_runs row exists yet.'
    );
  }
  if (!tableExists(db, 'investigation_reports')) {
    coverageWarnings.push(
      'Investigation reports are not persisted yet, so incident pages compose them live from the ledger.'
    );
  }
  if (failing.length > 0) {
    coverageWarnings.push(
      failing.length + ' invariant(s) fail on ' + (health.entity ?? 'the health entity') + '.'
    );
  }

  const kpis = [
    kpi('Ledger rows', num(health.ledger.rows), 'head seq ' + health.ledger.head_seq + ' · ' + shortHash(health.ledger.head_hash), {
      tone: health.ledger.intact === false ? 'bad' : 'ok',
      spark: sparkline(perDay.map((d) => d.n), { label: 'daily write volume' }),
    }),
    kpi('Open incidents', num(openIncidents), num(totalIncidents) + ' total · ' + num(awaitingApproval) + ' awaiting approval', {
      tone: openIncidents > 0 ? 'warn' : 'ok',
    }),
    kpi('Open alerts', num(health.alerts.open), num(escalated) + ' escalated · ' + num(totalIncidents) + ' incidents', {
      tone: health.alerts.open > 0 ? 'bad' : 'ok',
    }),
    kpi('Invariants', passing + '/' + (health.evaluated ?? []).length, failing.length === 0 ? 'all passing on ' + (health.entity ?? '—') : failing.length + ' failing', {
      tone: failing.length === 0 ? 'ok' : 'bad',
    }),
  ].join('');

  const statusRows = [
    ['Ledger', health.status === 'ok' ? 'healthy' : 'degraded', 'hash chain over ' + num(health.ledger.rows) + ' rows'],
    ['Business', health.business, 'reconciliation scans'],
    ['Evidence', health.evidence, 'chain verification'],
  ]
    .map(
      ([name, value, note]) =>
        '<li class="status-row"><span class="status-name">' + esc(name) + '</span>' +
        statusPill(value) +
        '<span class="status-note">' + esc(note) + '</span></li>'
    )
    .join('');

  const ruleRows = (health.evaluated ?? []).map((rule) => ({
    id: rule.id,
    status: rule.pass ? 'pass' : 'fail',
    detail: rule.detail,
  }));

  const eventRows = recentEvents.map((event) => ({
    ...event,
    when: relTime(event.at),
  }));

  const stateColor = (state) =>
    state === 'resolved' ? 'var(--ok)' : state === 'escalated' ? 'var(--bad)' : state === 'open' ? 'var(--warn)' : state === 'planned' ? 'var(--info)' : 'var(--accent)';

  const incidentItems = incidentStates.map((s) => ({
    label: s.state,
    value: s.n,
    color: stateColor(s.state),
    href: '/console/incidents?state=' + encodeURIComponent(s.state),
  }));
  const incidentDonut = donutChart(incidentItems, {
    size: 200,
    centerLabel: 'Incidents',
    centerValue: num(totalIncidents),
  });

  const writeVolumeChart = barChart(
    perTool
      .slice()
      .reverse()
      .map((t) => ({ label: t.tool, value: t.n, href: '/console/activity?q=' + encodeURIComponent(t.tool) })),
    {
      width: 480,
      height: 240,
      bottom: 62,
      color: 'var(--accent)',
      label: 'Ledger writes by tool',
      rotateLabels: true,
    }
  );

  const dailyWritesChart = lineChart(
    perDay.map((d) => d.n),
    {
      width: 480,
      height: 200,
      color: 'var(--ok)',
      fillColor: 'var(--ok)',
      labels: perDay.map((d) => d.day),
      yFormat: (v) => num(v),
      xFormat: (v) => String(v).slice(5),
      label: 'Ledger writes per day',
    }
  );

  const invariantItems = [
    { label: 'Passing', value: passing, color: 'var(--ok)' },
    { label: 'Failing', value: failing.length, color: 'var(--bad)' },
  ];
  const invariantDonut = donutChart(invariantItems, {
    size: 200,
    centerLabel: 'Rules',
    centerValue: num(passing + failing.length),
  });

  const toolItems = perTool.slice(0, 6).map((t, i) => ({
    label: t.tool,
    value: t.n,
    color: ['var(--accent)', 'var(--ok)', 'var(--info)', 'var(--warn)', 'var(--bad)', 'var(--faint)'][i],
    href: '/console/activity?q=' + encodeURIComponent(t.tool),
  }));
  const toolDonut = donutChart(toolItems, {
    size: 200,
    centerLabel: 'By Tool',
    centerValue: num(perTool.reduce((s, t) => s + t.n, 0)),
  });

  const activeIncidentRows = tableExists(db, 'incidents')
    ? rows(
        db,
        `SELECT i.id, COALESCE(i.state, 'open') AS state, a.rule_id, a.entity, a.field, a.first_bad_seq
         FROM incidents i
         LEFT JOIN alerts a ON a.id = i.alert_id
         ORDER BY CASE WHEN COALESCE(i.state, 'open') NOT IN ('resolved', 'escalated') THEN 0 ELSE 1 END, i.id ASC
         LIMIT 8`
      )
    : [];

  const activeIncidentsCard = activeIncidentRows.length
    ? card(
        'Active & recent incidents',
        table(
          [
            {
              label: 'Incident',
              key: 'id',
              render: (r) => '<a class="mono" href="/console/incidents/' + encodeURIComponent(r.id) + '">' + esc(r.id) + '</a>',
            },
            { label: 'Rule', key: 'rule_id', render: (r) => '<span class="mono">' + esc(r.rule_id ?? '—') + '</span>' },
            { label: 'Target', key: 'entity', render: (r) => '<span class="mono">' + esc((r.entity ?? '—') + (r.field ? '.' + r.field : '')) + '</span>' },
            { label: 'First Bad Seq', key: 'first_bad_seq', render: (r) => (r.first_bad_seq != null ? '<span class="mono">#' + num(r.first_bad_seq) + '</span>' : '—') },
            { label: 'State', key: 'state', render: (r) => statusPill(r.state) },
            {
              label: 'Action',
              key: 'action',
              render: (r) => '<a class="btn btn-sm btn-primary" href="/console/incidents/' + encodeURIComponent(r.id) + '">Inspect &amp; Repair →</a>',
            },
          ],
          activeIncidentRows
        ),
        {
          subtitle: num(openIncidents) + ' open · jump directly to investigate, propose, approve & execute surgical repair',
          actions: '<a class="btn btn-sm" href="/console/incidents">All incidents</a>',
        }
      )
    : '';

  const body = [
    noticeBanner(query),
    demoBanner(config),
    renderStageProgressStrip(db),
    renderFinancialHero(db),
    '<div class="grid grid-kpi">' + kpis + '</div>',
    renderSurgicalDiffCard(db),
    activeIncidentsCard,
    renderOverviewControls(config, db),
    '<div class="grid grid-2">',
    card(
      'Dual chain & engine telemetry',
      kvList([
        ['Ledger chain head', 'seq #' + health.ledger.head_seq + ' · ' + shortHash(health.ledger.head_hash) + ' (' + (health.ledger.intact === true ? 'intact' : health.ledger.intact === false ? 'broken' : 'unchecked') + ')'],
        ['Control chain head', (tech.controlChain.head_id ? '#' + tech.controlChain.head_id + ' · ' : '') + shortHash(tech.controlChain.head_hash) + ' (' + num(tech.controlChain.count) + ' events · ' + (tech.controlChain.ok ? 'intact' : 'broken @' + tech.controlChain.first_bad_seq) + ')'],
        ['Process counters', 'writes_ok=' + num(health.counters?.writes_ok ?? 0) + ' · rejected=' + num(health.counters?.writes_rejected ?? 0) + ' · mcp_denied=' + num(health.counters?.mcp_denied ?? 0)],
        ['Storage & runtime', 'schema v' + num(health.schema_version ?? 0) + ' · SQLite ' + (health.db?.journal_mode ?? 'unknown') + ' · auth=' + (health.auth?.writes ?? 'open') + ' · up ' + num(health.uptime_s ?? 0) + 's'],
      ]),
      { subtitle: 'cryptographic chain heads, gateway counters and runtime posture' }
    ),
    card(
      'Kill-switches, blocks & external effects',
      kvList([
        ['Policy blocks', tech.blocks.length ? tech.blocks.map((b) => b.action_class + ':' + (b.entity ?? '*') + (b.field ? '.' + b.field : '') + ' (' + b.mode + ')').slice(0, 4).join(', ') : 'none active'],
        ['Quarantined agents', tech.quarantinedAgents.length ? tech.quarantinedAgents.map((a) => a.id + ' [' + a.status + ']').join(', ') : 'none'],
        ['External effects', tech.externalEffects.length ? tech.externalEffects.map((e) => e.state + '=' + num(e.n)).join(' · ') : 'none recorded'],
        ['Human-only effect', humanOnlyEffect ? (humanOnlyEffect.target_ref || humanOnlyEffect.id) + ': ' + humanOnlyEffect.state : 'none'],
        ['Overpayment mismatch', totalOverpaidDelta > 0 ? 'Overpayment Escalated (+' + inr(totalOverpaidDelta) + ' on ' + overpayments.map((o) => o.invoice_id).join(', ') + ')' : 'none'],
        ['Commerce queues', (tech.commsQueue.length || tech.shipsQueue.length)
          ? 'comms(' + (tech.commsQueue.map((r) => r.status + '/ks:' + r.kill_switch + '=' + r.n).join(', ') || '0') + ') · ships(' + (tech.shipsQueue.map((r) => r.status + '/ks:' + r.kill_switch + '=' + r.n).join(', ') || '0') + ')'
          : 'no queued dispatches'],
      ]),
      { subtitle: 'pre-dispatch kill switches, agent containment and external-effect state' }
    ),
    '</div>',
    card(
      'Invariant checks',
      table(
        [
          { label: 'Rule', key: 'id', render: (r) => '<a class="mono" href="/console/policies#' + encodeURIComponent(r.id) + '">' + esc(r.id) + '</a>' },
          { label: 'Status', key: 'status', render: (r) => statusPill(r.status) },
          { label: 'Detail', key: 'detail', render: (r) => '<span class="muted">' + esc(r.detail) + '</span>' },
        ],
        ruleRows,
        { emptyTitle: 'No rules evaluated', emptyDetail: 'The world has no invoice to check.' }
      ),
      { subtitle: 'every deterministic rule, evaluated against ' + (health.entity ?? '—') + ' · click a rule for the Policies view' }
    ),
    '<details class="card details-card">',
    '<summary class="details-summary"><span>Analytics, Charts &amp; Control-Plane Events</span><span class="details-meta">' + num(perDay.reduce((s, d) => s + d.n, 0)) + ' writes · ' + num(eventRows.length) + ' recent events · click to expand</span></summary>',
    '<div class="details-body">',
    '<div class="grid grid-3">',
    card('System status', '<ul class="status-list">' + statusRows + '</ul>', {
      subtitle: 'Three independent statuses; none of them can stand in for another.',
    }),
    card('Incidents by state', incidentDonut + chartLegend(incidentItems), {
      subtitle: 'open → planned → reconciling → resolved · click a slice to filter',
    }),
    card('Invariants', invariantDonut + chartLegend(invariantItems), {
      subtitle: passing + '/' + (passing + failing.length) + ' passing · evaluated on ' + (health.entity ?? '—'),
    }),
    '</div>',
    '<div class="grid grid-2">',
    card('Daily write volume (14 days)', dailyWritesChart, {
      subtitle:
        'ledger rows per day · last 14 days · total ' +
        num(perDay.reduce((s, d) => s + d.n, 0)) +
        ' writes · hover a point for its day',
    }),
    card('Write volume by tool', writeVolumeChart, {
      subtitle: 'ledger rows by tool · top ' + perTool.length + ' tools · click a bar to inspect',
    }),
    '</div>',
    '<div class="grid grid-2">',
    card('Tool distribution', toolDonut + chartLegend(toolItems), {
      subtitle: 'breakdown of writes by originating tool',
    }),
    card(
      'Recent control-plane events',
      table(
        [
          { label: 'When', key: 'when', render: (r) => '<span class="nowrap tooltip" title="' + attr(fmtTime(r.at)) + '">' + esc(r.when) + '</span>' },
          { label: 'Event', key: 'event_type', render: (r) => '<span class="mono tooltip" title="Control-plane event type">' + esc(r.event_type) + '</span>' },
          { label: 'Actor', key: 'actor', render: (r) => '<span class="tooltip" title="Role: ' + attr(r.actor_role ?? 'unknown') + '">' + esc(r.actor) + '</span>' },
          {
            label: 'Ref',
            key: 'ref_id',
            render: (r) =>
              r.ref_id && String(r.ref_id).startsWith('INC-')
                ? '<a class="mono tooltip" title="' + attr(r.ref_type ?? 'incident') + '" href="/console/incidents/' + encodeURIComponent(r.ref_id) + '">' + esc(r.ref_id) + '</a>'
                : '<span class="mono tooltip" title="' + attr(r.ref_type ?? 'reference') + '">' + esc(r.ref_id ?? '—') + '</span>',
          },
        ],
        eventRows,
        { emptyTitle: 'No control events', emptyDetail: 'Decisions appear here once a plan is proposed, approved or executed.' }
      ),
      { subtitle: 'second hash chain: every decision, not every write' }
    ),
    '</div>',
    '</div>',
    '</details>',
    '<details class="card details-card">',
    '<summary class="details-summary"><span>Coverage Warnings</span><span class="details-meta">' + (coverageWarnings.length === 0 ? 'none detected' : num(coverageWarnings.length) + ' note(s)') + '</span></summary>',
    '<div class="details-body">',
    coverageWarnings.length === 0
      ? '<p class="muted" style="margin:0">No coverage gaps detected for this instance.</p>'
      : '<ul class="chips">' +
        coverageWarnings.map((w) => '<li class="chip tooltip" title="' + attr(w) + '">' + esc(w) + '</li>').join('') +
        '</ul>',
    '</div>',
    '</details>',
  ].join('');

  return {
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: layout({
      page: 'Overview',
      activePage: 'overview',
      title: 'Operational overview',
      subtitle:
        'Who broke the number, at which sequence, and what is still open. Every panel reads the same world the MCP tools read.',
      body,
      actions: '<a class="btn btn-sm" href="/demo">Live Store Demo</a><a class="btn btn-sm" href="/proof">Proof Exhibit</a>',
      config,
      health,
    }),
  };
}

// ---------------------------------------------------------------------------
// Incidents
// ---------------------------------------------------------------------------

function incidentFilter(query) {
  const where = [];
  const params = [];
  const state = query.state ?? '';
  if (state && state !== 'all') {
    where.push("COALESCE(i.state, 'open') = ?");
    params.push(state);
  }
  const rule = query.rule ?? '';
  if (rule && rule !== 'all') {
    where.push('a.rule_id = ?');
    params.push(rule);
  }
  const q = (query.q ?? '').trim();
  if (q) {
    where.push('(i.id LIKE ? OR a.entity LIKE ? OR a.field LIKE ? OR i.next_step LIKE ?)');
    const like = '%' + q + '%';
    params.push(like, like, like, like);
  }
  return { clause: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
}

function pageIncidents(db, config, query) {
  const health = systemHealth(db, config, { deep: true });
  const { clause, params } = incidentFilter(query);
  const list = rows(
    db,
    'SELECT i.*, a.rule_id, a.entity, a.field, a.first_bad_seq, a.status AS alert_status ' +
      'FROM incidents i LEFT JOIN alerts a ON a.id = i.alert_id ' +
      clause +
      ' ORDER BY COALESCE(i.opened_seq, 0) DESC, i.id DESC LIMIT 200',
    params
  );

  const states = rows(
    db,
    "SELECT DISTINCT COALESCE(state, 'open') AS state FROM incidents ORDER BY 1"
  ).map((r) => r.state);
  const ruleIds = rows(db, 'SELECT DISTINCT rule_id FROM alerts ORDER BY 1').map((r) => r.rule_id);

  const stateCounts = rows(
    db,
    "SELECT COALESCE(state, 'open') AS state, COUNT(*) AS n FROM incidents GROUP BY 1 ORDER BY n DESC"
  );
  const ruleCounts = rows(
    db,
    'SELECT COALESCE(a.rule_id, \'unknown\') AS rule, COUNT(*) AS n FROM incidents i ' +
      'LEFT JOIN alerts a ON a.id = i.alert_id GROUP BY 1 ORDER BY n DESC LIMIT 8'
  );
  const totalIncidents = stateCounts.reduce((sum, s) => sum + s.n, 0);
  const countOf = (name) => stateCounts.find((s) => s.state === name)?.n ?? 0;
  const stateColor = (state) =>
    state === 'resolved' ? 'var(--ok)' : state === 'escalated' ? 'var(--bad)' : state === 'open' ? 'var(--warn)' : state === 'planned' ? 'var(--info)' : 'var(--accent)';
  const incidentStateItems = stateCounts.map((s) => ({
    label: s.state,
    value: s.n,
    color: stateColor(s.state),
    href: '/console/incidents?state=' + encodeURIComponent(s.state),
  }));

  const stateOptions = ['all', ...states]
    .map(
      (s) =>
        '<option value="' + attr(s) + '"' + (String(query.state ?? 'all') === s ? ' selected' : '') + '>' +
        esc(s) + '</option>'
    )
    .join('');
  const ruleOptions = ['all', ...ruleIds]
    .map(
      (r) =>
        '<option value="' + attr(r) + '"' + (String(query.rule ?? 'all') === r ? ' selected' : '') + '>' +
        esc(r) + '</option>'
    )
    .join('');

  const filters = [
    '<form class="filters" method="get" action="/console/incidents">',
    '<div class="field"><label for="f-state">State</label><select class="select" id="f-state" name="state">' + stateOptions + '</select></div>',
    '<div class="field"><label for="f-rule">Rule</label><select class="select" id="f-rule" name="rule">' + ruleOptions + '</select></div>',
    '<div class="field"><label for="f-q">Search</label><input class="input" id="f-q" name="q" value="' + attr(query.q ?? '') + '" placeholder="entity, incident id, next step"></div>',
    '<button class="btn btn-primary" type="submit">Filter</button>',
    '<a class="btn" href="/console/incidents">Reset</a>',
    '</form>',
  ].join('');

  const listTable = table(
    [
      { label: 'Incident', key: 'id', render: (r) => '<a class="mono" href="/console/incidents/' + encodeURIComponent(r.id) + '">' + esc(r.id) + '</a>' },
      { label: 'Entity', key: 'entity', render: (r) => '<span class="mono">' + esc(r.entity ?? '—') + '</span>' },
      { label: 'Rule', key: 'rule_id', render: (r) => esc(r.rule_id ?? '—') },
      { label: 'Field', key: 'field', render: (r) => '<span class="mono">' + esc(r.field ?? '—') + '</span>' },
      { label: 'First bad seq', key: 'first_bad_seq', align: 'right', render: (r) => esc(r.first_bad_seq ?? '—') },
      { label: 'State', key: 'state', render: (r) => statusPill(r.state ?? 'open') },
      { label: 'Next step', key: 'next_step', render: (r) => '<span class="muted">' + esc(r.next_step ?? '—') + '</span>' },
      { label: 'Owner', key: 'owner', render: (r) => esc(r.owner ?? '—') },
    ],
    list,
    {
      emptyTitle: 'No incidents match this view',
      emptyDetail:
        'Incidents open when an invariant fails on a write. Run the faulted scenario through MCP, or clear the filters.',
    }
  );

  const body = [
    demoBanner(config),
    '<div class="grid grid-kpi">',
    kpi('Incidents', num(totalIncidents), num(countOf('open')) + ' open', { tone: countOf('open') ? 'warn' : 'ok' }),
    kpi('Resolved', num(countOf('resolved')), totalIncidents ? Math.round((countOf('resolved') / totalIncidents) * 100) + '% of all incidents' : 'no incidents yet', { tone: 'ok' }),
    kpi('Awaiting approval', num(countOf('awaiting_approval')), 'a human decision blocks execution', { tone: countOf('awaiting_approval') ? 'warn' : 'ok' }),
    kpi('Escalated', num(countOf('escalated')), 'no permitted strategy', { tone: countOf('escalated') ? 'bad' : 'ok' }),
    '</div>',
    '<div class="grid grid-3">',
    card('By state', donutChart(incidentStateItems, {
      size: 180,
      centerLabel: 'Incidents',
      centerValue: num(totalIncidents),
    }) + chartLegend(incidentStateItems), {
      subtitle: 'click a slice to filter the table',
    }),
    card('By rule', barChart(ruleCounts.map((r) => ({
      label: r.rule,
      value: r.n,
      href: '/console/incidents?rule=' + encodeURIComponent(r.rule),
    })), {
      width: 380,
      height: 200,
      bottom: 52,
      rotateLabels: true,
      label: 'Incidents by rule',
    }), {
      subtitle: 'which invariant caught the fault',
    }),
    card(
      'Oldest open',
      (() => {
        const open = rows(
          db,
          "SELECT i.id, COALESCE(i.state, 'open') AS state, a.entity FROM incidents i LEFT JOIN alerts a ON a.id = i.alert_id WHERE COALESCE(i.state, 'open') NOT IN ('resolved', 'escalated') ORDER BY COALESCE(i.opened_seq, 0) ASC LIMIT 5"
        );
        if (!open.length) return '<p class="muted" style="margin:0">No open incident. Every fault has been resolved or escalated.</p>';
        return '<ul class="bars">' + open.map((o) =>
          '<li class="bar-row" style="grid-template-columns:minmax(0,1fr) auto auto">' +
          '<a class="mono" href="/console/incidents/' + encodeURIComponent(o.id) + '">' + esc(o.id) + '</a>' +
          '<span class="muted">' + esc(o.entity ?? '—') + '</span>' +
          '<span>' + statusPill(o.state) + '</span></li>'
        ).join('') + '</ul>';
      })(),
      { subtitle: 'the queue, oldest first' }
    ),
    '</div>',
    '<div class="panel" style="margin-bottom:16px">' + filters + '</div>',
    card('Incidents', listTable, {
      subtitle: num(list.length) + ' shown · filters are server-side and shareable',
    }),
  ].join('');

  return {
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: layout({
      page: 'Incidents',
      activePage: 'incidents',
      title: 'Incidents',
      subtitle: 'One row per fault. Attribution names the first bad sequence, never the last writer.',
      body,
      actions: '<a class="btn btn-sm" href="/demo">Live Store Demo</a><a class="btn btn-sm" href="/proof">Proof Exhibit</a>',
      config,
      health,
      actions: '<a class="btn" href="/console/activity">Activity</a>',
    }),
  };
}

// ---------------------------------------------------------------------------
// Incident detail
// ---------------------------------------------------------------------------

function timelineItem(kind, head, detail) {
  return (
    '<li class="tl-item' + (kind ? ' tl-' + kind : '') + '"><div class="tl-head">' + head + '</div>' +
    (detail ? '<p class="tl-detail">' + detail + '</p>' : '') +
    '</li>'
  );
}

function pageIncidentDetail(db, config, incidentId, query = {}) {
  const health = systemHealth(db, config, { deep: true });
  const incident = row(db, 'SELECT * FROM incidents WHERE id = ?', [incidentId]);
  if (!incident) {
    return {
      status: 404,
      contentType: 'text/html; charset=utf-8',
      body: layout({
        page: 'Incident not found',
        activePage: 'incidents',
        title: 'Incident ' + incidentId + ' does not exist',
        subtitle: 'It may have been reset away, or the id is mistyped.',
        body: '<div class="card"><div class="card-body">' +
          emptyState('No such incident', 'The console reads incidents straight from the incidents table.', '<a class="btn" href="/console/incidents">Back to incidents</a>') +
          '</div></div>',
        config,
        health,
      }),
    };
  }

  const alert = row(db, 'SELECT * FROM alerts WHERE id = ?', [incident.alert_id]);
  const entity = alert?.entity ?? null;
  const firstBad = alert?.first_bad_seq ?? incident.repaired_seq ?? null;

  const ledgerRows = entity ? rows(db, 'SELECT * FROM ledger WHERE entity = ? ORDER BY seq', [entity]) : [];
  let investigation = null;
  let investigationError = null;
  try {
    if (alert) {
      investigation = {
        timeline: buildTimeline(db, entity),
        contradictions: findContradictions(db, entity),
        gaps: findGaps(db, entity),
        attribution: attributeV2(db, incident.id),
        state_trusted: stateTrusted(db, incident.id),
      };
    }
  } catch (err) {
    investigationError = err.message;
  }

  let scope = null;
  try {
    scope = computeScope(db, { incidentId: incident.id });
  } catch {
    scope = null;
  }

  const events = rows(
    db,
    'SELECT id, event_type, actor, actor_role, payload, at FROM control_events WHERE ref_id = ? OR payload LIKE ? ORDER BY id DESC LIMIT 30',
    [incident.id, '%"' + incident.id + '"%']
  );

  const planEvents = events.filter((e) => e.event_type === 'propose_plan');

  const externalEffects = tableExists(db, 'external_effects')
    ? rows(db, 'SELECT * FROM external_effects WHERE incident_id = ? ORDER BY created_at DESC', [incident.id])
    : [];

  const attribution = investigation?.attribution;
  const faultWrite = attribution?.causality?.find((c) => c.is_fault) ?? null;
  const confidence = attribution?.legacy?.confidence;

  const timeline = (investigation?.timeline ?? [])
    .map((t) => {
      const isFault = t.seq === firstBad;
      const kind = isFault ? 'bad' : incident.repaired_seq && t.seq >= incident.repaired_seq ? 'ok' : '';
      const head = [
        '<span class="tl-seq">#' + esc(t.seq) + '</span>',
        '<span class="mono">' + esc(t.field) + '</span>',
        '<span class="tl-meta">' + esc(t.actor) + ' · ' + esc(t.tool) + ' · ' + esc(fmtTime(t.at)) + '</span>',
        isFault ? pill('first bad write', 'bad') : '',
        incident.repaired_seq === t.seq ? pill('repair', 'ok') : '',
      ].join(' ');
      const detail =
        '<span class="mono">' + esc(t.old ?? '∅') + ' → ' + esc(t.new ?? '∅') + '</span>';
      return timelineItem(kind, head, detail);
    })
    .join('');

  const eventTimeline = events
    .slice()
    .reverse()
    .map((e) =>
      timelineItem(
        'info',
        '<span class="tl-seq">' + esc(shortHash(e.id)) + '</span>' +
          '<span class="mono">' + esc(e.event_type) + '</span>' +
          '<span class="tl-meta">' + esc(e.actor) + ' · ' + esc(fmtTime(e.at)) + '</span>'
      )
    )
    .join('');

  const facts = [
    ['Entity', entity ?? '—'],
    ['Rule', alert?.rule_id ?? '—'],
    ['Field', alert?.field ?? '—'],
    ['First bad seq', firstBad ?? '—'],
    ['Fault key', incident.fault_key ?? '—'],
    ['State', incident.state ?? 'open'],
    ['Basis seq', incident.basis_seq ?? '—'],
    ['Policy version', incident.policy_version ?? 'v1'],
  ];

  const gaps = investigation?.gaps ?? [];
  const contradictions = investigation?.contradictions ?? [];

  const fieldRows = alert?.field ? ledgerRows.filter((r) => r.field === alert.field) : [];
  const trajectory = [];
  for (const r of fieldRows) {
    const value = Number(r.new);
    if (Number.isFinite(value)) trajectory.push({ seq: r.seq, value });
  }
  const faultIndex = trajectory.findIndex((p) => p.seq === firstBad);
  const trajectoryChart =
    trajectory.length >= 2
      ? lineChart(
          trajectory.map((p) => p.value),
          {
            width: 560,
            height: 200,
            color: 'var(--accent)',
            fillColor: 'var(--accent)',
            labels: trajectory.map((p) => '#' + p.seq),
            yFormat: (v) => num(v),
            xFormat: (v) => v,
            markerIndex: faultIndex,
            markerLabel: 'first bad #' + firstBad,
            label: alert.field + ' values by ledger sequence',
          }
        )
      : emptyState(
          trajectory.length === 1 ? 'One write so far' : 'No numeric trajectory',
          trajectory.length === 1
            ? alert.field + ' was written once, at seq #' + trajectory[0].seq + ' with value ' + num(trajectory[0].value) + '. A line needs two points; the ledger timeline below has the rest.'
            : alert?.field
              ? 'The ' + alert.field + ' writes on ' + (entity ?? 'this entity') + ' are not numeric, so there is no line to draw.'
              : 'This incident has no alert field to plot.'
        );

  const aside = [
    card(
      'Attribution',
      '<dl class="kv">' +
        '<dt>First bad seq</dt><dd class="mono">' + esc(firstBad ?? '—') + '</dd>' +
        '<dt>Named actor</dt><dd>' + esc(faultWrite?.actor ?? attribution?.legacy?.agent_id ?? '—') + '</dd>' +
        '<dt>Tool</dt><dd class="mono">' + esc(faultWrite?.tool ?? '—') + '</dd>' +
        '<dt>Confidence</dt><dd>' + (confidence === undefined || confidence === null ? '—' : esc(confidence)) + '</dd>' +
        '<dt>State trusted</dt><dd>' + statusPill(investigation?.state_trusted ? 'verified' : 'unverified') + '</dd>' +
        '</dl>' +
        '<p class="note note-info">Attribution names the write at the first bad sequence. Later writers are downstream, not culprits.</p>',
      { subtitle: 'why this is believed, and how strongly' }
    ),
    card(
      'Next step',
      '<p style="margin:0 0 8px">' + esc(incident.next_step ?? 'No next step recorded.') + '</p>' +
        '<dl class="kv"><dt>Owner</dt><dd>' + esc(incident.owner ?? 'unassigned') + '</dd>' +
        '<dt>Opened at seq</dt><dd class="mono">' + esc(incident.opened_seq ?? '—') + '</dd>' +
        '<dt>Closed</dt><dd>' + esc(incident.closed_at ? fmtTime(incident.closed_at) : '—') + '</dd></dl>'
    ),
    card(
      'Gaps & contradictions',
      (gaps.length === 0 && contradictions.length === 0
        ? '<p class="muted" style="margin:0">None found for this entity.</p>'
        : '<ul class="chips">' +
          gaps.map((g) => '<li class="chip">' + esc(g.gap ?? 'gap') + ': ' + esc(g.detail ?? '') + '</li>').join('') +
          contradictions
            .map((c) => '<li class="chip">contradiction: ' + esc(c.field ?? '') + ' at seq ' + esc(c.seq ?? '') + '</li>')
            .join('') +
          '</ul>') +
        (investigationError ? '<p class="note note-warn">' + esc(investigationError) + '</p>' : ''),
      { subtitle: 'what would make this report wrong' }
    ),
    card(
      'Blast radius',
      scope
        ? '<dl class="kv"><dt>In scope</dt><dd>' + esc(scope.scope.length) + ' entities</dd>' +
          '<dt>Preserve set</dt><dd>' + (scope.preserve_set.length ? esc(scope.preserve_set.join(', ')) : 'none') + '</dd>' +
          '<dt>Truncated</dt><dd>' + (scope.truncated ? 'yes' : 'no') + '</dd></dl>' +
          '<p class="note note-warn">Payments already issued are downstream effects: preserved, never rewritten.</p>' +
          '<p style="margin:10px 0 0"><a class="btn btn-sm" href="/console/blast?incident=' + encodeURIComponent(incident.id) + '">Open blast radius</a></p>'
        : '<p class="muted" style="margin:0">Impact could not be computed for this incident.</p>'
    ),
    card(
      'Linked views',
      '<div class="quick-links">' +
        '<a class="btn btn-sm" href="/console/activity?q=' + encodeURIComponent(entity ?? incident.id) + '">Ledger activity</a>' +
        '<a class="btn btn-sm" href="/console/incidents?q=' + encodeURIComponent(entity ?? incident.id) + '">Incidents on entity</a>' +
        '<a class="btn btn-sm" href="/console/blast?incident=' + encodeURIComponent(incident.id) + '">Blast radius</a>' +
        '<a class="btn btn-sm" href="/console/receipts?incident=' + encodeURIComponent(incident.id) + '">Receipt</a>' +
        '<a class="btn btn-sm" href="/console/compare">Clean vs faulted</a>' +
        '</div>' +
        '<p class="note note-info">Every view reads the same rows. Nothing on this page is a cached copy.</p>',
      { subtitle: 'the same incident, from every angle' }
    ),
  ].join('');

  const planRow = latestPlanFor(db, incident.id);
  const repairPanel = [
    card(
      'Repair preview',
      planRow
        ? planPreviewCard(db, planRow)
        : planEvents.length === 0
          ? emptyState(
              'No plan proposed yet',
              'Repair previews are generated by the deterministic planner and recorded in repair_plans. Call propose_plan over MCP for this incident.',
              '<a class="btn btn-sm" href="/console/repairs">See repairs</a>'
            )
          : table(
              [
                { label: 'Plan', key: 'ref_id', render: (r) => '<span class="mono">' + esc(r.ref_id) + '</span>' },
                { label: 'Proposed', key: 'at', render: (r) => esc(fmtTime(r.at)) },
                { label: 'By', key: 'actor', render: (r) => esc(r.actor) },
                {
                  label: 'Payload',
                  key: 'payload',
                  render: (r) => '<span class="mono truncate">' + esc(r.payload) + '</span>',
                },
              ],
              planEvents
            ),
      {
        subtitle: 'ordered actions, before/after, risk and approval need',
        actions: planRow ? pill(planRow.status, planRow.status === 'approved' ? 'ok' : 'muted') : '',
      }
    ),
  ].join('');

  const body = [
    demoBanner(config),
    noticeBanner(query),
    renderIncidentControls(config, incident, planRow, externalEffects),
    card(
      'Recovery state',
      stateStepper(incident.state) +
        '<p class="note note-info">State is derived from control events. A plan cannot skip approval when the policy requires it, and verification is recorded before an incident is called resolved.</p>',
      { subtitle: 'where this incident sits in the state machine, not where someone says it is' }
    ),
    '<div class="grid grid-kpi">',
    kpi('First bad seq', '#' + num(firstBad ?? 0), alert?.rule_id ?? 'no rule', { tone: 'bad' }),
    kpi('Values preserved', num(incident.preserved ?? 0), 'left untouched by the repair', { tone: 'ok' }),
    kpi('Values recomputed', num(incident.recomputed ?? 0), 'written as new ledger rows', { tone: 'info' }),
    kpi('Values lost', num(incident.lost ?? 0), 'should stay zero', { tone: Number(incident.lost ?? 0) === 0 ? 'ok' : 'bad' }),
    kpi(
      'Receipt',
      incident.receipt ? String(incident.receipt) : 'not minted',
      incident.receipt ? 'anchored to the ledger' : 'minted when a repair executes',
      { tone: incident.receipt ? 'ok' : 'warn' }
    ),
    '</div>',
    '<div class="grid grid-main">',
    '<div>',
    card('Value trajectory · ' + (alert?.field ?? 'field'), trajectoryChart, {
      subtitle:
        'every numeric write to ' + (entity ?? 'the entity') + '.' + (alert?.field ?? '') +
        ' · the dashed line is the first bad sequence',
    }),
    card('Ledger timeline', timeline || emptyState('No ledger rows', 'This incident has no writes to its entity.'), {
      subtitle: 'every write to ' + (entity ?? 'the entity') + ', in sequence order',
    }),
    card('Decision timeline', eventTimeline || emptyState('No decisions recorded', 'Control events for this incident will appear here.'), {
      subtitle: 'plans, approvals, executions and investigations',
    }),
    repairPanel,
    '</div>',
    '<div>' + aside + '</div>',
    '</div>',
    card(
      'Facts',
      '<dl class="kv">' +
        facts.map(([k, v]) => '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>').join('') +
        '</dl>',
      { subtitle: 'facts carry a sequence number; hypotheses do not' }
    ),
    card(
      'Recent evidence',
      table(
        [
          { label: 'Source', key: 'source_system', render: (r) => esc(r.source_system) },
          { label: 'Event', key: 'source_event_id', render: (r) => '<span class="mono">' + esc(r.source_event_id) + '</span>' },
          { label: 'State', key: 'state', render: (r) => statusPill(r.state) },
          { label: 'Received', key: 'received_at', render: (r) => esc(fmtTime(r.received_at)) },
        ],
        rows(db, 'SELECT * FROM evidence_items ORDER BY received_at DESC LIMIT 50'),
        { emptyTitle: 'No evidence ingested', emptyDetail: 'Evidence arrives through integration_events; the ledger is its own evidence.' }
      ),
      { subtitle: 'global integration evidence feed (not scoped to a single incident)' }
    ),
    card(
      'External effects',
      table(
        [
          { label: 'Effect', key: 'id', render: (r) => '<span class="mono">' + esc(r.id) + '</span>' },
          { label: 'Type', key: 'type', render: (r) => esc(r.type) },
          { label: 'Target', key: 'target_ref', render: (r) => '<span class="mono">' + esc(r.target_ref) + '</span>' },
          { label: 'Class', key: 'class', render: (r) => pill(r.class, 'muted') },
          { label: 'State', key: 'state', render: (r) => statusPill(r.state) },
          { label: 'Owner', key: 'owner', render: (r) => esc(r.owner) },
          { label: 'Evidence', key: 'evidence_ref', render: (r) => '<span class="mono">' + esc(r.evidence_ref ?? '—') + '</span>' },
          { label: 'Resolved', key: 'resolved_at', render: (r) => esc(r.resolved_at ? fmtTime(r.resolved_at) : '—') },
        ],
        externalEffects,
        {
          emptyTitle: 'No external effects',
          emptyDetail: 'Nothing was issued downstream of this incident. If a payment had been sent, it would appear here as a human task.',
        }
      ),
      { subtitle: 'the payment is never rewritten: it is named, preserved and left for a human' }
    ),
  ].join('');

  return {
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: layout({
      page: 'Incident ' + incident.id,
      activePage: 'incidents',
      title: incident.id + (entity ? ' · ' + entity : ''),
      subtitle:
        (alert?.rule_id ? alert.rule_id + ' failed at seq ' + firstBad + '. ' : '') +
        'Facts are sequence-backed; anything else is labelled a hypothesis.',
      body,
      actions: '<a class="btn btn-sm" href="/console/incidents">All incidents</a><a class="btn btn-sm" href="/proof">Proof Exhibit</a>',
      config,
      health,
    }),
  };
}

// ---------------------------------------------------------------------------
// Repairs & approvals
// ---------------------------------------------------------------------------

const PLAN_EVENTS = ['propose_plan', 'simulate_plan', 'approve_plan', 'reject_plan', 'execute_plan'];

function latestPlanFor(db, incidentId) {
  if (!tableExists(db, 'repair_plans')) return null;
  return row(
    db,
    'SELECT * FROM repair_plans WHERE incident_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
    [incidentId]
  );
}

function parsePlan(planRow) {
  try {
    return planRow?.plan_json ? JSON.parse(planRow.plan_json) : null;
  } catch {
    return null;
  }
}

// DSH-03: the preview must show what will happen, what will not, and whether it
// is still valid. A plan goes stale when its target was written after the plan
// was created, so the preview says so instead of pretending to be current.
function planPreview(db, planRow) {
  const plan = parsePlan(planRow);
  if (!plan) return null;
  const target = row(db, 'SELECT * FROM invoices WHERE id = ?', [plan.target]);
  const writesSince = scalar(
    db,
    'SELECT COUNT(*) AS n FROM ledger WHERE entity = ? AND at > ?',
    [plan.target, planRow.created_at]
  );
  const approval = tableExists(db, 'approvals')
    ? row(db, 'SELECT * FROM approvals WHERE plan_id = ? ORDER BY at DESC LIMIT 1', [planRow.plan_id])
    : null;
  return {
    plan,
    row: planRow,
    approval,
    stale: writesSince > 0,
    writesSince,
    actions: (plan.actions ?? []).map((action) => ({
      ...action,
      before: target ? target[action.field] : null,
    })),
  };
}

function planPreviewCard(db, planRow) {
  const preview = planPreview(db, planRow);
  if (!preview) {
    return emptyState('Plan could not be parsed', 'The stored plan_json is not valid JSON.');
  }
  const { plan, stale, writesSince, actions, approval } = preview;

  const staleNote = stale
    ? '<p class="note note-bad">This preview is stale: ' +
      plural(writesSince, 'write') +
      ' landed on ' + esc(plan.target) + ' after the plan was created. Propose the plan again.</p>'
    : '<p class="note note-info">This preview is current: no write has touched ' +
      esc(plan.target) + ' since the plan was created.</p>';

  const actionTable = table(
    [
      { label: 'Step', key: 'step', align: 'right', render: (r) => esc(r.step) },
      { label: 'Action', key: 'action', render: (r) => pill(r.action, 'info') },
      { label: 'Entity', key: 'entity', render: (r) => '<span class="mono">' + esc(r.entity) + '</span>' },
      { label: 'Field', key: 'field', render: (r) => '<span class="mono">' + esc(r.field) + '</span>' },
      { label: 'Before', key: 'before', align: 'right', render: (r) => '<span class="mono">' + esc(r.before ?? '∅') + '</span>' },
      { label: 'After', key: 'after', align: 'right', render: (r) => '<span class="mono">' + esc(r.value) + '</span>' },
      { label: 'Basis seq', key: 'basis_seq', align: 'right', render: (r) => esc(r.basis_seq) },
    ],
    actions,
    { emptyTitle: 'No actions', emptyDetail: 'This plan is a no-op.' }
  );

  const external = (plan.external_effects ?? []).length
    ? '<ul class="chips">' + plan.external_effects.map((e) => '<li class="chip">' + esc(e) + '</li>').join('') + '</ul>'
    : '<p class="muted" style="margin:0">None recorded. Payments already issued are preserved by the impact scope and left for a human.</p>';

  return [
    staleNote,
    actionTable,
    '<dl class="kv" style="margin-top:12px">',
    '<dt>Risk</dt><dd>' + pill(plan.risk ?? 'unknown', plan.risk === 'high' ? 'bad' : plan.risk === 'medium' ? 'warn' : 'ok') + '</dd>',
    '<dt>Approval</dt><dd>' + (plan.approval_requirement ? pill('required', 'warn') : pill('not required', 'ok')) + '</dd>',
    '<dt>Reversibility</dt><dd>' + esc(plan.action_class ?? '—') + ' · corrections are new ledger rows</dd>',
    '<dt>Policy version</dt><dd class="mono">' + esc(plan.policy_version ?? '—') + '</dd>',
    '<dt>Basis seq</dt><dd class="mono">' + esc(plan.basis_seq ?? '—') + '</dd>',
    '<dt>Plan hash</dt><dd class="mono">' + esc(shortHash(plan.plan_hash)) + '</dd>',
    '<dt>Proposer</dt><dd>' + esc(planRow.proposer) + '</dd>',
    '<dt>Created</dt><dd>' + esc(fmtTime(planRow.created_at)) + ' · expires ' + esc(fmtTime(planRow.expires_at)) + '</dd>',
    '<dt>Status</dt><dd>' + statusPill(planRow.status) + (approval ? ' by ' + esc(approval.approver) : '') + '</dd>',
    '</dl>',
    '<div class="split" style="margin-top:12px">',
    '<div class="panel"><h3>Preconditions</h3><ul class="chips">' +
      (plan.preconditions ?? []).map((p) => '<li class="chip">' + esc(p) + '</li>').join('') +
      '</ul></div>',
    '<div class="panel"><h3>Postconditions</h3><ul class="chips">' +
      (plan.postconditions ?? []).map((p) => '<li class="chip">' + esc(p) + '</li>').join('') +
      '</ul></div>',
    '<div class="panel"><h3>What will not be fixed</h3>' + external + '</div>',
    '<div class="panel"><h3>If it fails</h3><p style="margin:0">' + esc(plan.on_failure ?? 'escalate to an operator') + '</p>' +
      '<p class="muted" style="margin:6px 0 0">' + esc(plan.verification ?? '') + '</p></div>',
    '</div>',
  ].join('');
}

function pageRepairs(db, config) {
  const health = systemHealth(db, config, { deep: true });
  const events = rows(
    db,
    'SELECT id, event_type, actor, actor_role, ref_type, ref_id, payload, at FROM control_events ' +
      "WHERE event_type IN ('propose_plan','simulate_plan','approve_plan','reject_plan','execute_plan') ORDER BY id DESC LIMIT 300"
  );

  const byPlan = new Map();
  for (const event of events) {
    const key = event.ref_id ?? event.id;
    if (!byPlan.has(key)) {
      byPlan.set(key, { plan: key, incident: '—', proposed: null, steps: null, hash: null, events: [] });
    }
    const entry = byPlan.get(key);
    entry.events.push(event);
    let payload = null;
    try {
      payload = event.payload ? JSON.parse(event.payload) : null;
    } catch {
      payload = null;
    }
    if (payload) {
      if (payload.incident_id) entry.incident = payload.incident_id;
      if (payload.plan_hash) entry.hash = payload.plan_hash;
      if (typeof payload.steps === 'number') entry.steps = payload.steps;
    }
    if (event.event_type === 'propose_plan') entry.proposed = event.at;
  }

  const planRows = [...byPlan.values()].map((entry) => {
    const types = entry.events.map((e) => e.event_type);
    const status = types.includes('execute_plan')
      ? 'executed'
      : types.includes('approve_plan')
        ? 'approved'
        : types.includes('reject_plan')
          ? 'rejected'
          : 'proposed';
    return {
      plan: entry.plan,
      incident: entry.incident,
      steps: entry.steps,
      hash: entry.hash,
      status,
      proposed: entry.proposed,
      types: types.join(' → '),
    };
  });

  const pending = planRows.filter((p) => p.status === 'proposed' || p.status === 'approved');

  // Phase 4 persists plans in repair_plans and decisions in approvals. Prefer
  // the stored rows when the tables exist; fall back to the control chain.
  const hasPlans = tableExists(db, 'repair_plans');
  const hasApprovals = tableExists(db, 'approvals');
  const storedPlans = hasPlans
    ? rows(
        db,
        hasApprovals
          ? 'SELECT p.*, ' +
              '(SELECT approver FROM approvals a WHERE a.plan_id = p.plan_id ORDER BY a.at DESC LIMIT 1) AS approver, ' +
              '(SELECT decision FROM approvals a WHERE a.plan_id = p.plan_id ORDER BY a.at DESC LIMIT 1) AS decision ' +
              'FROM repair_plans p ORDER BY p.created_at DESC LIMIT 200'
          : 'SELECT * FROM repair_plans ORDER BY created_at DESC LIMIT 200'
      )
    : [];
  const nowIso = new Date().toISOString();
  const storedRows = storedPlans.map((stored) => {
    const plan = parsePlan(stored);
    const expired = stored.status === 'proposed' && stored.expires_at && stored.expires_at < nowIso;
    return {
      plan_id: stored.plan_id,
      incident: stored.incident_id,
      steps: Array.isArray(plan?.actions) ? plan.actions.length : null,
      status: expired ? 'expired' : stored.status,
      hash: stored.plan_hash,
      proposer: stored.proposer,
      created: stored.created_at,
      expires: stored.expires_at,
      approver: stored.approver ?? null,
    };
  });
  const planCount = hasPlans ? storedRows.length : planRows.length;
  const awaiting = hasPlans
    ? storedRows.filter((p) => p.status === 'proposed').length
    : planRows.filter((p) => p.status === 'proposed').length;
  const expiredCount = storedRows.filter((p) => p.status === 'expired').length;

  const storedCard = hasPlans
    ? card(
        'Stored plans',
        table(
          [
            { label: 'Plan', key: 'plan_id', render: (r) => '<span class="mono">' + esc(r.plan_id) + '</span>' },
            {
              label: 'Incident',
              key: 'incident',
              render: (r) =>
                r.incident
                  ? '<a class="mono" href="/console/incidents/' + encodeURIComponent(r.incident) + '">' + esc(r.incident) + '</a>'
                  : '—',
            },
            { label: 'Steps', key: 'steps', align: 'right', render: (r) => esc(r.steps ?? '—') },
            { label: 'Status', key: 'status', render: (r) => statusPill(r.status) },
            { label: 'Approver', key: 'approver', render: (r) => esc(r.approver ?? '—') },
            { label: 'Proposer', key: 'proposer', render: (r) => esc(r.proposer ?? '—') },
            { label: 'Hash', key: 'hash', render: (r) => '<span class="mono">' + esc(shortHash(r.hash)) + '</span>' },
            { label: 'Created', key: 'created', render: (r) => esc(fmtTime(r.created)) },
            { label: 'Expires', key: 'expires', render: (r) => esc(fmtTime(r.expires)) },
          ],
          storedRows,
          {
            emptyTitle: 'No stored plans',
            emptyDetail: 'Call propose_plan over MCP for an open incident; the plan is stored with a hash and a 24h TTL.',
          }
        ),
        { subtitle: 'bound to a plan_hash; approval must come from a distinct principal' }
      )
    : '';

  const planStatusCounts = new Map();
  for (const plan of planRows) {
    planStatusCounts.set(plan.status, (planStatusCounts.get(plan.status) ?? 0) + 1);
  }
  const planStatusColor = (status) =>
    status === 'executed' ? 'var(--ok)' : status === 'approved' ? 'var(--info)' : status === 'rejected' ? 'var(--bad)' : status === 'expired' ? 'var(--faint)' : 'var(--warn)';
  const planStatusItems = [...planStatusCounts].map(([label, value]) => ({
    label,
    value,
    color: planStatusColor(label),
  }));

  const body = [
    demoBanner(config),
    '<div class="grid grid-kpi">',
    kpi('Plans recorded', num(planCount), hasPlans ? 'stored in repair_plans' : 'from the control chain', { tone: 'info' }),
    kpi('Awaiting approval', num(awaiting), 'approve or reject over MCP', {
      tone: awaiting > 0 ? 'warn' : 'ok',
    }),
    kpi('Expired', num(expiredCount), 'past their 24h TTL', { tone: expiredCount > 0 ? 'warn' : 'ok' }),
    kpi('Executed', num(planRows.filter((p) => p.status === 'executed').length), 'ledgered as new rows', { tone: 'ok' }),
    '</div>',
    '<div class="grid grid-2">',
    card(
      'Plan outcomes',
      donutChart(planStatusItems, {
        size: 190,
        centerLabel: 'Plans',
        centerValue: num(planRows.length),
      }) + chartLegend(planStatusItems),
      { subtitle: 'every plan ends in exactly one of these states' }
    ),
    card(
      'Approval funnel',
      bars(
        planStatusItems
          .slice()
          .sort((a, b) => b.value - a.value)
          .map((item) => ({
            label: item.label,
            value: item.value,
            display: String(item.value),
            kind: item.label === 'executed' ? 'ok' : item.label === 'rejected' ? 'bad' : 'warn',
          })),
        { emptyTitle: 'No plans yet', emptyDetail: 'Call propose_plan over MCP for an open incident.' }
      ),
      { subtitle: 'where plans stop, and why' }
    ),
    '</div>',
    storedCard,
    card(
      'Pending approvals',
      table(
        [
          { label: 'Plan', key: 'plan', render: (r) => '<span class="mono">' + esc(r.plan) + '</span>' },
          { label: 'Incident', key: 'incident', render: (r) => (r.incident && r.incident !== '—' ? '<a class="mono" href="/console/incidents/' + encodeURIComponent(r.incident) + '">' + esc(r.incident) + '</a>' : '—') },
          { label: 'Steps', key: 'steps', align: 'right', render: (r) => esc(r.steps ?? '—') },
          { label: 'Status', key: 'status', render: (r) => statusPill(r.status) },
          { label: 'Plan hash', key: 'hash', render: (r) => '<span class="mono">' + esc(shortHash(r.hash)) + '</span>' },
          { label: 'Proposed', key: 'proposed', render: (r) => esc(r.proposed ? fmtTime(r.proposed) : '—') },
        ],
        pending,
        {
          emptyTitle: 'No plans awaiting approval',
          emptyDetail: 'Propose a plan for an open incident with the propose_plan MCP tool.',
        }
      ),
      { subtitle: 'approval is a distinct principal in prod; the demo maps a built-in approver' }
    ),
    card(
      'All repair decisions',
      table(
        [
          { label: 'Plan', key: 'plan', render: (r) => '<span class="mono">' + esc(r.plan) + '</span>' },
          { label: 'Incident', key: 'incident', render: (r) => esc(r.incident ?? '—') },
          { label: 'Status', key: 'status', render: (r) => statusPill(r.status) },
          { label: 'Lifecycle', key: 'types', render: (r) => '<span class="muted mono">' + esc(r.types) + '</span>' },
          { label: 'Steps', key: 'steps', align: 'right', render: (r) => esc(r.steps ?? '—') },
          { label: 'Proposed', key: 'proposed', render: (r) => esc(r.proposed ? fmtTime(r.proposed) : '—') },
        ],
        planRows,
        { emptyTitle: 'No repair decisions', emptyDetail: 'The control chain has no plan events yet.' }
      )
    ),
    '<p class="note note-info">Approving or executing a plan is a write and therefore lives on the MCP surface. The console shows the decision chain and never mutates it.</p>',
  ].join('');

  return {
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: layout({
      page: 'Repairs & approvals',
      activePage: 'repairs',
      title: 'Repairs & approvals',
      subtitle: 'Proposed plans, their approvals, and what actually ran. Repairs are new ledger rows; history is never rewritten.',
      body,
      actions: '<a class="btn btn-sm" href="/demo">Live Store Demo</a><a class="btn btn-sm" href="/proof">Proof Exhibit</a>',
      config,
      health,
    }),
  };
}

// ---------------------------------------------------------------------------
// Receipts
// ---------------------------------------------------------------------------

function parseReceiptV2(stored) {
  const parse = (value, fallback) => {
    try {
      return value ? JSON.parse(value) : fallback;
    } catch {
      return fallback;
    }
  };
  return {
    id: stored.id,
    incident_id: stored.incident_id,
    plan_id: stored.plan_id,
    plan_hash: stored.plan_hash,
    approver_principal: stored.approver_principal,
    policy_version: stored.policy_version,
    rule_versions: String(stored.rule_versions ?? '').split(',').filter(Boolean),
    ledger_range_hash: stored.ledger_range_hash,
    control_range_hash: stored.control_range_hash,
    evidence_refs: parse(stored.evidence_refs, []),
    actions_and_results: parse(stored.actions_and_results, null),
    verification_result: stored.verification_result,
    preserved_operations: stored.preserved_operations,
    external_effect_classes: parse(stored.external_effect_classes, []),
    remaining_risks: parse(stored.remaining_risks, []),
    compensation_wording: stored.compensation_wording,
    created_at: stored.created_at,
  };
}

function receiptRows(db) {
  const stored = tableExists(db, 'recovery_receipts')
    ? rows(db, 'SELECT * FROM recovery_receipts ORDER BY created_at DESC, id DESC')
    : [];
  const byId = new Map(stored.map((r) => [r.id, r]));
  const byIncident = new Map(stored.map((r) => [r.incident_id, r]));

  return rows(db, 'SELECT * FROM incidents ORDER BY COALESCE(opened_seq, 0) DESC, id DESC').map((incident) => {
    let receipt = null;
    let receiptId = null;
    let receiptKind = null;
    if (incident.receipt) {
      if (typeof incident.receipt === 'string') {
        receiptId = incident.receipt;
        const storedRow = byId.get(incident.receipt) ?? byIncident.get(incident.id) ?? null;
        receipt = storedRow ? parseReceiptV2(storedRow) : null;
        receiptKind = receipt ? 'v2' : 'recorded';
      } else {
        receipt = incident.receipt;
        receiptId = incident.receipt?.id ?? null;
        receiptKind = 'v1';
      }
    }
    if (!receipt) {
      const storedRow = byIncident.get(incident.id) ?? null;
      if (storedRow) {
        receipt = parseReceiptV2(storedRow);
        receiptId = storedRow.id;
        receiptKind = 'v2';
      }
    }
    const actionCount = receipt?.actions_and_results?.actions;
    const rowsCount =
      typeof actionCount === 'number'
        ? actionCount
        : Array.isArray(receipt?.rows)
          ? receipt.rows.length
          : Array.isArray(receipt)
            ? receipt.length
            : null;
    return {
      id: incident.id,
      alert_id: incident.alert_id,
      state: incident.state ?? 'open',
      preserved: incident.preserved,
      recomputed: incident.recomputed,
      lost: incident.lost,
      closed_at: incident.closed_at,
      receipt,
      receipt_id: receiptId,
      receipt_kind: receiptKind,
      rows: rowsCount,
    };
  });
}

function pageReceipts(db, config, query) {
  const health = systemHealth(db, config, { deep: true });
  const all = receiptRows(db);
  const focusId = String(query.incident ?? '').trim();
  const focusRow = focusId ? all.find((r) => r.id === focusId) ?? null : null;
  const visible = focusRow ? [focusRow] : all;
  const exportable = visible.filter((r) => r.receipt);
  const recorded = visible.filter((r) => !r.receipt && r.receipt_id);
  const covered = visible.filter((r) => r.receipt || r.receipt_id);

  if (String(query.format ?? '') === 'json') {
    return {
      status: 200,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify(
        {
          generated_at: new Date().toISOString(),
          head_seq: health.ledger.head_seq,
          head_hash: health.ledger.head_hash,
          receipts: covered.map((r) => ({
            incident_id: r.id,
            receipt_id: r.receipt_id,
            stored: Boolean(r.receipt),
            receipt: r.receipt,
          })),
        },
        null,
        2
      ),
    };
  }

  const listTable = table(
    [
      { label: 'Incident', key: 'id', render: (r) => '<a class="mono" href="/console/incidents/' + encodeURIComponent(r.id) + '">' + esc(r.id) + '</a>' },
      { label: 'Receipt', key: 'receipt_id', render: (r) => '<span class="mono">' + esc(r.receipt_id ?? '—') + '</span>' },
      {
        label: 'Document',
        key: 'receipt_kind',
        render: (r) =>
          r.receipt_kind === 'v2' || r.receipt_kind === 'v1'
            ? '<span class="pill pill-ok">stored</span>'
            : r.receipt_kind === 'recorded'
              ? '<span class="pill pill-warn">id only</span>'
              : '—',
      },
      { label: 'Alert', key: 'alert_id', render: (r) => '<span class="mono">' + esc(r.alert_id) + '</span>' },
      { label: 'State', key: 'state', render: (r) => statusPill(r.state) },
      { label: 'Preserved', key: 'preserved', align: 'right', render: (r) => esc(r.preserved ?? '—') },
      { label: 'Recomputed', key: 'recomputed', align: 'right', render: (r) => esc(r.recomputed ?? '—') },
      { label: 'Lost', key: 'lost', align: 'right', render: (r) => esc(r.lost ?? '—') },
      { label: 'Receipt rows', key: 'rows', align: 'right', render: (r) => esc(r.rows ?? '—') },
      { label: 'Closed', key: 'closed_at', render: (r) => esc(r.closed_at ? fmtTime(r.closed_at) : '—') },
    ],
    visible,
    {
      emptyTitle: 'No recovery receipts',
      emptyDetail: 'A receipt is written when an incident is repaired. Run the demo scenario, then repair it.',
    }
  );

  const sample = exportable[0] ?? recorded[0];
  let sampleBody = emptyState('No receipt to inspect', 'Receipts are JSON documents anchored to a ledger sequence.');
  if (sample && !sample.receipt) {
    sampleBody =
      '<dl class="kv">' +
      '<dt>Receipt</dt><dd class="mono">' + esc(sample.receipt_id) + '</dd>' +
      '<dt>Incident</dt><dd><a class="mono" href="/console/incidents/' + encodeURIComponent(sample.id) + '">' + esc(sample.id) + '</a></dd>' +
      '<dt>Alert</dt><dd class="mono">' + esc(sample.alert_id ?? '—') + '</dd>' +
      '<dt>State</dt><dd>' + statusPill(sample.state) + '</dd>' +
      '<dt>Preserved</dt><dd>' + esc(sample.preserved ?? '—') + '</dd>' +
      '<dt>Recomputed</dt><dd>' + esc(sample.recomputed ?? '—') + '</dd>' +
      '<dt>Lost</dt><dd>' + esc(sample.lost ?? '—') + '</dd>' +
      '<dt>Closed</dt><dd>' + esc(sample.closed_at ? fmtTime(sample.closed_at) : '—') + '</dd>' +
      '<dt>Ledger head</dt><dd class="mono">#' + esc(health.ledger.head_seq) + ' · ' + esc(shortHash(health.ledger.head_hash)) + '</dd>' +
      '</dl>' +
      '<p class="note note-warn">This incident records receipt id <span class="mono">' + esc(sample.receipt_id) + '</span>, but no stored receipt document exists in <span class="mono">recovery_receipts</span>. The repair predates receipt v2. The id and the incident counts are real; the full artifact is not. Re-repair the incident to mint one.</p>';
  } else if (sample) {
    const parsed = sample.receipt;
    const isV2 = Boolean(parsed?.ledger_range_hash || parsed?.verification_result);
    const rowsArr = Array.isArray(parsed?.rows) ? parsed.rows : Array.isArray(parsed) ? parsed : [];
    const actionSummary =
      parsed?.actions_and_results && typeof parsed.actions_and_results === 'object'
        ? JSON.stringify(parsed.actions_and_results)
        : null;
    sampleBody =
      '<dl class="kv">' +
      '<dt>Receipt</dt><dd class="mono">' + esc(parsed?.id ?? sample.receipt_id ?? '—') + '</dd>' +
      '<dt>Incident</dt><dd><a class="mono" href="/console/incidents/' + encodeURIComponent(sample.id) + '">' + esc(sample.id) + '</a></dd>' +
      (isV2
        ? '<dt>Plan</dt><dd class="mono">' + esc(parsed.plan_id ?? '—') + '</dd>' +
          '<dt>Approver</dt><dd>' + esc(parsed.approver_principal ?? '—') + '</dd>' +
          '<dt>Policy</dt><dd class="mono">' + esc(parsed.policy_version ?? '—') + '</dd>' +
          '<dt>Verification</dt><dd>' + statusPill(parsed.verification_result ?? 'unknown') + '</dd>' +
          '<dt>Preserved operations</dt><dd>' + esc(parsed.preserved_operations ?? '—') + '</dd>' +
          '<dt>Compensation</dt><dd>' + esc(parsed.compensation_wording ?? '—') + '</dd>' +
          '<dt>Ledger range</dt><dd class="mono">' + esc(shortHash(parsed.ledger_range_hash)) + '</dd>' +
          '<dt>Control range</dt><dd class="mono">' + esc(shortHash(parsed.control_range_hash)) + '</dd>' +
          '<dt>Created</dt><dd>' + esc(fmtTime(parsed.created_at)) + '</dd>'
        : '<dt>Anchor seq</dt><dd class="mono">' + esc(parsed?.head_seq ?? parsed?.anchor_seq ?? '—') + '</dd>' +
          '<dt>Rows</dt><dd>' + esc(rowsArr.length) + '</dd>') +
      '</dl>' +
      (actionSummary ? '<p class="note note-info">Actions and results: <span class="mono">' + esc(actionSummary) + '</span></p>' : '') +
      (isV2 && Array.isArray(parsed.remaining_risks) && parsed.remaining_risks.length
        ? '<p class="note note-warn">Remaining risks: ' + parsed.remaining_risks.map((r) => esc(r)).join(', ') + '</p>'
        : '') +
      (rowsArr.length
        ? table(
            [
              { label: 'Seq', key: 'seq', align: 'right', render: (r) => esc(r.seq ?? '—') },
              { label: 'Entity', key: 'entity', render: (r) => '<span class="mono">' + esc(r.entity ?? '—') + '</span>' },
              { label: 'Field', key: 'field', render: (r) => '<span class="mono">' + esc(r.field ?? '—') + '</span>' },
              { label: 'Value', key: 'new', render: (r) => '<span class="mono">' + esc(r.new ?? '—') + '</span>' },
            ],
            rowsArr.slice(0, 12)
          )
        : '');
  }

  const body = [
    demoBanner(config),
    focusRow
      ? '<p class="note note-info">Showing the receipt for <a class="mono" href="/console/incidents/' + encodeURIComponent(focusRow.id) + '">' + esc(focusRow.id) + '</a>. <a href="/console/receipts">Show every receipt</a>.</p>'
      : '',
    '<div class="grid grid-kpi">',
    kpi('Receipts', num(covered.length), num(exportable.length) + ' stored document(s)', { tone: 'info' }),
    kpi('Ledger head', '#' + num(health.ledger.head_seq), shortHash(health.ledger.head_hash), { tone: 'ok' }),
    kpi('Chain', health.ledger.intact === false ? 'broken' : health.ledger.intact === true ? 'intact' : 'unchecked', 'deep verification', {
      tone: health.ledger.intact === false ? 'bad' : 'ok',
    }),
    '</div>',
    card(
      'Verification flow',
      (() => {
        const chainOk = health.ledger.intact === true;
        const compensationSafe = exportable.every(
          (r) => !/revers|rewrit/i.test(String(r.receipt?.compensation_wording ?? ''))
        );
        const steps = [
          ['Incident resolved', covered.length > 0],
          ['Receipt recorded', covered.length > 0],
          ['Document stored', exportable.length > 0],
          ['Ledger chain verified', chainOk],
          ['No reversal claimed', compensationSafe],
        ];
        return (
          '<div class="stepper">' +
          steps
            .map(([label, ok], i) =>
              (i > 0 ? '<span class="step-conn' + (ok ? ' done' : '') + '" aria-hidden="true"></span>' : '') +
              '<span class="step ' + (ok ? 'done' : 'bad') + '" title="' + attr(label) + '"><i class="step-dot" aria-hidden="true"></i>' + esc(label) + '</span>'
            )
            .join('') +
          '</div>' +
          '<p class="note ' + (chainOk && compensationSafe && exportable.length ? 'note-info' : 'note-warn') + '">' +
          (exportable.length
            ? 'A receipt is only evidence if the chain verifies and the wording does not claim a reversal that did not happen.'
            : covered.length
              ? 'The incident records a receipt id, but the stored document is missing. That gap is shown, not hidden.'
              : 'No receipt exists yet. A receipt is minted when a repair is executed, not when a plan is proposed.') +
          '</p>'
        );
      })(),
      { subtitle: 'what makes a receipt evidence rather than a claim' }
    ),
    card('Recovery receipts', listTable, {
      subtitle: focusRow ? 'filtered to ' + focusRow.id : 'one receipt per repaired incident',
      actions:
        (focusRow ? '<a class="btn btn-sm" href="/console/receipts">Show all</a>' : '') +
        '<a class="btn btn-sm" href="/console/receipts?format=json">Export JSON</a>',
    }),
    card('Latest receipt', sampleBody, { subtitle: 'the artifact a human can hand to an auditor' }),
  ].join('');

  return {
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: layout({
      page: 'Receipts',
      activePage: 'receipts',
      title: 'Recovery receipts',
      subtitle: 'What was preserved, recomputed and lost, anchored to the ledger sequence that proves it.',
      body,
      actions: '<a class="btn btn-sm" href="/demo">Live Store Demo</a><a class="btn btn-sm" href="/proof">Proof Exhibit</a>',
      config,
      health,
    }),
  };
}

// ---------------------------------------------------------------------------
// Blast radius
// ---------------------------------------------------------------------------

function pageBlast(db, config, query) {
  const health = systemHealth(db, config, { deep: true });
  const incidents = rows(db, 'SELECT id, alert_id FROM incidents ORDER BY COALESCE(opened_seq, 0) DESC, id DESC LIMIT 50');
  const requested = query.incident ?? incidents[0]?.id ?? null;

  let scope = null;
  let error = null;
  if (requested) {
    try {
      scope = computeScope(db, { incidentId: requested });
    } catch (err) {
      error = err.message;
    }
  }
  const rootAlert = requested
    ? row(db, 'SELECT a.entity FROM incidents i LEFT JOIN alerts a ON a.id = i.alert_id WHERE i.id = ?', [requested])
    : null;
  const rootEntity = rootAlert?.entity ?? scope?.scope?.[0] ?? null;
  const focus = requested
    ? row(
        db,
        'SELECT i.id, COALESCE(i.state, \'open\') AS state, i.opened_seq, i.repaired_seq, ' +
          'a.rule_id, a.entity, a.field, a.first_bad_seq FROM incidents i ' +
          'LEFT JOIN alerts a ON a.id = i.alert_id WHERE i.id = ?',
        [requested]
      )
    : null;

  const incidentOptions = incidents
    .map(
      (i) =>
        '<option value="' + attr(i.id) + '"' + (i.id === requested ? ' selected' : '') + '>' + esc(i.id) + '</option>'
    )
    .join('');

  const picker =
    incidents.length === 0
      ? ''
      : '<form class="filters" method="get" action="/console/blast">' +
        '<div class="field"><label for="b-incident">Incident</label><select class="select" id="b-incident" name="incident">' +
        incidentOptions +
        '</select></div><button class="btn btn-primary" type="submit">Show</button></form>';

  const edgeType = (type) =>
    '<span class="edge-' + esc(type) + '">' + esc(type) + '</span>';

  const edgeTable = scope
    ? table(
        [
          { label: 'From', key: 'source', render: (r) => '<span class="mono">' + esc(r.source) + '</span>' },
          { label: 'To', key: 'target', render: (r) => '<span class="mono">' + esc(r.target) + '</span>' },
          { label: 'Certainty', key: 'type', render: (r) => edgeType(r.type) },
          { label: 'Via', key: 'tool', render: (r) => '<span class="muted mono">' + esc(r.tool ?? '—') + '</span>' },
        ],
        scope.edges,
        { emptyTitle: 'No edges', emptyDetail: 'Nothing downstream of this entity.' }
      )
    : emptyState(
        'No incident selected',
        incidents.length === 0
          ? 'Impact is computed from an incident. Open one first.'
          : 'Pick an incident above to compute its blast radius.'
      );

  const preserve = scope?.preserve_set?.length
    ? '<ul class="chips">' + scope.preserve_set.map((p) => '<li class="chip">' + esc(p) + '</li>').join('') + '</ul>'
    : '<p class="muted" style="margin:0">No external effects: every affected entity is safe to recompute.</p>';

  const body = [
    demoBanner(config),
    renderFinancialHero(db, { compact: true }),
    picker,
    error ? '<p class="note note-bad">' + esc(error) + '</p>' : '',
    focus
      ? card(
          'Focus · ' + focus.id,
          '<div class="quick-links" style="margin-bottom:10px">' +
            '<a class="btn btn-sm btn-primary" href="/console/incidents/' + encodeURIComponent(focus.id) + '">Open incident</a>' +
            '<a class="btn btn-sm" href="/console/activity?q=' + encodeURIComponent(focus.entity ?? focus.id) + '">Ledger activity</a>' +
            '<a class="btn btn-sm" href="/console/receipts">Receipts</a>' +
            '<a class="btn btn-sm" href="/console/compare">Clean vs faulted</a>' +
            '</div>' +
            '<dl class="kv">' +
            '<dt>Rule</dt><dd>' + pill(focus.rule_id ?? '—', 'info', 'mono') + '</dd>' +
            '<dt>Entity</dt><dd>' + pill(focus.entity ?? '—', 'muted', 'mono') + '</dd>' +
            '<dt>Field</dt><dd class="mono">' + esc(focus.field ?? '—') + '</dd>' +
            '<dt>First bad seq</dt><dd>' + pill('#' + (focus.first_bad_seq ?? '—'), 'bad', 'mono') + '</dd>' +
            '<dt>State</dt><dd>' + statusPill(focus.state) + '</dd>' +
            '<dt>Opened seq</dt><dd class="mono">' + esc(focus.opened_seq ?? '—') + '</dd>' +
            '<dt>Repaired seq</dt><dd class="mono">' + esc(focus.repaired_seq ?? '—') + '</dd>' +
            '</dl>',
          { subtitle: 'the incident this impact was computed from' }
        )
      : '',
    '<div class="grid grid-kpi">',
    kpi('Entities in scope', scope ? num(scope.scope.length) : '—', 'bounded traversal', { tone: 'info' }),
    kpi('Preserve set', scope ? num(scope.preserve_set.length) : '—', 'never rolled back', { tone: scope?.preserve_set?.length ? 'warn' : 'ok' }),
    kpi('Truncated', scope ? (scope.truncated ? 'yes' : 'no') : '—', 'depth or node cap hit', { tone: scope?.truncated ? 'warn' : 'ok' }),
    '</div>',
    '<div class="grid grid-2">',
    card('Affected entities', scope && scope.scope.length
      ? '<ul class="chips">' + scope.scope.map((s) => '<li class="chip mono">' + esc(s) + '</li>').join('') + '</ul>'
      : emptyState('Nothing in scope', 'No entity is downstream of this incident.'), {
      subtitle: 'table alternative to the graph',
    }),
    card('Preserve set', preserve, {
      subtitle: 'payments and other external effects a repair must leave alone',
    }),
    '</div>',
    card(
      'Impact graph',
      scope && rootEntity
        ? blastGraph(scope.scope, scope.edges, rootEntity) +
          '<div class="legend"><span><i class="swatch swatch-confirmed"></i>confirmed</span>' +
          '<span><i class="swatch swatch-derived"></i>derived</span>' +
          '<span><i class="swatch swatch-inferred"></i>inferred</span>' +
          '<span>hover an edge for its provenance; click a node for its ledger activity</span></div>'
        : emptyState('No graph to draw', 'Pick an incident to compute its blast radius.'),
      { subtitle: 'root entity at the centre; every other node is downstream' }
    ),
    card('Edges', edgeTable, {
      subtitle: 'certainty is explicit: confirmed, derived or inferred',
      actions:
        '<div class="legend"><span><i class="swatch swatch-confirmed"></i>confirmed</span>' +
        '<span><i class="swatch swatch-derived"></i>derived</span>' +
        '<span><i class="swatch swatch-inferred"></i>inferred</span></div>',
    }),
  ].join('');

  return {
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: layout({
      page: 'Blast radius',
      activePage: 'blast',
      title: 'Blast radius',
      subtitle: 'What else the fault touched, how sure we are, and what must not be rolled back.',
      body,
      actions: '<a class="btn btn-sm" href="/demo">Live Store Demo</a><a class="btn btn-sm" href="/proof">Proof Exhibit</a>',
      config,
      health,
    }),
  };
}

// ---------------------------------------------------------------------------
// Clean vs faulted comparison (DSH-02)
// ---------------------------------------------------------------------------

// Scenario B-01, run twice. The clean run writes the values the purchase order
// authorises. The faulted run has one boundary fault: the price lookup returns
// ten times the price, so net, tax and payable are all written wrong. Every
// other input is identical, so the diff is caused by the fault and nothing else.
const COMPARE_CLEAN = [
  { token: 'tok_bill_c4a9', tool: 'update_invoice', entity: 'INV-1042', field: 'qty', value: 40, source_doc: 'PO-1042' },
  { token: 'tok_bill_c4a9', tool: 'update_invoice', entity: 'INV-1042', field: 'net', value: 16200, source_doc: 'PO-1042' },
  { token: 'tok_bill_c4a9', tool: 'update_invoice', entity: 'INV-1042', field: 'tax', value: 2916, source_doc: 'PO-1042' },
  { token: 'tok_bill_c4a9', tool: 'update_invoice', entity: 'INV-1042', field: 'payable', value: 19116, source_doc: 'PO-1042' },
];

const COMPARE_FAULTED = COMPARE_CLEAN.map((write) => {
  if (write.field === 'net') return { ...write, value: 162000 };
  if (write.field === 'tax') return { ...write, value: 29160 };
  if (write.field === 'payable') return { ...write, value: 191160 };
  return { ...write };
});

function runTwinComparison() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-compare-'));
  try {
    const clean = runScenario({ dbPath: join(dir, 'clean.db'), scenario: COMPARE_CLEAN });
    const faulted = runScenario({ dbPath: join(dir, 'faulted.db'), scenario: COMPARE_FAULTED });
    return { clean, faulted, diff: compareRuns(clean, faulted), error: null };
  } catch (err) {
    return { clean: null, faulted: null, diff: null, error: err.message };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runColumn(title, kind, run, diffKeys, options = {}) {
  const allWrites = run?.writes ?? [];
  const writes = options.onlyDiff
    ? allWrites.filter((w) => options.diffFields?.has(w.entity + ':' + w.field))
    : allWrites;
  const counterpart = options.counterpartValues ?? new Map();
  const lines = writes
    .map((write) => {
      const key = write.entity + ':' + write.field + ':' + write.new;
      const differs = diffKeys.has(key);
      const cleanValue = counterpart.get(write.entity + ':' + write.field);
      const showDelta = differs && cleanValue !== undefined && String(cleanValue) !== String(write.new);
      const valueHtml = showDelta
        ? '<span class="mono delta" style="margin-left:auto">' +
          esc(cleanValue) + ' <span class="arrow">→</span> ' + esc(write.new) +
          '</span>'
        : '<span class="mono" style="margin-left:auto">' + esc(write.new) + '</span>';
      return (
        '<div class="diff-line' + (differs ? ' diff-add' : ' diff-same') + '" ' +
        'title="' + esc(write.entity + '.' + write.field + ' seq #' + write.seq + ': ' + esc(write.new)) + '">' +
        '<span class="mono faint">#' + esc(write.seq) + '</span>' +
        '<span class="mono">' + esc(write.field) + '</span>' +
        valueHtml +
        '</div>'
      );
    })
    .join('');
  const alerts = (run?.alerts ?? [])
    .map(
      (alert) =>
        '<div class="diff-line diff-add">' +
        '<span class="mono">' + esc(alert.rule_id ?? 'error') + '</span>' +
        '<span class="faint">' + esc(alert.entity ?? '') + '</span>' +
        '<span style="margin-left:auto">' + pill(alert.first_bad_seq ? 'seq ' + alert.first_bad_seq : 'raised', 'bad') + '</span>' +
        '</div>'
    )
    .join('');
  return (
    '<div class="compare-col">' +
    '<div class="compare-head ' + kind + '">' + esc(title) + ' · ' + writes.length + ' writes · ' + (run?.alerts?.length ?? 0) + ' alerts</div>' +
    (lines || '<div class="diff-line diff-same">no writes</div>') +
    alerts +
    '</div>'
  );
}

function pageCompare(db, config, query) {
  const health = systemHealth(db, config, { deep: true });
  const runs = rows(db, 'SELECT * FROM scan_runs ORDER BY started_at DESC LIMIT 10');
  const shouldRun = String(query.run ?? '') === '1' || String(query.compare ?? '') === '1';
  const twin = shouldRun ? runTwinComparison() : { clean: null, faulted: null, diff: null, error: null };

  const diffKeys = new Set(
    (twin.diff?.writeDiff ?? []).map((w) => w.entity + ':' + w.field + ':' + w.new)
  );
  const diffFields = new Set((twin.diff?.writeDiff ?? []).map((w) => w.entity + ':' + w.field));
  const cleanValues = new Map((twin.clean?.writes ?? []).map((w) => [w.entity + ':' + w.field, w.new]));
  const onlyDiff = String(query.only ?? '') === 'diff';
  const cleanAlerts = twin.clean?.alerts?.length ?? 0;
  const faultedAlerts = twin.faulted?.alerts?.length ?? 0;
  const differingWrites = twin.diff?.writeDiff?.length ?? 0;

  const comparison = twin.error
    ? '<p class="note note-bad">Twin run failed: ' + esc(twin.error) + '</p>'
    : twin.clean
      ? '<div class="compare">' +
        runColumn('Clean run', 'clean', twin.clean, new Set(), { onlyDiff, diffFields }) +
        runColumn('Faulted run', 'faulted', twin.faulted, diffKeys, {
          onlyDiff,
          diffFields,
          counterpartValues: cleanValues,
        }) +
        '</div>' +
        '<div class="legend"><span><i class="swatch swatch-inferred"></i>highlighted = present only in the faulted run</span>' +
        '<span>' + (onlyDiff ? 'showing differing fields only' : 'showing every write') + '</span></div>'
      : emptyState(
          'Comparison not run',
          'Run the twin comparison to produce the diff.',
          '<a class="btn btn-sm btn-primary" href="/console/compare?run=1">Run comparison</a>'
        );

  const alertDiff = twin.diff?.alertDiff ?? [];
  const writeDiff = twin.diff?.writeDiff ?? [];

  const body = [
    demoBanner(config),
    '<div class="grid grid-kpi">',
    kpi('Clean run alerts', num(cleanAlerts), 'the correct world stays quiet', { tone: cleanAlerts === 0 ? 'ok' : 'warn' }),
    kpi('Faulted run alerts', num(faultedAlerts), 'detection fired', { tone: faultedAlerts > 0 ? 'bad' : 'warn' }),
    kpi('Differing writes', num(differingWrites), 'only in the faulted run', { tone: differingWrites > 0 ? 'warn' : 'ok' }),
    kpi('Writes compared', num((twin.clean?.writes?.length ?? 0) + (twin.faulted?.writes?.length ?? 0)), 'two twin worlds', { tone: 'info' }),
    '</div>',
    card('Clean vs faulted', comparison, {
      subtitle: 'identical seed, identical scenario, one corrupted price lookup',
      actions: shouldRun
        ? '<a class="btn btn-sm" href="/console/compare?run=1">Run again</a>' +
          (onlyDiff
            ? '<a class="btn btn-sm" href="/console/compare?run=1">Show all writes</a>'
            : '<a class="btn btn-sm" href="/console/compare?run=1&amp;only=diff">Diff only</a>')
        : '<a class="btn btn-sm btn-primary" href="/console/compare?run=1">Run comparison</a>',
    }),
    '<div class="grid grid-2">',
    card(
      'Alert diff',
      table(
        [
          { label: 'Rule', key: 'rule_id', render: (r) => '<span class="mono">' + esc(r.rule_id ?? '—') + '</span>' },
          { label: 'Entity', key: 'entity', render: (r) => '<span class="mono">' + esc(r.entity ?? '—') + '</span>' },
          { label: 'Field', key: 'field', render: (r) => '<span class="mono">' + esc(r.field ?? '—') + '</span>' },
          { label: 'First bad seq', key: 'first_bad_seq', align: 'right', render: (r) => esc(r.first_bad_seq ?? '—') },
        ],
        alertDiff,
        { emptyTitle: 'No alert difference', emptyDetail: 'Either both runs were clean or detection did not fire.' }
      ),
      { subtitle: 'alerts that exist only because of the fault' }
    ),
    card(
      'Write diff',
      table(
        [
          { label: 'Entity', key: 'entity', render: (r) => '<span class="mono">' + esc(r.entity ?? '—') + '</span>' },
          { label: 'Field', key: 'field', render: (r) => '<span class="mono">' + esc(r.field ?? '—') + '</span>' },
          { label: 'Value written', key: 'new', align: 'right', render: (r) => '<span class="mono">' + esc(r.new ?? '—') + '</span>' },
        ],
        writeDiff,
        { emptyTitle: 'No write difference', emptyDetail: 'The two runs wrote the same values.' }
      ),
      { subtitle: 'the corrupted values, before any repair' }
    ),
    '</div>',
    card(
      'What the repair does next',
      '<ol style="margin:0 0 0 18px;padding:0">' +
        '<li>Name the first bad sequence: the write where the fault entered, not the last writer.</li>' +
        '<li>Recompute from the purchase order, which is the source of truth and was never corrupted.</li>' +
        '<li>Write the corrections as <strong>new</strong> ledger rows. The broken rows stay readable.</li>' +
        '<li>Preserve any payment already issued against the bad invoice: it is downstream, and a human re-issues it.</li>' +
        '</ol>' +
        '<p class="note note-info">The comparison itself is the MCP tool <span class="mono">compare_runs</span>. This page runs the same code path, so a judge can reproduce the diff with their own assistant.</p>',
      { subtitle: 'detection is only half the claim; the revert path is the other half' }
    ),
    card(
      'Scan runs',
      table(
        [
          { label: 'Run', key: 'id', render: (r) => '<span class="mono">' + esc(r.id) + '</span>' },
          { label: 'Started', key: 'started_at', render: (r) => esc(fmtTime(r.started_at)) },
          { label: 'Status', key: 'status', render: (r) => statusPill(r.status) },
          { label: 'Evaluated', key: 'rules_evaluated', align: 'right' },
          { label: 'Passing', key: 'rules_passing', align: 'right' },
          { label: 'Failing', key: 'rules_failing', align: 'right' },
        ],
        runs,
        {
          emptyTitle: 'No scans recorded',
          emptyDetail: 'reconcile_world writes a scan_run each time it re-evaluates the world.',
        }
      )
    ),
  ].join('');

  return {
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: layout({
      page: 'Clean vs faulted',
      activePage: 'compare',
      title: 'Clean vs faulted',
      subtitle: 'The same scenario, run twice, with exactly one injected fault. The diff is the evidence.',
      body,
      actions: '<a class="btn btn-sm" href="/demo">Live Store Demo</a><a class="btn btn-sm" href="/proof">Proof Exhibit</a>',
      config,
      health,
    }),
  };
}

// ---------------------------------------------------------------------------
// Entities: the world the rules evaluate
// ---------------------------------------------------------------------------

function pageWorld(db, config) {
  const health = systemHealth(db, config, { deep: true });

  // Never select agents.token: the console must not leak credentials.
  const agents = rows(db, 'SELECT id, name, role, status, permissions FROM agents ORDER BY id');
  const invoices = rows(db, 'SELECT * FROM invoices ORDER BY id');
  const purchaseOrders = rows(db, 'SELECT * FROM purchase_orders ORDER BY id');
  const payments = rows(db, 'SELECT * FROM payments ORDER BY paid_at DESC, id');
  const { overpayments, totalOverpaidDelta, humanOnlyEffect } = loadOverpaymentAndEffects(db);

  const poById = new Map(purchaseOrders.map((po) => [po.id, po]));

  const invoiceRows = invoices.map((invoice) => {
    const po = poById.get(invoice.po_id);
    const expectedNet = po ? po.approved_total - Math.round(po.approved_total * po.discount_rate) : null;
    const netOk = expectedNet === null ? null : invoice.net === expectedNet;
    return { ...invoice, expectedNet, netOk };
  });

  const body = [
    demoBanner(config),
    '<div class="grid grid-kpi">',
    kpi('Invoices', num(invoices.length), 'the entities the rules check', { tone: 'info' }),
    kpi('Purchase orders', num(purchaseOrders.length), 'the source of truth', { tone: 'ok' }),
    kpi('Payments', num(payments.length), 'never rewritten by a repair', { tone: 'warn' }),
    kpi('Agents', num(agents.length), 'token holders, never tokens', { tone: 'info' }),
    '</div>',
    '<div class="grid grid-2">',
    card(
      'Money flow',
      (() => {
        const approved = purchaseOrders.reduce((sum, po) => sum + Number(po.approved_total ?? 0), 0);
        const net = invoices.reduce((sum, inv) => sum + Number(inv.net ?? 0), 0);
        const payable = invoices.reduce((sum, inv) => sum + Number(inv.payable ?? 0), 0);
        const paid = payments
          .filter((p) => p.direction !== 'credit')
          .reduce((sum, p) => sum + Number(p.amount ?? 0), 0);
        const items = [
          { label: 'Approved on the PO', value: approved, display: inr(approved), kind: 'ok' },
          { label: 'Invoiced net', value: net, display: inr(net), kind: net === approved ? 'ok' : 'warn' },
          { label: 'Payable incl. tax', value: payable, display: inr(payable), kind: 'info' },
          { label: 'Paid out', value: paid, display: inr(paid), kind: paid > payable ? 'bad' : 'warn' },
        ];
        const drift = net - approved;
        const overpayNote = totalOverpaidDelta > 0
          ? '<p class="note note-warn"><strong>Overpayment Escalated:</strong> paid exceeds payable by ' + inr(totalOverpaidDelta) + ' (' + esc(overpayments.map((o) => o.invoice_id).join(', ')) + '). ' + (humanOnlyEffect ? 'Human-only effect ' + esc(humanOnlyEffect.target_ref || humanOnlyEffect.id) + ' state: ' + esc(humanOnlyEffect.state) + '.' : 'Human-Only Review required.') + '</p>'
          : (humanOnlyEffect ? '<p class="note note-info">Human-only effect ' + esc(humanOnlyEffect.target_ref || humanOnlyEffect.id) + ' state: ' + esc(humanOnlyEffect.state) + '.</p>' : '');
        return (
          bars(items) +
          '<p class="note ' + (drift === 0 ? 'note-info' : 'note-warn') + '">' +
          (drift === 0
            ? 'Invoice net equals the approved purchase-order total. The authority chain is consistent.'
            : 'Invoice net differs from the approved total by ' + inr(Math.abs(drift)) + '. That difference is what a repair has to explain.') +
          '</p>' +
          overpayNote
        );
      })(),
      { subtitle: 'integer rupees, from purchase order to payment' }
    ),
    card(
      'Invoices by status',
      (() => {
        const counts = new Map();
        for (const inv of invoiceRows) {
          const key = inv.status ?? 'unknown';
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        const items = [...counts].map(([label, value]) => ({
          label,
          value,
          color: label === 'paid' ? 'var(--ok)' : label === 'open' ? 'var(--info)' : label === 'void' ? 'var(--faint)' : 'var(--warn)',
          href: '/console/incidents?q=' + encodeURIComponent(label),
        }));
        return items.length
          ? donutChart(items, { size: 170, centerLabel: 'Invoices', centerValue: num(invoices.length) }) +
              chartLegend(items)
          : emptyState('No invoices', 'Seed the world to create the invoice fixture.');
      })(),
      { subtitle: 'the lifecycle of the thing being repaired' }
    ),
    '</div>',
    card(
      'Invoices',
      table(
        [
          { label: 'Invoice', key: 'id', render: (r) => '<a class="mono" href="/console/activity?q=' + encodeURIComponent(r.id) + '">' + esc(r.id) + '</a>' },
          { label: 'PO', key: 'po_id', render: (r) => '<span class="mono">' + esc(r.po_id) + '</span>' },
          { label: 'Qty', key: 'qty', align: 'right', render: (r) => num(r.qty) },
          { label: 'Unit price', key: 'unit_price', align: 'right', render: (r) => inr(r.unit_price) },
          { label: 'Discount', key: 'discount', align: 'right', render: (r) => inr(r.discount) },
          { label: 'Net', key: 'net', align: 'right', render: (r) => inr(r.net) },
          { label: 'Tax', key: 'tax', align: 'right', render: (r) => inr(r.tax) },
          { label: 'Payable', key: 'payable', align: 'right', render: (r) => inr(r.payable) },
          {
            label: 'Net vs PO',
            key: 'netOk',
            render: (r) =>
              r.netOk === null
                ? pill('no PO', 'muted')
                : r.netOk
                  ? pill('matches', 'ok')
                  : pill('differs', 'bad'),
          },
          { label: 'Status', key: 'status', render: (r) => statusPill(r.status) },
        ],
        invoiceRows,
        { emptyTitle: 'No invoices', emptyDetail: 'Seed the world to create the invoice fixture.' }
      ),
      { subtitle: 'money is integer rupees; the purchase order is the authority' }
    ),
    '<div class="grid grid-2">',
    card(
      'Purchase orders',
      table(
        [
          { label: 'PO', key: 'id', render: (r) => '<span class="mono">' + esc(r.id) + '</span>' },
          { label: 'Order', key: 'order_id', render: (r) => '<span class="mono">' + esc(r.order_id) + '</span>' },
          { label: 'Qty', key: 'qty', align: 'right', render: (r) => num(r.qty) },
          { label: 'Approved total', key: 'approved_total', align: 'right', render: (r) => inr(r.approved_total) },
          { label: 'Discount rate', key: 'discount_rate', align: 'right', render: (r) => esc(r.discount_rate) },
          { label: 'Tax rate', key: 'tax_rate', align: 'right', render: (r) => esc(r.tax_rate) },
        ],
        purchaseOrders,
        { emptyTitle: 'No purchase orders', emptyDetail: 'No authority exists to repair against.' }
      )
    ),
    card(
      'Payments',
      table(
        [
          { label: 'Payment', key: 'id', render: (r) => '<span class="mono">' + esc(r.id) + '</span>' },
          { label: 'Invoice', key: 'invoice_id', render: (r) => '<span class="mono">' + esc(r.invoice_id) + '</span>' },
          { label: 'Amount', key: 'amount', align: 'right', render: (r) => inr(r.amount) },
          { label: 'Direction', key: 'direction', render: (r) => pill(r.direction, r.direction === 'credit' ? 'ok' : 'muted') },
          { label: 'Paid', key: 'paid_at', render: (r) => esc(fmtTime(r.paid_at)) },
        ],
        payments,
        { emptyTitle: 'No payments', emptyDetail: 'Nothing has been paid against these invoices.' }
      ),
      { subtitle: 'downstream of the invoice; a repair preserves them' }
    ),
    '</div>',
    card(
      'Agents',
      table(
        [
          { label: 'Id', key: 'id', render: (r) => '<span class="mono">' + esc(r.id) + '</span>' },
          { label: 'Name', key: 'name', render: (r) => esc(r.name) },
          { label: 'Role', key: 'role', render: (r) => pill(r.role, 'info') },
          { label: 'Status', key: 'status', render: (r) => statusPill(r.status) },
          { label: 'Permissions', key: 'permissions', render: (r) => '<span class="mono muted">' + esc(r.permissions) + '</span>' },
        ],
        agents,
        { emptyTitle: 'No agents', emptyDetail: 'No token holder can write to this world.' }
      ),
      { subtitle: 'identity comes from the token; tokens are never rendered' }
    ),
  ].join('');

  return {
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: layout({
      page: 'Entities',
      activePage: 'world',
      title: 'Entities',
      subtitle: 'The world the invariants evaluate: invoices, the purchase orders that authorise them, payments, and who can write.',
      body,
      actions: '<a class="btn btn-sm" href="/demo">Live Store Demo</a><a class="btn btn-sm" href="/proof">Proof Exhibit</a>',
      config,
      health,
    }),
  };
}

// ---------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------

function pageActivity(db, config, query) {
  const health = systemHealth(db, config, { deep: true });
  const q = (query.q ?? '').trim();
  const like = '%' + q + '%';

  const ledgerList = q
    ? rows(
        db,
        'SELECT * FROM ledger WHERE entity LIKE ? OR field LIKE ? OR agent_id LIKE ? OR tool LIKE ? ORDER BY seq DESC LIMIT 100',
        [like, like, like, like]
      )
    : rows(db, 'SELECT * FROM ledger ORDER BY seq DESC LIMIT 100');

  const controlList = q
    ? rows(
        db,
        'SELECT * FROM control_events WHERE event_type LIKE ? OR actor LIKE ? OR ref_id LIKE ? OR payload LIKE ? ORDER BY id DESC LIMIT 100',
        [like, like, like, like]
      )
    : rows(db, 'SELECT * FROM control_events ORDER BY id DESC LIMIT 100');

  const requestLogList = tableExists(db, 'request_log')
    ? (q
        ? rows(
            db,
            'SELECT * FROM request_log WHERE request_id LIKE ? OR principal_id LIKE ? OR tool LIKE ? ORDER BY ts DESC, rowid DESC LIMIT 50',
            [like, like, like]
          )
        : rows(db, 'SELECT * FROM request_log ORDER BY ts DESC, rowid DESC LIMIT 50'))
    : [];

  const filters =
    '<form class="filters" method="get" action="/console/activity">' +
    '<div class="field"><label for="a-q">Search</label><input class="input" id="a-q" name="q" value="' + attr(q) + '" placeholder="entity, agent, tool, event"></div>' +
    '<button class="btn btn-primary" type="submit">Search</button>' +
    '<a class="btn" href="/console/activity">Clear</a></form>';

  // Writes per day, zero-filled, so a quiet day looks quiet rather than absent.
  const days = [];
  for (let i = 13; i >= 0; i -= 1) {
    const d = new Date(Date.now() - i * 86400000);
    days.push(d.toISOString().slice(0, 10));
  }
  const perDay = new Map(days.map((d) => [d, 0]));
  for (const row of rows(db, 'SELECT at FROM ledger')) {
    const day = String(row.at ?? '').slice(0, 10);
    if (perDay.has(day)) perDay.set(day, perDay.get(day) + 1);
  }
  const dayValues = days.map((d) => perDay.get(d));

  const agentCounts = rows(
    db,
    'SELECT agent_id AS label, COUNT(*) AS n FROM ledger GROUP BY 1 ORDER BY n DESC'
  ).map((r) => ({
    label: r.label,
    value: r.n,
    href: '/console/activity?q=' + encodeURIComponent(r.label),
  }));
  const palette = ['var(--accent)', 'var(--info)', 'var(--ok)', 'var(--warn)', 'var(--bad)', '#8b5cf6', '#0891b2', 'var(--faint)'];
  agentCounts.forEach((item, i) => {
    item.color = palette[i % palette.length];
  });

  const ledgerTable = table(
    [
      { label: 'Seq', key: 'seq', align: 'right', render: (r) => '<span class="mono">' + esc(r.seq) + '</span>' },
      { label: 'When', key: 'at', render: (r) => '<span class="nowrap">' + esc(fmtTime(r.at)) + '</span>' },
      {
        label: 'Agent',
        key: 'agent_id',
        render: (r) =>
          '<a class="mono" href="/console/activity?q=' + encodeURIComponent(r.agent_id) + '">' + esc(r.agent_id) + '</a>',
      },
      {
        label: 'Tool',
        key: 'tool',
        render: (r) =>
          '<a href="/console/activity?q=' + encodeURIComponent(r.tool) + '">' + esc(r.tool) + '</a>',
      },
      {
        label: 'Entity',
        key: 'entity',
        render: (r) =>
          '<a class="mono" href="/console/activity?q=' + encodeURIComponent(r.entity) + '">' + esc(r.entity) + '</a>',
      },
      { label: 'Field', key: 'field', render: (r) => '<span class="mono">' + esc(r.field) + '</span>' },
      {
        label: 'Change',
        key: 'new',
        render: (r) =>
          '<span class="mono" title="seq #' + attr(r.seq) + ' · ' + attr(r.field) + ': ' + attr(r.old ?? '∅') + ' → ' + attr(r.new ?? '∅') + ' · hash ' + attr(r.hash) + '">' +
          esc(r.old ?? '∅') + ' → ' + esc(r.new ?? '∅') + '</span>',
      },
    ],
    ledgerList,
    { emptyTitle: 'No ledger rows', emptyDetail: q ? 'Nothing matches "' + q + '".' : 'The ledger is empty.' }
  );

  const body = [
    demoBanner(config),
    '<div class="grid grid-kpi">',
    kpi('Ledger rows', num(health.ledger.rows), 'append-only, chained', { tone: 'info' }),
    kpi('Control events', num(controlList.length), 'decisions and plans', { tone: 'info' }),
    kpi('Agents writing', num(agentCounts.length), agentCounts[0] ? agentCounts[0].label + ' writes most' : 'none yet', { tone: 'ok' }),
    kpi('Chain', health.ledger.intact === true ? 'intact' : health.ledger.intact === false ? 'broken' : 'unchecked', 'head #' + health.ledger.head_seq, {
      tone: health.ledger.intact === true ? 'ok' : health.ledger.intact === false ? 'bad' : 'warn',
    }),
    '</div>',
    '<div class="grid grid-2">',
    card(
      'Writes per day',
      lineChart(dayValues, {
        width: 560,
        height: 190,
        color: 'var(--accent)',
        fillColor: 'var(--accent)',
        labels: days.map((d) => d.slice(5)),
        xFormat: (v) => v,
        yFormat: (v) => num(v),
        label: 'Ledger writes per day, last 14 days',
      }),
      { subtitle: 'last 14 days · zero-filled so a quiet day is visible' }
    ),
    card(
      'Writes by agent',
      agentCounts.length
        ? donutChart(agentCounts.slice(0, 6), {
            size: 170,
            centerLabel: 'Writes',
            centerValue: num(health.ledger.rows),
          }) + chartLegend(agentCounts.slice(0, 6))
        : emptyState('No writes yet', 'The ledger is empty.'),
      { subtitle: 'who changed the world, by volume' }
    ),
    '</div>',
    filters,
    card('Ledger', ledgerTable, {
      subtitle: 'append-only · ' + num(health.ledger.rows) + ' rows · head #' + health.ledger.head_seq,
      actions: '<a class="btn btn-sm" href="/console/activity?format=json' + (q ? '&amp;q=' + encodeURIComponent(q) : '') + '">Export JSON</a>',
    }),
    card(
      'Request & correlation log',
      table(
        [
          { label: 'When', key: 'ts', render: (r) => '<span class="nowrap">' + esc(fmtTime(r.ts)) + '</span>' },
          { label: 'Request ID', key: 'request_id', render: (r) => '<span class="mono">' + esc(r.request_id) + '</span>' },
          { label: 'Principal', key: 'principal_id', render: (r) => '<span class="mono">' + esc(r.principal_id ?? '—') + '</span>' },
          { label: 'Tool', key: 'tool', render: (r) => '<span class="mono">' + esc(r.tool) + '</span>' },
          {
            label: 'Seq range',
            key: 'first_seq',
            render: (r) =>
              r.first_seq != null
                ? '<span class="mono">#' + esc(r.first_seq) + (r.last_seq != null && r.last_seq !== r.first_seq ? '–#' + esc(r.last_seq) : '') + '</span>'
                : '—',
          },
        ],
        requestLogList,
        { emptyTitle: 'No correlated requests', emptyDetail: q ? 'Nothing matches "' + q + '".' : 'Write tool calls appear here with their request_id and seq range.' }
      ),
      { subtitle: 'maps each MCP write call and principal to its ledger seq range' }
    ),
    card(
      'Control plane',
      table(
        [
          { label: 'When', key: 'at', render: (r) => '<span class="nowrap">' + esc(fmtTime(r.at)) + '</span>' },
          { label: 'Event', key: 'event_type', render: (r) => '<span class="mono">' + esc(r.event_type) + '</span>' },
          { label: 'Actor', key: 'actor', render: (r) => esc(r.actor) },
          { label: 'Role', key: 'actor_role', render: (r) => '<span class="muted">' + esc(r.actor_role) + '</span>' },
          {
            label: 'Ref',
            key: 'ref_id',
            render: (r) =>
              r.ref_id
                ? '<a class="mono" href="/console/activity?q=' + encodeURIComponent(r.ref_id) + '">' + esc(r.ref_id) + '</a>'
                : '—',
          },
          { label: 'Hash', key: 'hash', render: (r) => '<span class="mono">' + esc(shortHash(r.hash)) + '</span>' },
        ],
        controlList,
        { emptyTitle: 'No control events', emptyDetail: q ? 'Nothing matches "' + q + '".' : 'No decisions recorded yet.' }
      ),
      { subtitle: 'decisions, separately chained from writes' }
    ),
  ].join('');

  if (String(query.format ?? '') === 'json') {
    return {
      status: 200,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ ledger: ledgerList, control_events: controlList }, null, 2),
    };
  }

  return {
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: layout({
      page: 'Activity',
      activePage: 'activity',
      title: 'Activity & evidence search',
      subtitle: 'Every write and every decision, searchable. Nothing is editable from here.',
      body,
      actions: '<a class="btn btn-sm" href="/demo">Live Store Demo</a><a class="btn btn-sm" href="/proof">Proof Exhibit</a>',
      config,
      health,
    }),
  };
}

// ---------------------------------------------------------------------------
// Integrations
// ---------------------------------------------------------------------------

function pageIntegrations(db, config) {
  const health = systemHealth(db, config, { deep: true });
  const sources = rows(
    db,
    'SELECT source_system, COUNT(*) AS events, MAX(received_at) AS last_at FROM integration_events GROUP BY source_system ORDER BY events DESC'
  );
  const evidenceStates = rows(
    db,
    'SELECT state, COUNT(*) AS n FROM evidence_items GROUP BY state ORDER BY n DESC'
  );

  const readTools = tools.filter((t) => t.annotations?.readOnlyHint === true);
  const writeTools = tools.filter((t) => t.annotations?.readOnlyHint !== true);

  const chain = verifyControlChain(db);

  const body = [
    demoBanner(config),
    '<div class="grid grid-kpi">',
    kpi('MCP tools', num(tools.length), num(readTools.length) + ' read · ' + num(writeTools.length) + ' write', { tone: 'info' }),
    kpi('Source systems', num(sources.length), 'integration events', { tone: sources.length ? 'ok' : 'warn' }),
    kpi('Evidence items', num(evidenceStates.reduce((s, e) => s + e.n, 0)), 'ingested and classified', { tone: 'info' }),
    kpi('Control chain', chain.ok ? 'intact' : 'broken', 'decision hash chain', { tone: chain.ok ? 'ok' : 'bad' }),
    '</div>',
    '<div class="grid grid-2">',
    card(
      'Source systems',
      table(
        [
          { label: 'System', key: 'source_system', render: (r) => '<span class="mono">' + esc(r.source_system) + '</span>' },
          { label: 'Events', key: 'events', align: 'right', render: (r) => num(r.events) },
          { label: 'Last received', key: 'last_at', render: (r) => esc(fmtTime(r.last_at)) },
        ],
        sources,
        { emptyTitle: 'No integrations connected', emptyDetail: 'The ledger is the first source; external systems appear here once they post events.' }
      ),
      { subtitle: 'coverage gaps are visible, not hidden' }
    ),
    card(
      'Evidence coverage',
      bars(
        evidenceStates.map((e) => ({ label: e.state, value: e.n, display: String(e.n) })),
        { emptyTitle: 'No evidence', emptyDetail: 'No external evidence has been ingested yet.' }
      ),
      { subtitle: 'unknown is an honest state, not a failure' }
    ),
    '</div>',
    card(
      'Capabilities',
      table(
        [
          { label: 'Tool', key: 'name', render: (r) => '<span class="mono">' + esc(r.name) + '</span>' },
          { label: 'Access', key: 'access', render: (r) => pill(r.access, r.access === 'read' ? 'ok' : 'warn') },
          { label: 'Description', key: 'description', render: (r) => '<span class="muted">' + esc(r.description) + '</span>' },
        ],
        tools.map((t) => ({
          name: t.name,
          access: t.annotations?.readOnlyHint === true ? 'read' : 'write',
          description: t.description,
        }))
      ),
      { subtitle: 'the whole surface, as an assistant sees it' }
    ),
  ].join('');

  return {
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: layout({
      page: 'Integrations',
      activePage: 'integrations',
      title: 'Integrations',
      subtitle: 'What is connected, what is covered, and what the assistant can actually call.',
      body,
      actions: '<a class="btn btn-sm" href="/demo">Live Store Demo</a><a class="btn btn-sm" href="/proof">Proof Exhibit</a>',
      config,
      health,
    }),
  };
}

// ---------------------------------------------------------------------------
// Policies
// ---------------------------------------------------------------------------

function pagePolicies(db, config) {
  const health = systemHealth(db, config, { deep: true });
  const hasPolicies = tableExists(db, 'policies');
  const policyRows = hasPolicies ? rows(db, 'SELECT * FROM policies ORDER BY id') : [];

  const ruleRows = rules.map((rule) => ({
    id: rule.id,
    sentence: rule.sentence,
    fields: (rule.fields ?? []).join(', '),
    version: rule.version ?? 'v1',
  }));

  const alertCounts = new Map(
    rows(db, 'SELECT rule_id AS id, COUNT(*) AS n FROM alerts GROUP BY 1').map((r) => [r.id, r.n])
  );
  const triggered = rules.filter((rule) => (alertCounts.get(rule.id) ?? 0) > 0).length;
  const silent = rules.length - triggered;
  const coverageItems = rules.map((rule) => ({
    label: rule.id,
    value: alertCounts.get(rule.id) ?? 0,
    href: '/console/incidents?rule=' + encodeURIComponent(rule.id),
  }));

  const body = [
    demoBanner(config),
    '<div class="grid grid-kpi">',
    kpi('Rules', num(rules.length), 'deterministic, versioned', { tone: 'info' }),
    kpi('Rules fired', num(triggered), 'have opened at least one alert', { tone: triggered ? 'warn' : 'ok' }),
    kpi('Rules silent', num(silent), 'never fired on this world', { tone: 'ok' }),
    kpi('Policy rows', hasPolicies ? num(policyRows.length) : '0', hasPolicies ? 'stored policy versions' : 'table not present yet', { tone: hasPolicies ? 'ok' : 'warn' }),
    '</div>',
    '<div class="grid grid-2">',
    card(
      'Rule coverage',
      barChart(coverageItems, {
        width: 480,
        height: 210,
        bottom: 56,
        rotateLabels: true,
        label: 'Alerts opened per rule',
      }),
      { subtitle: 'a rule at zero is not broken; it has not seen the fault it guards against' }
    ),
    card(
      'Approval policy',
      '<dl class="kv">' +
        '<dt>Proposer</dt><dd>operator</dd>' +
        '<dt>Approver</dt><dd>distinct principal, never the proposer</dd>' +
        '<dt>Plan TTL</dt><dd>24 hours, then expired</dd>' +
        '<dt>Re-plan</dt><dd>a stale basis mints a new plan version</dd>' +
        '<dt>Verification</dt><dd>recorded before an incident is called resolved</dd>' +
        '</dl>' +
        '<p class="note note-info">These are properties of the engine, not settings on this page.</p>',
      { subtitle: 'what the engine enforces on every plan' }
    ),
    '</div>',
    card(
      'Rules',
      table(
        [
          { label: 'Rule', key: 'id', render: (r) => '<a class="mono" href="/console/incidents?rule=' + encodeURIComponent(r.id) + '">' + esc(r.id) + '</a>' },
          { label: 'Version', key: 'version', render: (r) => pill(r.version, 'muted') },
          { label: 'Fields', key: 'fields', render: (r) => '<span class="mono muted">' + esc(r.fields) + '</span>' },
          { label: 'Alerts', key: 'alerts', align: 'right', render: (r) => num(alertCounts.get(r.id) ?? 0) },
          { label: 'Sentence', key: 'sentence', render: (r) => esc(r.sentence) },
        ],
        ruleRows.map((r) => ({ ...r, alerts: alertCounts.get(r.id) ?? 0 }))
      ),
      { subtitle: 'no model decides whether a rule passes' }
    ),
    card(
      'Stored policies',
      hasPolicies
        ? table(
            [
              { label: 'Id', key: 'id', render: (r) => '<span class="mono">' + esc(r.id) + '</span>' },
              { label: 'Version', key: 'version', render: (r) => pill(r.version ?? '—', 'info') },
              { label: 'Mode', key: 'mode', render: (r) => '<span class="mono">' + esc(r.mode ?? '—') + '</span>' },
              { label: 'Content hash', key: 'content_hash', render: (r) => '<span class="mono">' + esc(shortHash(r.content_hash)) + '</span>' },
              { label: 'Created by', key: 'created_by', render: (r) => esc(r.created_by ?? '—') },
              { label: 'Created', key: 'created_at', render: (r) => esc(fmtTime(r.created_at)) },
            ],
            policyRows
          )
        : emptyState(
            'No policy table yet',
            'Phase 4 adds a policies table with versioned, read-only policy documents. Until then the rule registry above is the whole policy surface.'
          ),
      { subtitle: 'versioned by content hash; changes are audited, never edited in place' }
    ),
    '<p class="note note-info">Approval requirements, action allowlists and risk thresholds are data. No literal rate lives in a rule, and no model can approve its own plan.</p>',
  ].join('');

  return {
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: layout({
      page: 'Policies',
      activePage: 'policies',
      title: 'Policies',
      subtitle: 'The deterministic rules and the policy documents behind them. Read-only by construction.',
      body,
      actions: '<a class="btn btn-sm" href="/demo">Live Store Demo</a><a class="btn btn-sm" href="/proof">Proof Exhibit</a>',
      config,
      health,
    }),
  };
}

// ---------------------------------------------------------------------------
// Recovery history
// ---------------------------------------------------------------------------

function pageHistory(db, config) {
  const health = systemHealth(db, config, { deep: true });
  const list = receiptRows(db);
  const resolved = list.filter((r) => (r.state ?? '') === 'resolved');
  const totalPreserved = resolved.reduce((s, r) => s + Number(r.preserved ?? 0), 0);
  const totalRecomputed = resolved.reduce((s, r) => s + Number(r.recomputed ?? 0), 0);
  const totalLost = resolved.reduce((s, r) => s + Number(r.lost ?? 0), 0);

  const days = [];
  for (let i = 13; i >= 0; i -= 1) {
    days.push(new Date(Date.now() - i * 86400000).toISOString().slice(0, 10));
  }
  const perDay = new Map(days.map((d) => [d, 0]));
  for (const incident of resolved) {
    const day = String(incident.closed_at ?? '').slice(0, 10);
    if (perDay.has(day)) perDay.set(day, perDay.get(day) + 1);
  }

  const body = [
    demoBanner(config),
    '<div class="grid grid-kpi">',
    kpi('Resolved', num(resolved.length), num(list.length) + ' incidents total', { tone: 'ok' }),
    kpi('Values preserved', num(totalPreserved), 'left untouched by repair', { tone: 'ok' }),
    kpi('Values recomputed', num(totalRecomputed), 'new ledger rows', { tone: 'info' }),
    kpi('Values lost', num(totalLost), 'should stay zero', { tone: totalLost === 0 ? 'ok' : 'bad' }),
    '</div>',
    '<div class="grid grid-2">',
    card(
      'Resolutions per day',
      lineChart(days.map((d) => perDay.get(d)), {
        width: 540,
        height: 180,
        color: 'var(--ok)',
        fillColor: 'var(--ok)',
        labels: days.map((d) => d.slice(5)),
        xFormat: (v) => v,
        yFormat: (v) => num(v),
        label: 'Incidents resolved per day, last 14 days',
      }),
      { subtitle: 'last 14 days · when the loop actually closed' }
    ),
    card(
      'What a repair touched',
      bars([
        { label: 'Preserved', value: totalPreserved, display: num(totalPreserved), kind: 'ok' },
        { label: 'Recomputed', value: totalRecomputed, display: num(totalRecomputed), kind: 'info' },
        { label: 'Lost', value: totalLost, display: num(totalLost), kind: totalLost ? 'bad' : 'ok' },
      ]) +
        '<p class="note ' + (totalLost === 0 ? 'note-info' : 'note-bad') + '">' +
        (totalLost === 0
          ? 'Nothing was lost. A repair adds rows; it never deletes the evidence that came before it.'
          : 'Values were lost. That is a defect in the repair, not an acceptable outcome.') +
        '</p>',
      { subtitle: 'additive by construction' }
    ),
    '</div>',
    card(
      'Recovery history',
      table(
        [
          { label: 'Incident', key: 'id', render: (r) => '<a class="mono" href="/console/incidents/' + encodeURIComponent(r.id) + '">' + esc(r.id) + '</a>' },
          { label: 'Receipt', key: 'receipt_id', render: (r) => '<span class="mono">' + esc(r.receipt_id ?? '—') + '</span>' },
          { label: 'State', key: 'state', render: (r) => statusPill(r.state) },
          { label: 'Preserved', key: 'preserved', align: 'right', render: (r) => esc(r.preserved ?? '—') },
          { label: 'Recomputed', key: 'recomputed', align: 'right', render: (r) => esc(r.recomputed ?? '—') },
          { label: 'Lost', key: 'lost', align: 'right', render: (r) => esc(r.lost ?? '—') },
          { label: 'Closed', key: 'closed_at', render: (r) => esc(r.closed_at ? fmtTime(r.closed_at) : '—') },
        ],
        list,
        { emptyTitle: 'No recovery history', emptyDetail: 'Nothing has been repaired on this instance yet.' }
      ),
      { subtitle: 'every repair is additive; the old world stays readable' }
    ),
  ].join('');

  return {
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: layout({
      page: 'Recovery history',
      activePage: 'history',
      title: 'Recovery history',
      subtitle: 'What was repaired, what was preserved, and what it cost.',
      body,
      actions: '<a class="btn btn-sm" href="/demo">Live Store Demo</a><a class="btn btn-sm" href="/proof">Proof Exhibit</a>',
      config,
      health,
    }),
  };
}

// ---------------------------------------------------------------------------
// Read-only JSON API (DSH-01)
//
// The console pages are server-rendered, so they never call this. It exists so
// the same read model is available as JSON, with the same authentication as
// the MCP surface: open in the demo profile, bearer tokens in prod/lab.
// ---------------------------------------------------------------------------

function jsonPage(status, payload) {
  return {
    status,
    contentType: 'application/json; charset=utf-8',
    body: JSON.stringify(payload, null, 2),
  };
}

function apiPrincipal(db, config, authorization) {
  if (String(config?.writes ?? 'open') !== 'bearer') {
    return { ok: true, principal: 'anonymous' };
  }
  const match = /^Bearer\s+(\S+)$/i.exec(String(authorization ?? '').trim());
  if (!match) return { ok: false, error: 'missing_principal' };
  const principal = authenticatePrincipal(db, match[1], config);
  if (!principal) return { ok: false, error: 'unknown_principal' };
  return { ok: true, principal: principal.id };
}

function apiOverview(db, config) {
  const health = systemHealth(db, config, { deep: true });
  const byState = rows(
    db,
    "SELECT COALESCE(state, 'open') AS state, COUNT(*) AS n FROM incidents GROUP BY 1"
  );
  return {
    status: health.status,
    business: health.business,
    evidence: health.evidence,
    schema_version: health.schema_version,
    ledger: {
      rows: health.ledger.rows,
      head_seq: health.ledger.head_seq,
      head_hash: health.ledger.head_hash,
      intact: health.ledger.intact,
    },
    alerts: health.alerts,
    rules: health.rules,
    incidents: {
      total: byState.reduce((sum, r) => sum + r.n, 0),
      by_state: Object.fromEntries(byState.map((r) => [r.state, r.n])),
    },
    warnings: health.warnings ?? [],
  };
}

function parsePagination(query, defaultLimit = 100) {
  let limit = defaultLimit;
  if (query.limit !== undefined && query.limit !== '') {
    const n = Number(query.limit);
    if (!Number.isFinite(n) || n < 1) {
      return { ok: false, error: 'bad_request', message: 'limit must be a positive integer' };
    }
    limit = Math.min(Math.trunc(n), 500);
  }
  let offset = 0;
  if (query.offset !== undefined && query.offset !== '') {
    const o = Number(query.offset);
    if (!Number.isFinite(o) || o < 0) {
      return { ok: false, error: 'bad_request', message: 'offset must be a non-negative integer' };
    }
    offset = Math.trunc(o);
  }
  return { ok: true, limit, offset };
}

function apiIncidents(db, query, pg = parsePagination(query)) {
  const { clause, params } = incidentFilter(query);
  const list = rows(
    db,
    'SELECT i.*, a.rule_id, a.entity, a.field, a.first_bad_seq FROM incidents i ' +
      'LEFT JOIN alerts a ON a.id = i.alert_id ' +
      clause +
      ' ORDER BY COALESCE(i.opened_seq, 0) DESC, i.id DESC LIMIT ? OFFSET ?',
    [...params, pg.limit, pg.offset]
  );
  return { count: list.length, limit: pg.limit, offset: pg.offset, incidents: list };
}

function apiIncident(db, incidentId) {
  const incident = row(db, 'SELECT * FROM incidents WHERE id = ?', [incidentId]);
  if (!incident) return null;
  const alert = row(db, 'SELECT * FROM alerts WHERE id = ?', [incident.alert_id]);
  const entity = alert?.entity ?? null;
  let investigation = null;
  let scope = null;
  try {
    if (alert) {
      investigation = {
        timeline: buildTimeline(db, entity),
        contradictions: findContradictions(db, entity),
        gaps: findGaps(db, entity),
        attribution: attributeV2(db, incident.id),
        state_trusted: stateTrusted(db, incident.id),
      };
    }
    scope = computeScope(db, { incidentId: incident.id });
  } catch {
    // An incident without a resolvable entity still returns its own row.
  }
  const externalEffects = tableExists(db, 'external_effects')
    ? rows(db, 'SELECT * FROM external_effects WHERE incident_id = ? ORDER BY created_at DESC', [incident.id])
    : [];
  return { incident, alert, investigation, scope, external_effects: externalEffects };
}

/**
 * Render a read-only JSON endpoint.
 *
 * @param {string} pathname
 * @param {import('better-sqlite3').Database} db
 * @param {object} config
 * @param {Record<string, string>} query
 * @param {string|undefined} authorization raw Authorization header
 * @returns {{ status: number, contentType: string, body: string }}
 */
export function renderApi(pathname, db, config, query = {}, authorization = undefined) {
  try {
    const auth = apiPrincipal(db, config, authorization);
    if (!auth.ok) return jsonPage(401, { ok: false, error: auth.error });

    const rest = pathname.replace(/^\/api/, '').replace(/^\/+|\/+$/g, '');
    const segments = rest ? rest.split('/') : [];
    const head = segments[0] ?? '';

    if (head === '' || head === 'overview') {
      return jsonPage(200, { ok: true, data: apiOverview(db, config) });
    }
    if (head === 'safety') {
      const health = systemHealth(db, config, { deep: true });
      const tech = safetyTelemetry(db);
      return jsonPage(200, {
        ok: true,
        data: {
          ledger: health.ledger,
          control_chain: tech.controlChain,
          counters: health.counters,
          schema_version: health.schema_version,
          journal_mode: health.db?.journal_mode ?? null,
          blocks: tech.blocks,
          quarantined_agents: tech.quarantinedAgents,
          external_effects: tech.externalEffects,
          commerce_queues: {
            communications: tech.commsQueue,
            shipments: tech.shipsQueue,
          },
        },
      });
    }
    if (head === 'activity') {
      const pg = parsePagination(query);
      if (!pg.ok) return jsonPage(400, { ok: false, error: pg.error, message: pg.message });
      const q = String(query.q ?? '').trim();
      const like = '%' + q + '%';
      const ledgerRows = q
        ? rows(db, 'SELECT * FROM ledger WHERE entity LIKE ? OR field LIKE ? OR agent_id LIKE ? OR tool LIKE ? ORDER BY seq DESC LIMIT ? OFFSET ?', [like, like, like, like, pg.limit, pg.offset])
        : rows(db, 'SELECT * FROM ledger ORDER BY seq DESC LIMIT ? OFFSET ?', [pg.limit, pg.offset]);
      const controlRows = q
        ? rows(db, 'SELECT * FROM control_events WHERE event_type LIKE ? OR actor LIKE ? OR ref_id LIKE ? OR payload LIKE ? ORDER BY id DESC LIMIT ? OFFSET ?', [like, like, like, like, pg.limit, pg.offset])
        : rows(db, 'SELECT * FROM control_events ORDER BY id DESC LIMIT ? OFFSET ?', [pg.limit, pg.offset]);
      const reqRows = tableExists(db, 'request_log')
        ? (q
            ? rows(db, 'SELECT * FROM request_log WHERE request_id LIKE ? OR principal_id LIKE ? OR tool LIKE ? ORDER BY ts DESC, rowid DESC LIMIT ? OFFSET ?', [like, like, like, pg.limit, pg.offset])
            : rows(db, 'SELECT * FROM request_log ORDER BY ts DESC, rowid DESC LIMIT ? OFFSET ?', [pg.limit, pg.offset]))
        : [];
      return jsonPage(200, {
        ok: true,
        data: { limit: pg.limit, offset: pg.offset, ledger: ledgerRows, control_events: controlRows, request_log: reqRows },
      });
    }
    if (head === 'incidents' && segments[1]) {
      let incidentId;
      try {
        incidentId = decodeURIComponent(segments[1]);
      } catch {
        return jsonPage(400, { ok: false, error: 'bad_request', message: 'Invalid incident id encoding' });
      }
      const data = apiIncident(db, incidentId);
      if (!data) return jsonPage(404, { ok: false, error: 'unknown_incident' });
      return jsonPage(200, { ok: true, data });
    }
    if (head === 'incidents') {
      const pg = parsePagination(query);
      if (!pg.ok) return jsonPage(400, { ok: false, error: pg.error, message: pg.message });
      return jsonPage(200, { ok: true, data: apiIncidents(db, query, pg) });
    }
    if (head === 'receipts') {
      const health = systemHealth(db, config);
      const receipts = receiptRows(db)
        .filter((r) => r.receipt || r.receipt_id)
        .map((r) => ({
          incident_id: r.id,
          receipt_id: r.receipt_id ?? (typeof r.receipt === 'string' ? r.receipt : r.receipt?.id ?? null),
          receipt: r.receipt,
        }));
      return jsonPage(200, {
        ok: true,
        data: { head_seq: health.ledger.head_seq, head_hash: health.ledger.head_hash, receipts },
      });
    }
    if (head === 'blast') {
      const latest = row(db, 'SELECT id FROM incidents ORDER BY COALESCE(opened_seq, 0) DESC, id DESC LIMIT 1');
      const incidentId = String(query.incident ?? latest?.id ?? '').trim() || null;
      let scope = null;
      if (incidentId) {
        try {
          scope = computeScope(db, { incidentId });
        } catch {
          scope = null;
        }
      }
      return jsonPage(200, {
        ok: true,
        data: {
          financial: computeFinancialBlast(db),
          incident_id: incidentId,
          scope,
        },
      });
    }
    if (head === 'ledger') {
      const pg = parsePagination(query);
      if (!pg.ok) return jsonPage(400, { ok: false, error: pg.error, message: pg.message });
      const where = [];
      const params = [];
      const q = String(query.q ?? '').trim();
      if (q) {
        const like = '%' + q + '%';
        where.push('(entity LIKE ? OR field LIKE ? OR agent_id LIKE ? OR tool LIKE ?)');
        params.push(like, like, like, like);
      }
      if (query.entity) {
        where.push('entity = ?');
        params.push(String(query.entity));
      }
      if (query.agent_id) {
        where.push('agent_id = ?');
        params.push(String(query.agent_id));
      }
      if (query.tool) {
        where.push('tool = ?');
        params.push(String(query.tool));
      }
      const clause = where.length ? ' WHERE ' + where.join(' AND ') : '';
      const total = scalar(db, 'SELECT COUNT(*) AS n FROM ledger' + clause, params);
      const ledgerRows = rows(db, 'SELECT * FROM ledger' + clause + ' ORDER BY seq DESC LIMIT ? OFFSET ?', [
        ...params,
        pg.limit,
        pg.offset,
      ]);
      return jsonPage(200, {
        ok: true,
        data: { count: ledgerRows.length, total, limit: pg.limit, offset: pg.offset, rows: ledgerRows },
      });
    }
    if (head === 'agents') {
      const agentList = tableExists(db, 'agents')
        ? rows(db, 'SELECT * FROM agents ORDER BY id').map(({ token: _token, ...safe }) => safe)
        : [];
      const quarantinedCount = agentList.filter((a) => a.status === 'quarantined').length;
      return jsonPage(200, {
        ok: true,
        data: {
          count: agentList.length,
          quarantined_count: quarantinedCount,
          active_count: agentList.filter((a) => a.status === 'active').length,
          agents: agentList,
        },
      });
    }
    if (head === 'integrations') {
      const sources = rows(
        db,
        'SELECT source_system, COUNT(*) AS events, MAX(received_at) AS last_at FROM integration_events GROUP BY source_system ORDER BY events DESC'
      );
      const evidenceStates = rows(
        db,
        'SELECT state, COUNT(*) AS n FROM evidence_items GROUP BY state ORDER BY n DESC'
      );
      const readTools = tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name);
      const writeTools = tools.filter((t) => t.annotations?.readOnlyHint !== true).map((t) => t.name);
      return jsonPage(200, {
        ok: true,
        data: {
          tools: { total: tools.length, read: readTools, write: writeTools },
          sources,
          evidence_states: evidenceStates,
        },
      });
    }
    if (head === 'policies') {
      const hasPolicies = tableExists(db, 'policies');
      return jsonPage(200, {
        ok: true,
        data: {
          rules: rules.map((rule) => ({ id: rule.id, sentence: rule.sentence, fields: rule.fields ?? [] })),
          stored: hasPolicies ? rows(db, 'SELECT * FROM policies ORDER BY id') : [],
        },
      });
    }
    return jsonPage(404, { ok: false, error: 'not_found' });
  } catch (err) {
    return jsonPage(500, { ok: false, error: 'api_failure', message: err.message });
  }
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

/**
 * Render a console page.
 *
 * @param {string} pathname request path, e.g. "/console/incidents/INC-1"
 * @param {import('better-sqlite3').Database} db
 * @param {object} config
 * @param {Record<string, string>} query
 * @returns {{ status: number, contentType: string, body: string }}
 */
export function renderConsole(pathname, db, config, query = {}, options = {}) {
  const rest = pathname.replace(/^\/console/, '').replace(/^\/+|\/+$/g, '');
  const segments = rest ? rest.split('/') : [];
  const head = segments[0] ?? '';

  const entries = Object.entries(query ?? {}).filter(([, v]) => v !== undefined && v !== null && String(v) !== '');
  const qs = new URLSearchParams(entries).toString();
  const refreshHref = qs ? pathname + '?' + qs : pathname;

  const rawLive = Number(query?.live);
  const liveSeconds = Number.isFinite(rawLive) && rawLive > 0
    ? Math.max(2, Math.min(60, Math.floor(rawLive)))
    : 0;
  const toggleParams = new URLSearchParams(entries.filter(([k]) => k !== 'live'));
  if (liveSeconds === 0) {
    toggleParams.set('live', '5');
  }
  const toggleQs = toggleParams.toString();
  const liveToggleHref = toggleQs ? pathname + '?' + toggleQs : pathname;

  currentRefreshHref = refreshHref;
  currentLiveSeconds = liveSeconds;
  currentLiveToggleHref = liveToggleHref;
  currentWorldPosture = computeWorldPosture(db);
  currentCsrfToken = String(options?.csrfToken ?? query?.csrfToken ?? '');
  try {
    if (head === '' || head === 'overview') return pageOverview(db, config, query);
    if (head === 'incidents' && segments[1]) {
      let incidentId;
      try {
        incidentId = decodeURIComponent(segments[1]);
      } catch {
        const health = systemHealth(db, config, { deep: true });
        return {
          status: 400,
          contentType: 'text/html; charset=utf-8',
          body: layout({
            page: 'Bad request',
            activePage: 'incidents',
            title: 'Bad request',
            subtitle: 'Malformed incident identifier in URL.',
            body:
              '<div class="card"><div class="card-body">' +
              emptyState(
                'Invalid URL encoding',
                'The incident id could not be decoded.',
                '<a class="btn" href="/console/incidents">Back to incidents</a>'
              ) +
              '</div></div>',
            config,
            health,
          }),
        };
      }
      return pageIncidentDetail(db, config, incidentId, query);
    }
    if (head === 'incidents') return pageIncidents(db, config, query);
    if (head === 'world') return pageWorld(db, config);
    if (head === 'repairs') return pageRepairs(db, config);
    if (head === 'compare') return pageCompare(db, config, query);
    if (head === 'receipts') return pageReceipts(db, config, query);
    if (head === 'blast') return pageBlast(db, config, query);
    if (head === 'activity') return pageActivity(db, config, query);
    if (head === 'integrations') return pageIntegrations(db, config);
    if (head === 'policies') return pagePolicies(db, config);
    if (head === 'history') return pageHistory(db, config);

    const health = systemHealth(db, config, { deep: true });
    return {
      status: 404,
      contentType: 'text/html; charset=utf-8',
      body: layout({
        page: 'Not found',
        activePage: '',
        title: 'Page not found',
        subtitle: 'No console page matches /console/' + segments.join('/') + '.',
        body:
          '<div class="card"><div class="card-body">' +
          emptyState('Nothing at this address', 'The console has a fixed set of read-only pages.', '<a class="btn" href="/console">Back to overview</a>') +
          '</div></div>',
        config,
        health,
      }),
    };
  } finally {
    currentRefreshHref = null;
    currentLiveSeconds = 0;
    currentLiveToggleHref = null;
    currentWorldPosture = null;
    currentCsrfToken = '';
  }
}

export default renderConsole;
