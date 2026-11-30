import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  start,
  runScript,
  cleanup,
  ADMIN,
} from './harness.mjs';

import { pathToFileURL } from 'node:url';

const FIXTURE_TOKENS = [
  'tok_seed_0000',
  'tok_ord_7f31',
  'tok_bill_c4a9',
  'tok_pay_2e6d',
  'tok_aud_5d2c',
  'tok_repair_9b17',
];

const output = [];

after(() => {
  const text = output.join('');
  for (const secret of [ADMIN, ...FIXTURE_TOKENS]) {
    assert.equal(
      text.includes(secret),
      false,
      `seam output leaked the secret "${secret}"`
    );
  }
});

// Evaluate inline ESM code inside the server process (same DB_PATH env).
function nodeEval(h, code) {
  const result = runScript(h, '--input-type=module', ['-e', code]);
  assert.equal(result.code, 0, `inline script failed: ${result.stderr}`);
  return result;
}

const CONTROL_PATH = pathToFileURL(`${process.cwd()}/src/control.js`).href;

function appendEvents(h, events) {
  const args = events.map((e) => JSON.stringify(e)).join(',');
  const code = `
    const { appendControlEvent } = await import('${CONTROL_PATH}');
    const Database = (await import('better-sqlite3')).default;
    const db = new Database(process.env.DB_PATH);
    [${args}].forEach((e) => appendControlEvent(db, e));
    db.close();
  `;
  nodeEval(h, code);
}

function verifyChain(h, expectOk, expectBadSeq) {
  const result = runScript(h, 'scripts/verify-control-chain.mjs', [
    `${h.dir}/world.db`,
  ]);
  if (expectOk) {
    assert.equal(result.code, 0, `chain should be intact: ${result.stderr}`);
    assert.ok(
      result.stdout.includes('intact'),
      `expected intact, got: ${result.stdout}${result.stderr}`
    );
  } else {
    assert.equal(result.code, 1, `chain should be broken: ${result.stdout}`);
    assert.ok(
      result.stderr.includes(`at control event ${expectBadSeq}`),
      `expected break at ${expectBadSeq}, got: ${result.stderr}`
    );
  }
}

test('seam/07: control-chain tamper at event N is reported at N', async () => {
  const h = await start({ writes: 'bearer' });
  try {
    appendEvents(h, [
      {
        event_type: 'incident_opened',
        actor: 'AG-CONTROL',
        actor_role: 'system',
        ref_type: 'incident',
        ref_id: 'INC-A-1',
        payload: { alert_id: 'A-1' },
        at: '2026-11-28T00:00:00.000Z',
      },
      {
        event_type: 'incident_closed',
        actor: 'AG-CONTROL',
        actor_role: 'system',
        ref_type: 'incident',
        ref_id: 'INC-A-1',
        payload: { alert_id: 'A-1' },
        at: '2026-11-28T00:00:01.000Z',
      },
      {
        event_type: 'plan_proposed',
        actor: 'AG-CONTROL',
        actor_role: 'system',
        ref_type: 'plan',
        ref_id: 'PLAN-1',
        payload: { steps: 4 },
        at: '2026-11-28T00:00:02.000Z',
      },
    ]);

    verifyChain(h, true, null);

    // Tamper with the payload of control event #2 (rowid 2) directly in the DB,
    // bypassing the append-only trigger the same way an attacker would.
    const tamper = `
      const Database = require('better-sqlite3');
      const db = new Database(process.env.DB_PATH);
      db.exec("DROP TRIGGER IF EXISTS control_events_no_update");
      db.exec("DROP TRIGGER IF EXISTS control_events_no_delete");
      db.prepare("UPDATE control_events SET payload = 'tampered' WHERE rowid = 2").run();
      db.exec("CREATE TRIGGER control_events_no_update BEFORE UPDATE ON control_events BEGIN SELECT RAISE(ABORT,'control_events is append-only'); END");
      db.exec("CREATE TRIGGER control_events_no_delete BEFORE DELETE ON control_events BEGIN SELECT RAISE(ABORT,'control_events is append-only'); END");
      db.close();
    `;
    const tampered = runScript(h, '-e', [tamper]);
    assert.equal(tampered.code, 0, `tamper failed: ${tampered.stderr}`);

    // Tamper at event 2 must be reported at event 2.
    verifyChain(h, false, 2);
  } finally {
    output.push(h.out.join(''));
    await cleanup(h);
  }
});
