// ---------------------------------------------------------------------------
// Impact engine (P3-09).
//
// Builds an entity impact graph from ledger writes and rule derivations,
// traverses it within bounded limits (with a truncation flag), and produces
// table and graph output. The scope includes external effects such as
// payments that were issued against broken data and must be re-issued.
// ---------------------------------------------------------------------------

export const EDGE_CONFIRMED = 'confirmed';
export const EDGE_DERIVED = 'derived';
export const EDGE_INFERRED = 'inferred';

// Default traversal bounds.
const DEFAULT_MAX_NODES = 200;
const DEFAULT_MAX_DEPTH = 10;

function canonicalEdgeKey(source, target, type) {
  return `${source}->${target}:${type}`;
}

// ---------------------------------------------------------------------------
// Edge builder
// ---------------------------------------------------------------------------

/**
 * Build impact edges from ledger writes and rule derivations.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ fromSeq?: number, toSeq?: number }} [options]
 * @returns {Array<{ source: string, target: string, type: string, seq: number, tool: string, field: string }>}
 */
export function buildEdges(db, { fromSeq, toSeq } = {}) {
  const seqFilter = [];
  const params = [];
  if (fromSeq !== undefined) {
    seqFilter.push('seq >= ?');
    params.push(fromSeq);
  }
  if (toSeq !== undefined) {
    seqFilter.push('seq <= ?');
    params.push(toSeq);
  }
  const where = seqFilter.length > 0 ? `WHERE ${seqFilter.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `SELECT seq, agent_id, tool, entity, field, old, new, source_doc FROM ledger ${where} ORDER BY seq`
    )
    .all(...params);

  const edges = [];
  const seen = new Set();

  for (const row of rows) {
    // Confirmed edges: a write that references another entity (via source_doc)
    // creates an edge from the referenced entity to the written entity, i.e.
    // the referenced entity affects the written entity.
    if (row.source_doc) {
      const key = canonicalEdgeKey(row.source_doc, row.entity, EDGE_CONFIRMED);
      if (!seen.has(key)) {
        seen.add(key);
        edges.push({
          source: row.source_doc,
          target: row.entity,
          type: EDGE_CONFIRMED,
          seq: row.seq,
          tool: row.tool,
          field: row.field,
        });
      }
    } else {
      // A write without a source reference is a self-edge on the written entity.
      const key = canonicalEdgeKey(row.entity, row.entity, EDGE_CONFIRMED);
      if (!seen.has(key)) {
        seen.add(key);
        edges.push({
          source: row.entity,
          target: row.entity,
          type: EDGE_CONFIRMED,
          seq: row.seq,
          tool: row.tool,
          field: row.field,
        });
      }
    }

    // Derived edges: every entity that is written is evaluated by rules, so
    // add a derived self-edge indicating rule evaluation on that entity.
    const dKey = canonicalEdgeKey(row.entity, row.entity, EDGE_DERIVED);
    if (!seen.has(dKey)) {
      seen.add(dKey);
      edges.push({
        source: row.entity,
        target: row.entity,
        type: EDGE_DERIVED,
        seq: row.seq,
        tool: row.tool,
        field: row.field,
      });
    }
  }

  return edges;
}

// ---------------------------------------------------------------------------
// Bounded traversal
// ---------------------------------------------------------------------------

/**
 * Traverse the edge graph from start entities, bounded by maxNodes and
 * maxDepth. Returns the visited nodes and a truncated flag when bounds are
 * hit.
 *
 * @param {Array<{source, target, type, ...}>} edges
 * @param {string[]} startEntities
 * @param {{ maxNodes?: number, maxDepth?: number }} [options]
 * @returns {{ nodes: string[], edges: object[], truncated: boolean }}
 */
export function traverse(edges, startEntities, { maxNodes, maxDepth } = {}) {
  const maxN = maxNodes ?? DEFAULT_MAX_NODES;
  const maxD = maxDepth ?? DEFAULT_MAX_DEPTH;

  const adjacency = {};
  for (const edge of edges) {
    if (!adjacency[edge.source]) adjacency[edge.source] = [];
    adjacency[edge.source].push(edge);
  }

  const visited = new Set(startEntities);
  const traversedEdges = [];
  const queue = startEntities.map((e) => ({ entity: e, depth: 0 }));
  let truncated = false;

  while (queue.length > 0) {
    const { entity: current, depth } = queue.shift();
    const outs = adjacency[current] || [];
    for (const edge of outs) {
      const target = edge.target;
      if (!visited.has(target)) {
        if (depth + 1 > maxD) {
          truncated = true;
          continue;
        }
        if (visited.size >= maxN) {
          truncated = true;
          break;
        }
        visited.add(target);
        queue.push({ entity: target, depth: depth + 1 });
      }
      traversedEdges.push(edge);
    }
    if (truncated && visited.size >= maxN) break;
  }

  return {
    nodes: [...visited],
    edges: traversedEdges,
    truncated,
  };
}

// ---------------------------------------------------------------------------
// Scope and preserve_set
// ---------------------------------------------------------------------------

/**
 * Compute the impact scope for an incident: the set of entities reachable
 * from the incident's alert entity through the write graph, including
 * external effects (e.g. payments issued against broken data). The
 * preserve_set contains entities that must be preserved (not rolled back).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ incidentId: string, fromSeq?: number, toSeq?: number }} options
 * @returns {{ scope: string[], preserve_set: string[], edges: object[] }}
 */
export function computeScope(db, { incidentId, fromSeq, toSeq } = {}) {
  const incident = db.prepare('SELECT * FROM incidents WHERE id = ?').get(incidentId);
  if (!incident) {
    throw new Error(`impact: unknown incident "${incidentId}"`);
  }

  const alert = db.prepare('SELECT * FROM alerts WHERE id = ?').get(incident.alert_id);
  if (!alert) {
    throw new Error(`impact: unknown alert "${incident.alert_id}"`);
  }

  const edges = buildEdges(db, { fromSeq, toSeq });
  const startEntities = [alert.entity];

  const { nodes, edges: traversed, truncated } = traverse(edges, startEntities);

  // External effects: entities written by system actors that are outside the
  // incident's core domain but affected by it (e.g. payments issued against
  // broken invoices). Mark them as preserve_set so they are not rolled back.
  const preserveSet = [];
  for (const edge of traversed) {
    if (edge.type === EDGE_INFERRED || edge.tool === 'pay_invoice') {
      if (!preserveSet.includes(edge.target)) preserveSet.push(edge.target);
    }
  }

  return {
    scope: nodes,
    preserve_set: preserveSet,
    edges: traversed,
    truncated,
  };
}

// ---------------------------------------------------------------------------
// Table and graph output
// ---------------------------------------------------------------------------

/**
 * Render the impact scope as a table: one row per entity with its incoming
 * edges.
 *
 * @param {Array<{source, target, type, ...}>} edges
 * @param {string[]} scope
 * @returns {Array<{ entity, incoming_edges: number, incoming_from: string[] }>}
 */
export function tableOutput(edges, scope) {
  const incoming = {};
  for (const edge of edges) {
    if (edge.source === edge.target) continue;
    if (!incoming[edge.target]) incoming[edge.target] = [];
    if (!incoming[edge.target].includes(edge.source)) {
      incoming[edge.target].push(edge.source);
    }
  }

  return scope.map((entity) => ({
    entity,
    incoming_edges: (incoming[entity] || []).length,
    incoming_from: incoming[entity] || [],
  }));
}

/**
 * Render the impact scope as a graph: nodes and edges.
 *
 * @param {string[]} scope
 * @param {object[]} edges
 * @returns {{ nodes: object[], edges: object[] }}
 */
export function graphOutput(scope, edges) {
  const nodes = scope.map((entity) => ({ id: entity, label: entity }));
  return { nodes, edges };
}
