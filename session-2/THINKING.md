# Session 2 — working notes
Append only. The ◆ tasks' numbered plans and the root cause of failed gates. Bullets, not prose. 20 lines per task maximum; anything longer is a decision.

## P1.2 — versioned migrations
1. Assumption: `src/schema.sql` is the frozen v0 baseline; migration 0001 wraps it and db.js stops reading it directly.
2. Each pending migration runs inside `db.transaction` with `user_version` set in the same transaction, so a throw rolls back both DDL and the version.
3. v0 adoption only when the sorted table set exactly equals BASELINE; any extra or missing table refuses instead of guessing.
4. `open()` keeps its signature and default config; file DBs switch to WAL, all DBs get busy_timeout and synchronous=FULL before migrating.
5. Side effect: existing seeded DBs (v0, 10 tables) are adopted in place with no data loss; `:memory:` skips WAL only.
6. Trade-off: WAL leaves `-wal`/`-shm` files beside file DBs; tests must close every DB so temp dirs can be removed.
7. Test 5 passes a custom `list` whose `up` creates a table then throws, proving the version stays 0 and no partial table remains.

## P1.4 — atomic repair
1. Assumption: better-sqlite3 nests the gateway's `.immediate()` write transaction as a savepoint inside an outer `db.transaction(...)`, so an inner abort unwinds the whole repair.
2. Wrap the existing body in `repairAtomic(db, alertId)` and call it once via `db.transaction(...)()`; keep the exported `repair(db, alertId)` name, signature and result shape.
3. Log `repair.done` only after the transaction returns (commit), so a rolled-back repair emits no success line; include `seqs` as the write seqs.
4. Trade-off: the alert lookup and window-head read now run inside the transaction too — harmless, they are reads.
5. `tools.js` maps a thrown repair to `fail('repair failed and was rolled back: <msg>')`; pre-checks (missing/closed alert) keep their existing messages.
6. Test 1 injects a BEFORE INSERT trigger on `ledger` for `AG-REPAIR`/`tax`; the tax write is seq 31, after qty and net, so its abort proves earlier writes also roll back (count stays 28, incidents empty).
7. Test 2 drops the trigger and re-repairs the same world: seqs 29–32, 15/3/1/0, seven rules pass, PAY-1042 95580, `verifyReceipt(1,32)` ok.
8. Test 3 calls the `rollback_agent` handler the way `mcp.js` does (`tool.handler(db, args)`), with the trigger present.

## P1.8 — hashed tokens
1. Assumption: development/test use the deterministic `DEV_SECRET`, so one `TOKEN_SECRET` yields the same hash in open, seed, gateway and rotate; production still refuses a short secret.
2. Store only `'h1:' + HMAC-SHA256(token, secret)`; `authority` is `authorityOf(storedHash)` = `'h1:'` + 12 hex, so the ledger never holds the plaintext or a usable prefix (D4).
3. Migration 0002 hashes every agent whose token is not already `h1:` inside migrate's per-migration transaction and bumps `user_version` to 2; legacy ledger rows keep their old authority (append-only).
4. Seed keeps plaintext only in exported `FIXTURE_TOKENS` (marked demo-only) and inserts hashes; `agents.js`/`repair.js` source the caller tokens from that constant, and they still work because the gateway hashes what is presented.
5. Gateway resolves with `WHERE token = hashToken(presented)`; the unknown-token error keeps naming the presented value but nothing secret is persisted to the ledger or the structured log.
6. Rotation prints the new plaintext once to stdout, stores only its hash, logs `token.rotated` with `agent_id`, and exits 1 for an unknown agent.
7. Trade-off: rotating changes only future authority prefixes; old rows cannot be scrubbed without breaking the chain.
8. Frozen-test edits: `test/s03.test.js:26,57,61`, `test/s05.test.js:83-91` and `test/s07.test.js:46` change only the literal authority expectation; `test/s13-migrate.test.js:27,48` now assert `migrations.at(-1).id`, so a new migration does not need a test edit (logged in STATE.md).

## P1.9 — append-only ledger and archived reset
1. Assumption: migration 0003 owns the two trigger DDL and exports the SQL strings; reset.js imports them, so migration and recreate cannot diverge.
2. seed.js gains a synchronous `seedSync` core; the existing async `seed` wraps it, letting resetWorld run it inside one transaction so a throw rolls back the whole reset.
3. resetWorld archives with `VACUUM INTO` outside any transaction only for a file DB with `archiveDir`; name is UTC compact ts + 4 random hex, prune keeps the newest 5 by mtime.
4. Step 2 is one transaction: drop both triggers, delete every user table + sqlite_sequence, `seedSync`, recreate both triggers; a `finally` re-checks `count(*) = 2` and throws `reset: append-only triggers missing` otherwise.
5. tools.js gates `reset_demo_data` and `run_scenario` on `config.allowReset` (third handler arg defaulting to `loadConfig()`), calls resetWorld first, keeps the existing success shapes.
6. Frozen-test edit is only `db.exec('DROP TRIGGER IF EXISTS ledger_no_update')` before the six tamper UPDATEs in s08/s16/s18; no assertion or test-count change.
7. s20 proves UPDATE/DELETE abort, then resetWorld on a file DB writes one openable archive holding the old head and leaves a seq-1..9 verified chain with both triggers back; temp dir closed in `after`.

## P2.1 — SDK spike
1. Assumption: `@modelcontextprotocol/server@2.4.0` is the real v2 package; its `exports["."]` is `dist/index.{mjs,cjs}` with types `dist/index.d.mts`.
2. Read the .d.mts: `createMcpHandler(factory, options?) → McpHttpHandler { fetch, close, notify, bus }`; factory returns a fresh `McpServer` or `Server` per request.
3. `registerTool` `inputSchema` is typed `StandardSchemaWithJSON` (Standard Schema v1 + `~standard.jsonSchema`), not a JSON Schema object — spike proves the raw object yields HTTP 500.
4. `z.object(...)` and the SDK's `fromJsonSchema(json)` both register; zod adds `$schema` to the emitted inputSchema, `fromJsonSchema` passes it through verbatim.
5. Therefore a Standard Schema is required → `SCHEMA_BRIDGE=zod`; add `zod@4.6.7` explicitly (already the SDK's transitive dependency) per D16/D12.
6. Legacy stateless fallback (default) answers `tools/list` with no prior `initialize` (verified) and always SSE; modern 2026-07-28 answers JSON by default and needs the `Mcp-Method` header + `_meta` envelope.
7. Install hazard: the junction node_modules made npm rebuild better-sqlite3 from source and fail (no VS toolchain); restored the prebuilt tree and let npm add only the SDK/zod, so no native rebuild.
8. Frozen surface: `npm ls --omit=dev --all` and every signature pasted into `docs/sdk-notes.md`; `npm test` stays 84 pass.

## P2.2 — SDK transport and auth
1. Assumption: the installed SDK's default legacy stateless leg always answers SSE and 406s without `Accept: application/json, text/event-stream`; the node edge adds that header and unwraps the single `data:` frame to JSON without re-serialising the JSON-RPC payload, so frozen s11 and mcp-smoke keep `JSON.parse`.
2. Assumption: `tools/list` fidelity is mandatory; `src/schema-bridge.js` `toZod` validates with zod but returns the original JSON Schema from `~standard.jsonSchema.input()`, so there is no `$schema`/required drift (spiked against the installed 2.4.0).
3. Trade-off: `createApp` owns one `createMcpHandler(() => buildServer(db, config))`; auth, size, content-type and path routing sit in front of it, and `mcp.call` is logged after forwarding so the tool/auth is known.
4. Side effect: `/health` keeps `ok:true` next to `status:'ok'` because frozen s11 polls `body.ok===true`; P2.3 may widen the shape without dropping that field.
5. Side effect: `src/mcp.js`'s main guard dynamically imports `server.js#run()` so `npm run mcp` and s11 both exercise the SDK, and `start()` maps `REWIND_DB` to `DB_PATH` for the frozen s11 env.
6. Auth compares the bearer header and the `/mcp/<secret>` path segment with sha256 + `timingSafeEqual`; a denial logs `mcp.denied` and returns before the handler, so the ledger head cannot move (asserted in s21).
7. Tests: s21 is exactly two in-process `createApp` cases on port 0 with temp file DBs; no frozen test or golden file is edited.
