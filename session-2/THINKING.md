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
