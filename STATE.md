# Rewind — state

## tasks
P0.1 | PASS | 0c749dd
P0.2 | PASS | 887f957
P1.1 | PASS | 45e7826
P1.2 | PASS | e624548
P1.3 | PASS | 3935642
P1.4 | PASS | 4c15505ab4534a252ac91d4c13c77d0f89ab49f7
P1.5 | PASS | ca71434
P1.6 | PASS | aee09f9
P1.7 | PASS | 9a0abfa
P1.8 | PASS | 3c84f3a9274b02e18dc41c193c76172ba0de9991
P1.9 | PASS | cb84ddc5f442ccdca06862c2a085b1924e6fa3a6
P2.1 | PASS | e0fb758b583498d7b520f4dcc72ed885ed6801e1
P2.2 | PASS | 75824da3f6facb4a668563601b4241e8fe490a8d
P2.3 | PASS | e3e6f499821955d906682979fb283cff08b0abf6
P3.1 | PASS | c4434c47f21b452c1c1ac3985d9e0f559d61dfc7
P3.2 | PASS | 85ad9c30f1991cdc1366ac0e22eee8ee92fbac9e
P3.3 | PASS | 65f5d9a4b8a694f84e8a55bfa5e97dcb194c1d81
P3.4 | PASS | b259fc13427c6bc3072e873b230961dfb5c1e7be
P4.1 | PASS | b82e9f366e9e26f638b7e3268153fc3b2b2e9b5e
P4.2 | PASS | 0f714a0045a3694c843ec6c6417697a615db1768
P4.3 | PASS | 7ab49587f4cb1b454ebaf72109dc871d6358bef6
P5.1 | PASS | dde516123f8e34214de54bcda5fb04fac026464a
P5.2 | PASS | d360d86
W1.1 | PASS | 46cffd7
W1.3 | PASS | 1fab475
W1.6 | PASS | 177a31f
W1.4 | PASS | 31c0ca4
W1.1b | PASS | 4c563d4
W1.2 | PASS | 9da60d9
W1.5 | PASS | c16592b
W1.7 | PASS | a26a8c1
W2.1 | PASS | b4d4a62
W2.2 | PASS | 8be4ac1
W2.3 | PASS | ba3df64
W2.4 | PASS | c75c9c6
W2.5 | PASS | 6359219
W3.2 | PASS | b755895
WAVE4 | PASS | 49c1dd9
W3.1 | PASS | ab44be9
W3.3 | BLOCKED | external form URL
W3.4 | PASS | ab44be9 + tag v1.1.0-demo

## failures

## env
SESSION_DIR=session-2
DOCKER=absent
CI=github-actions
FLY=present
BASH=absent
SDK=ok
SCHEMA_BRIDGE=zod
NEEDS_BUILD_TOOLS=unknown
DEPLOY_APP=rewind-ledger
DEPLOY_URL=https://rewind-ledger.fly.dev

## resume
DONE at `v1.1.0-demo` (ab44be9).
- all seven GOAL binaries observed and recorded in DONE.md, except binary 7's submission half: the
  submission form URL is not in the repo, so filing needs the human's link. DONE.md holds the
  copy-paste submission table.
- verification re-run at the tag: verify:all 108/108 + smoke 4/4 + golden ok + seam 10/10; preflight
  PASS 8/8 twice; check-docs ok; live / 200, /proof 200, Origin evil 403, /health?deep=1 rows 28 /
  alerts 2 / rules 2 / intact true.
- deploy: `flyctl deploy --app rewind-ledger --ha=false --remote-only` (two deploys this session).
- next: upload demo.mp4, file the form, paste the URL into DONE.md, re-tag if needed.