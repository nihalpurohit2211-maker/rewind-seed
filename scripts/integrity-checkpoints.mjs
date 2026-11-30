import { createHmac } from 'node:crypto';
import { open } from '../src/db.js';

function canonicalEvent(event) {
  const { id, ...rest } = event;
  return JSON.stringify({ id, ...rest });
}

export async function generateCheckpoints(dbPath, checkpointKey) {
  const db = open(dbPath, { readonly: true });
  try {
    const events = db.prepare('SELECT * FROM control_events ORDER BY rowid').all();
    const checkpoints = [];
    let prev = '0'.repeat(64);
    for (const event of events) {
      const body = canonicalEvent(event);
      const hash = createHmac('sha256', checkpointKey).update(canonicalEvent(body) + prev).digest('hex');
      checkpoints.push({
        seq: event.id,
        event_type: event.event_type,
        actor: event.actor,
        actor_role: event.actor_role,
        ref_type: event.ref_type,
        ref_id: event.ref_id,
        payload: event.payload,
        at: event.at,
        prev_hash: prev,
        head_hash: hash,
      });
      prev = hash;
    }
    return { checkpoints, headHash: prev, totalEvents: checkpoints.length };
  } finally {
    db.close();
  }
}

export async function verifyCheckpoints(dbPath, checkpointKey, checkpoints) {
  let prev = '0'.repeat(64);
  for (const cp of checkpoints) {
    const body = {
      event_type: cp.event_type,
      actor: cp.actor,
      actor_role: cp.actor_role,
      ref_type: cp.ref_type,
      ref_id: cp.ref_id,
      payload: cp.payload,
      at: cp.at,
    };
    const expectedHash = createHmac('sha256', checkpointKey).update(canonicalEvent(body) + prev).digest('hex');
    if (cp.head_hash !== expectedHash) {
      return { ok: false, atSeq: cp.seq, expected: expectedHash, got: cp.head_hash };
    }
    prev = cp.head_hash;
  }
  return { ok: true, headHash: prev, totalEvents: checkpoints.length };
}
