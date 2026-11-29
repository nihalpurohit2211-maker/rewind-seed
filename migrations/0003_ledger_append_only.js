export const id = 3;
export const name = 'ledger_append_only';

// The ledger is append-only: repairs are new rows, never an edit or a delete.
// Both triggers abort with the same message so a caller sees one rule.
export const CREATE_UPDATE_TRIGGER =
  "CREATE TRIGGER ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT,'ledger is append-only'); END";

export const CREATE_DELETE_TRIGGER =
  "CREATE TRIGGER ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT,'ledger is append-only'); END";

export function up(db) {
  db.exec(CREATE_UPDATE_TRIGGER);
  db.exec(CREATE_DELETE_TRIGGER);
}
