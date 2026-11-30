// ---------------------------------------------------------------------------
// Invoice domain authority map (D2, SEC-04, SEC-05, SEC-06).
//
// Maps each invoice-domain action to the set of roles permitted to perform it.
// The engine enforces this at the authority layer; the MCP transport enforces
// it again at the boundary (P2-03 RBAC matrix mirrors this). Identity comes
// from the token only -- no tool accepts agent_id or principal_id in its
// payload.
// ---------------------------------------------------------------------------

export const INVOICE_AUTHORITY = Object.freeze({
  approve_po: new Set(['admin', 'approver']),
  update_invoice: new Set(['admin', 'operator']),
  receive_po: new Set(['admin', 'operator']),
  pay_invoice: new Set(['admin', 'operator']),
  mark_paid: new Set(['admin', 'operator']),
  note: new Set(['admin', 'operator', 'observer']),
  rollback_agent: new Set(['admin', 'operator']),
});

export function authorityFor(action) {
  return INVOICE_AUTHORITY[action] || new Set();
}

export function isAuthorized(action, role) {
  return authorityFor(action).has(role);
}

export default { INVOICE_AUTHORITY, authorityFor, isAuthorized };
