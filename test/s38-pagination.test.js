import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { open } from '../src/db.js';
import { seed } from '../src/seed.js';
import { runScenario } from '../src/agents.js';
import { getActionLog } from '../src/tools.js';

test('get_action_log legacy call (no cursor args) is byte-identical', async () => {
  const db = open(':memory:');
  await seed(db);
  await runScenario(db, 'f1');
  const legacy = getActionLog(db, {});
  assert.equal(legacy.structuredContent.entries.length, 28);
  assert.equal(Object.hasOwn(legacy.structuredContent, 'next_cursor'), false);
  db.close();
});

test('get_action_log cursor pagination with after_seq and limit [LED-08]', async () => {
  const db = open(':memory:');
  await seed(db);
  await runScenario(db, 'f1');

  const page1 = getActionLog(db, { limit: 10 });
  assert.equal(page1.structuredContent.entries.length, 10);
  assert.equal(page1.structuredContent.next_cursor, 10);

  const page2 = getActionLog(db, { after_seq: 10, limit: 10 });
  assert.equal(page2.structuredContent.entries.length, 10);
  assert.equal(page2.structuredContent.entries[0].seq, 11);
  assert.equal(page2.structuredContent.next_cursor, 20);

  const page3 = getActionLog(db, { after_seq: 20, limit: 10 });
  assert.equal(page3.structuredContent.entries.length, 8);
  assert.equal(page3.structuredContent.entries[0].seq, 21);
  assert.equal(page3.structuredContent.next_cursor, null);

  // Combined with entity filter.
  const filtered = getActionLog(db, { entity: 'INV-1042', limit: 5 });
  assert.equal(filtered.structuredContent.entries.length, 5);
  assert.ok(filtered.structuredContent.next_cursor !== null);

  db.close();
});

test('limit is capped at 200 and invalid values are rejected', async () => {
  const db = open(':memory:');
  await seed(db);
  await runScenario(db, 'f1');

  const overLimit = getActionLog(db, { limit: 9999 });
  assert.equal(overLimit.isError, true);
  assert.match(overLimit.content[0].text, /limit/i);

  const capped = getActionLog(db, { limit: 200 });
  assert.equal(capped.structuredContent.entries.length, 28);

  const bad = getActionLog(db, { limit: 0 });
  assert.equal(bad.structuredContent, undefined);
  assert.equal(bad.isError, true);

  const badAfter = getActionLog(db, { after_seq: -1 });
  assert.equal(badAfter.isError, true);

  db.close();
});
