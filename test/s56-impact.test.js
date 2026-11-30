import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import {
  buildEdges,
  traverse,
  computeScope,
  tableOutput,
  graphOutput,
  EDGE_CONFIRMED,
  EDGE_DERIVED,
  EDGE_INFERRED,
} from '../src/engine/impact.js';
import { createIncident } from '../src/engine/incidents.js';

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-p309-'));
  const db = open(join(dir, 'world.db'));
  await seed(db);
  await runScenario(db, 'f1');
  createIncident(db, {
    alertId: 'A-1',
    firstBadSeq: 10,
    actor: 'AG-CONTROL',
    actorRole: 'system',
  });
  return { db, dir };
}

test('impact: buildEdges produces confirmed and derived edges', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const edges = buildEdges(db, { fromSeq: 10, toSeq: 28 });
  assert.ok(edges.length > 0);

  const types = new Set(edges.map((e) => e.type));
  assert.ok(types.has(EDGE_CONFIRMED), 'has confirmed edges');
  assert.ok(types.has(EDGE_DERIVED), 'has derived edges');

  for (const edge of edges) {
    assert.ok(['confirmed', 'derived', 'inferred'].includes(edge.type));
    assert.ok(typeof edge.seq === 'number');
    assert.ok(typeof edge.source === 'string');
    assert.ok(typeof edge.target === 'string');
  }
});

test('impact: traverse is bounded with truncation flag', () => {
  const edges = [
    { source: 'A', target: 'B', type: 'confirmed', seq: 1, tool: 't', field: 'f' },
    { source: 'B', target: 'C', type: 'confirmed', seq: 2, tool: 't', field: 'f' },
    { source: 'C', target: 'D', type: 'confirmed', seq: 3, tool: 't', field: 'f' },
    { source: 'D', target: 'E', type: 'confirmed', seq: 4, tool: 't', field: 'f' },
  ];

  const small = traverse(edges, ['A'], { maxNodes: 3, maxDepth: 10 });
  assert.equal(small.truncated, true, 'truncated when node limit hit');
  assert.ok(small.nodes.length <= 3);

  const full = traverse(edges, ['A'], { maxNodes: 100, maxDepth: 10 });
  assert.equal(full.truncated, false, 'not truncated within bounds');
  assert.equal(full.nodes.length, 5);
});

test('impact: f1 scope includes PAY-1042 as external effect [P3-09]', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const scope = computeScope(db, { incidentId: 'INC-A-1', fromSeq: 10, toSeq: 28 });

  assert.ok(Array.isArray(scope.scope));
  assert.ok(Array.isArray(scope.preserve_set));
  assert.ok(Array.isArray(scope.edges));

  // PAY-1042 (the payment issued against broken data) is an external effect
  // and must appear in the impact scope.
  assert.ok(
    scope.scope.includes('PAY-1042'),
    `PAY-1042 should be in impact scope, got: ${scope.scope.join(', ')}`
  );
});

test('impact: tableOutput and graphOutput produce correct shapes', async (t) => {
  const { db, dir } = await fresh();
  t.after(async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const edges = buildEdges(db, { fromSeq: 10, toSeq: 28 });
  const scope = computeScope(db, { incidentId: 'INC-A-1', fromSeq: 10, toSeq: 28 });

  const table = tableOutput(edges, scope.scope);
  assert.ok(Array.isArray(table));
  for (const row of table) {
    assert.ok(typeof row.entity === 'string');
    assert.ok(typeof row.incoming_edges === 'number');
    assert.ok(Array.isArray(row.incoming_from));
  }

  const graph = graphOutput(scope.scope, edges);
  assert.ok(Array.isArray(graph.nodes));
  assert.ok(Array.isArray(graph.edges));
  assert.ok(graph.nodes.length > 0);
});
