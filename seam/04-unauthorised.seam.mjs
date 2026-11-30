// ---------------------------------------------------------------------------
// S4 (P3.4) — writes are refused without authority
//
// (1) Over HTTP, each of the five write tools is refused with 401 / -32001 when
//     the admin bearer is missing or wrong; the capability URL works; a wrong
//     path secret does not; reads stay open and never expose a token; and the
//     ledger head never moves on a refusal.
// (2) At the gateway, an unknown token, an unpermitted agent and a quarantined
//     agent are each refused with their documented reason and no ledger row.
//
// A module-level `after` proves the captured server output leaked no secret:
// the admin token, the token secret, or any of the six fixture tokens.
// ---------------------------------------------------------------------------

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  start,
  tool,
  rpc,
  health,
  runScript,
  cleanup,
  ADMIN,
  SECRET,
} from './harness.mjs';

const FIXTURE_TOKENS = [
  'tok_seed_0000',
  'tok_ord_7f31',
  'tok_bill_c4a9',
  'tok_pay_2e6d',
  'tok_aud_5d2c',
  'tok_repair_9b17',
];

const WRONG_BEARER = 'wrong-bearer-0000000000';

const output = [];

after(() => {
  const text = output.join('');
  for (const secret of [ADMIN, SECRET, ...FIXTURE_TOKENS]) {
    assert.equal(
      text.includes(secret),
      false,
      `server output leaked the secret "${secret}"`
    );
  }
});

const head = async (h) => (await health(h)).ledger.head_seq;

const WRITE_CALLS = [
  ['run_scenario', { id: 'f1' }],
  ['quarantine_agent', { agent_id: 'AG-BILL' }],
  ['release_agent', { agent_id: 'AG-BILL' }],
  ['rollback_agent', { alert_id: 'A-1' }],
  ['reset_demo_data', {}],
];

test('S4.1: every write tool needs the admin bearer over HTTP', async () => {
  const h = await start({ writes: 'bearer' });
  try {
    let before = await head(h);
    assert.equal(before, 9, 'a fresh world seeds nine ledger rows');

    for (const [name, args] of WRITE_CALLS) {
      const missing = await tool(h, name, args);
      assert.equal(
        missing.status,
        401,
        `${name} without a bearer returned ${missing.status}`
      );
      assert.equal(missing.error?.code, -32001, `${name} missing-bearer code`);
      assert.equal(
        await head(h),
        before,
        `${name} without a bearer moved the ledger head`
      );

      const wrong = await tool(h, name, args, { bearer: WRONG_BEARER });
      assert.equal(
        wrong.status,
        401,
        `${name} with a wrong bearer returned ${wrong.status}`
      );
      assert.equal(wrong.error?.code, -32001, `${name} wrong-bearer code`);
      assert.equal(
        await head(h),
        before,
        `${name} with a wrong bearer moved the ledger head`
      );
    }

    // The capability URL carries the admin secret in the path instead of a
    // header, and authorises the same write.
    const viaPath = await rpc(
      h,
      'tools/call',
      { name: 'run_scenario', arguments: { id: 'f1' } },
      { path: `/mcp/${ADMIN}` }
    );
    assert.equal(
      viaPath.status,
      200,
      `POST /mcp/<admin> returned ${viaPath.status}`
    );
    assert.equal(
      viaPath.result?.isError,
      false,
      viaPath.result?.content?.[0]?.text
    );
    assert.equal(await head(h), 28, 'f1 writes 28 ledger rows');

    before = await head(h);
    const badPath = await rpc(
      h,
      'tools/call',
      { name: 'run_scenario', arguments: { id: 'f1' } },
      { path: '/mcp/wrong' }
    );
    assert.equal(
      badPath.status,
      401,
      `POST /mcp/wrong returned ${badPath.status}`
    );
    assert.equal(badPath.error?.code, -32001);
    assert.equal(
      await head(h),
      before,
      'POST /mcp/wrong moved the ledger head'
    );

    // Reads need no bearer and never carry a token.
    for (const name of [
      'list_agents',
      'get_alerts',
      'get_action_log',
      'get_system_health',
    ]) {
      const res = await tool(h, name, {});
      assert.equal(
        res.status,
        200,
        `${name} without a bearer returned ${res.status}`
      );
      assert.equal(res.result?.isError, false, res.result?.content?.[0]?.text);
    }

    const agents = (await tool(h, 'list_agents', {})).result.structuredContent
      .agents;
    assert.equal(agents.length, 7);
    for (const agent of agents) {
      assert.equal(
        Object.hasOwn(agent, 'token'),
        false,
        `list_agents leaked a token for ${agent.id}`
      );
    }
  } finally {
    output.push(h.out.join(''));
    await cleanup(h);
  }
});

test('S4.2: the gateway refuses unknown, unpermitted and quarantined writers', async () => {
  const h = await start({ writes: 'bearer' });
  try {
    const before = await head(h);
    assert.equal(before, 9);

    const probe = (args) => {
      const result = runScript(h, 'scripts/probe-write.js', args);
      return { ...result, json: JSON.parse(result.stdout.trim()) };
    };

    const unknown = probe([
      'tok_unknown_0000',
      'update_order',
      'ORD-1042',
      'qty',
      '50',
    ]);
    assert.equal(unknown.json.ok, false);
    assert.equal(unknown.json.reason, 'unknown_token');
    assert.equal(await head(h), before, 'unknown_token moved the ledger head');

    // AG-PAY holds only `payments`, so an invoice write is not permitted.
    const unpermitted = probe([
      'tok_pay_2e6d',
      'update_invoice',
      'INV-1042',
      'qty',
      '50',
    ]);
    assert.equal(unpermitted.json.ok, false);
    assert.equal(unpermitted.json.reason, 'no_permission');
    assert.equal(await head(h), before, 'no_permission moved the ledger head');

    const quarantine = await tool(
      h,
      'quarantine_agent',
      { agent_id: 'AG-BILL' },
      { bearer: ADMIN }
    );
    assert.equal(
      quarantine.result?.isError,
      false,
      quarantine.result?.content?.[0]?.text
    );
    assert.equal(await head(h), before + 1, 'quarantine ledgered status change');

    const quarantined = probe([
      'tok_bill_c4a9',
      'update_invoice',
      'INV-1042',
      'qty',
      '50',
    ]);
    assert.equal(quarantined.json.ok, false);
    assert.equal(quarantined.json.reason, 'agent_quarantined');
    assert.equal(
      await head(h),
      before + 1,
      'agent_quarantined moved the ledger head'
    );

    const release = await tool(
      h,
      'release_agent',
      { agent_id: 'AG-BILL' },
      { bearer: ADMIN }
    );
    assert.equal(
      release.result?.isError,
      false,
      release.result?.content?.[0]?.text
    );
    assert.equal(await head(h), before + 2, 'release ledgered status change');

    const allowed = probe([
      'tok_bill_c4a9',
      'update_invoice',
      'INV-1042',
      'qty',
      '50',
    ]);
    assert.equal(allowed.json.ok, true, allowed.stdout + allowed.stderr);
    assert.equal(allowed.json.seq, before + 3);
    assert.equal(
      await head(h),
      before + 3,
      'the released agent write moved the head by one'
    );
  } finally {
    output.push(h.out.join(''));
    await cleanup(h);
  }
});
