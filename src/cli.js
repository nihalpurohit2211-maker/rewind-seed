// ---------------------------------------------------------------------------
// `npm run demo` — the §10 transcript
//
// Deletes and rebuilds data/world.db, seeds the world, replays scenario f1,
// then prints the story. Stdout only: no timestamps, no colour, no progress.
//
// Ordering note: the EVIDENCE section names the repair write at seq 29, so the
// repair must run before that section is assembled. HEALTH, however, must be
// measured on the broken world, so it is captured before repair() is called.
// Everything is computed first and printed afterwards, in section order.
// ---------------------------------------------------------------------------

import { rmSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { open } from './db.js';
import { seed } from './seed.js';
import { runScenario } from './agents.js';
import { rules } from './rules.js';
import { attribute } from './attribution.js';
import { repair } from './repair.js';
import { mintReceipt, verifyReceipt } from './receipt.js';
import { setSink } from './log.js';

// The demo transcript is the human interface, so operational logs are silenced
// here; tests set their own sink and keep the default.
setSink(() => {});

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');
const dataDir = join(repoRoot, 'data');
const dbPath = join(dataDir, 'world.db');

// Delete and rebuild the world. Remove any stale WAL/SHM side files too, even
// though this build keeps the journal in DELETE mode.
for (const suffix of ['', '-wal', '-shm']) {
  rmSync(dbPath + suffix, { force: true });
}
mkdirSync(dataDir, { recursive: true });

const db = open(dbPath);
const seeded = await seed(db);
const scenario = runScenario(db, 'f1');

const ENTITY = 'INV-1042';

const tableCount = db
  .prepare(
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
  )
  .get().n;

// The transcript lists the rules in this fixed order (net before discount),
// which is not the array order in rules.js. Keep the display order here.
const DISPLAY_ORDER = [
  'INV-QTY-MATCH',
  'INV-NET-BASE',
  'INV-DISCOUNT-BASE',
  'INV-TAX-BASE',
  'INV-ONE-PAYMENT',
  'INV-CREDIT-SIGN',
  'INV-ENTITY-SOURCE',
];

const ruleById = new Map(rules.map((rule) => [rule.id, rule]));

function evaluateHealth() {
  return DISPLAY_ORDER.map((id) => {
    const rule = ruleById.get(id);
    return { rule, outcome: rule.check(db, ENTITY) };
  });
}

// Capture the broken world's health before repairing it.
const preHealth = evaluateHealth();

const attribution = attribute(db, 'A-1');

// Repair mints the seq 29..32 writes the EVIDENCE and REPAIR sections report.
const repairResult = repair(db, 'A-1');

const evidence = db
  .prepare(
    'SELECT seq, agent_id, old, new FROM ledger WHERE entity = ? AND field = ? ORDER BY seq'
  )
  .all(ENTITY, 'qty');

const postHealth = evaluateHealth();

const receipt = mintReceipt(db, { from_seq: 1, to_seq: 32 });
const verified = verifyReceipt(db, 1, 32);

const lines = [];

lines.push('REWIND — demo transcript');
lines.push(`world: Lumen Supply Co. · ${tableCount} tables · fault seeded at seq 10`);
lines.push('-'.repeat(60));
lines.push(
  `world Lumen Supply Co. · ${tableCount} tables · seed ${seeded.rows} rows · scenario ${scenario.writes} writes`
);

lines.push('1. HEALTH');
for (const { rule, outcome } of preHealth) {
  if (outcome.pass) {
    lines.push(`${rule.id.padEnd(21)}PASS`);
  } else {
    const alert = db
      .prepare('SELECT field, first_bad_seq FROM alerts WHERE rule_id = ? AND entity = ?')
      .get(rule.id, ENTITY);
    lines.push(
      `${rule.id.padEnd(21)}FAIL  ${ENTITY}.${alert.field}  first bad seq ${alert.first_bad_seq}`
    );
  }
}

lines.push('2. ATTRIBUTION');
lines.push(
  `alert A-1 · ${attribution.agent_name} · seq ${attribution.seq} · confidence ${attribution.confidence.toFixed(1)}`
);
lines.push(attribution.why);

lines.push('3. EVIDENCE');
for (const row of evidence) {
  // A first write has no `old` to show: the transcript prints the value with
  // no arrow. Every later row reads `<old> → <new>`.
  const change =
    row.old === null ? `(first write) ${row.new}` : `${row.old} → ${row.new}`;
  lines.push(`seq ${String(row.seq).padEnd(3)}${row.agent_id.padEnd(10)}${change}`);
}

lines.push('4. REPAIR');
for (const write of repairResult.writes) {
  lines.push(`${`invoices.${write.field}`.padEnd(17)}${write.old} → ${write.new}`);
}
lines.push(
  `Recomputed ${repairResult.recomputed}. Preserved ${repairResult.preserved}. Lost ${repairResult.lost}. Repaired ${repairResult.repaired}.`
);

lines.push('5. COUNTERFACTUAL');
lines.push(`a snapshot restore would have lost ${repairResult.preserved} writes`);

lines.push('6. HEALTH AFTER');
if (!postHealth.every(({ outcome }) => outcome.pass)) {
  throw new Error('cli: the repaired world still fails a rule');
}
lines.push('all seven rules PASS');

lines.push('7. RECEIPT');
lines.push(`sha256:${receipt.hash} · rows ${receipt.rows} · verified ${verified.ok}`);

lines.push('8. CONSEQUENCE');
lines.push(
  'PAY-1042 was issued for ₹95,580 against the broken payable. Not rewritten; re-issue it.'
);

db.close();

process.stdout.write(`${lines.join('\n')}\n`);
