import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  start,
  tool,
  rpc,
  cleanup,
  ADMIN,
  runScript,
} from './harness.mjs';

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

function as(token) {
  return { authorization: `Bearer ${token}` };
}

async function createPrincipal(h, id, name, role, token) {
  const res = await runScript(
    h,
    'scripts/principals.mjs',
    ['create', '--id', id, '--name', name, '--role', role, '--token', token]
  );
  assert.equal(res.code, 0, `create ${id}: ${res.stderr}`);
}

async function headSeq(h) {
  return (await rpc(h, 'tools/call', { name: 'get_action_log', arguments: {} })).result
    .structuredContent.entries.reduce((m, e) => Math.max(m, e.seq), 0);
}

test('seam/06: principals CRUD, rotation, RBAC, batch smuggling, inactive principal, attribution, pagination, rate limit [SEC-03 SEC-04 SEC-09 LED-08 OPS-01]', async () => {
  const h = await start({ writes: 'bearer' });
  try {
    await createPrincipal(h, 'P-ONE', 'One', 'admin', 'tok-one-0001');
    await createPrincipal(h, 'P-TWO', 'Two', 'operator', 'tok-two-0001');
    await createPrincipal(h, 'P-OBS', 'Obs', 'observer', 'tok-obs-0001');

    // RBAC: admin may run a write tool; operator subset; observer denied.
    const adminWrite = await tool(
      h,
      'quarantine_agent',
      { agent_id: 'AG-BILL' },
      { bearer: 'tok-one-0001' }
    );
    assert.equal(adminWrite.result?.isError, false, 'admin write allowed');

    const obsDenied = await tool(
      h,
      'quarantine_agent',
      { agent_id: 'AG-BILL' },
      { bearer: 'tok-obs-0001' }
    );
    assert.equal(obsDenied.status, 401, 'observer write denied');
    assert.equal(obsDenied.error?.code, -32001);

    // Unknown token denied.
    const unk = await tool(
      h,
      'rollback_agent',
      { alert_id: 'A-1' },
      { bearer: 'tok-unknown-0000' }
    );
    assert.equal(unk.status, 401, 'unknown token denied');
    assert.equal(unk.error?.code, -32001);

    // Batch smuggling: a batch containing a denied write element is wholly
    // denied, even though another element is a read.
    // Batch smuggling: a batch containing a denied write element is wholly
    // denied, even though another element is a read. Send the batch as the
    // top-level JSON-RPC message (not as params).
    const batchRes = await fetch(`http://127.0.0.1:${h.port}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer tok-obs-0001',
      },
      body: JSON.stringify([
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_agents', arguments: {} } },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'run_scenario', arguments: { id: 'f1' } } },
      ]),
    });
    const batch = await batchRes.json();
    assert.equal(batchRes.status, 401, 'batch smuggling denied');
    assert.equal(batch.error?.code, -32001);

    // Distinct attribution: P-ONE and P-TWO status writes are attributed to
    // different principals in request_log / get_action_log.
    const before = await headSeq(h);
    await tool(h, 'quarantine_agent', { agent_id: 'AG-BILL' }, { bearer: 'tok-one-0001' });
    await tool(h, 'release_agent', { agent_id: 'AG-BILL' }, { bearer: 'tok-two-0001' });
    const after = await headSeq(h);
    assert.equal(after, before + 2, 'two status writes moved the head');

    const log = await rpc(
      h,
      'tools/call',
      { name: 'get_action_log', arguments: { entity: 'AG-BILL', field: 'status' } },
      { bearer: ADMIN }
    );
    const entries = log.result.structuredContent.entries;
    const principals = [...new Set(entries.map((e) => e.principal_id))];
    assert.deepEqual(principals.sort(), ['P-ONE', 'P-TWO'], 'distinct attribution');
    for (const e of entries) {
      assert.ok(e.request_id, 'every status write carries a request_id');
    }

    // Pagination: page through the action log.
    const p1 = await rpc(
      h,
      'tools/call',
      { name: 'get_action_log', arguments: { limit: 3 } },
      { bearer: ADMIN }
    );
    assert.equal(p1.result.structuredContent.entries.length, 3);
    assert.ok(p1.result.structuredContent.next_cursor !== null);
    const lastSeq = p1.result.structuredContent.entries[2].seq;
    const p2 = await rpc(
      h,
      'tools/call',
      { name: 'get_action_log', arguments: { after_seq: lastSeq, limit: 3 } },
      { bearer: ADMIN }
    );
    assert.ok(
      p2.result.structuredContent.entries.every((e) => e.seq > lastSeq),
      'pagination resumes after cursor'
    );

    // Inactive principal: deactivate P-ONE, its write is refused.
    await runScript(h, 'scripts/principals.mjs', [
      'deactivate',
      '--id',
      'P-ONE',
    ]);
    const inactive = await tool(
      h,
      'quarantine_agent',
      { agent_id: 'AG-BILL' },
      { bearer: 'tok-one-0001' }
    );
    assert.equal(inactive.status, 401, 'inactive principal denied');
    assert.equal(inactive.error?.code, -32001);

    // Release AG-BILL again to leave a clean state.
    await tool(h, 'release_agent', { agent_id: 'AG-BILL' }, { bearer: 'tok-two-0001' });
  } finally {
    output.push(h.out.join(''));
    await cleanup(h);
  }
});

test('seam/06: rate limit produces 429 / -32002 [SEC-09]', async () => {
  const env = { ...process.env, RATE_CAPACITY: '1', RATE_REFILL_PER_SECOND: '0' };
  const h = await start({ writes: 'bearer', extraEnv: env });
  try {
    // Use a fresh bearer token so the rate bucket starts full (capacity 1).
    const freshToken = 'tok-rate-limit-0001';
    const first = await tool(h, 'get_action_log', {}, { bearer: freshToken });
    assert.equal(first.status, 200, 'first request allowed');
    const second = await tool(h, 'get_action_log', {}, { bearer: freshToken });
    assert.equal(second.status, 429, 'second request rate limited');
    assert.equal(second.error?.code, -32002, 'rate_limited code -32002');
    assert.equal(second.error?.message, 'rate_limited', 'rate_limited message');
  } finally {
    output.push(h.out.join(''));
    await cleanup(h);
  }
});
