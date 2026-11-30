// ---------------------------------------------------------------------------
// Lab ground truth (P3-12).
//
// Ground truth describes the correct (unfaulted) state of the world. It lives
// in a separate file so it can be audited independently from the simulation
// code.
// ---------------------------------------------------------------------------

export const GROUND_TRUTH = {
  invoices: {
    'INV-1042': { qty: 40, net: 16200, tax: 2916, payable: 19116 },
    'INV-1017': { qty: 10, net: 8100, tax: 1458, payable: 9558 },
  },
  purchase_orders: {
    'PO-1042': { approved_total: 18000, discount_rate: 0.1, tax_rate: 0.18 },
    'PO-1017': { approved_total: 9000, discount_rate: 0.1, tax_rate: 0.18 },
  },
};

export function groundTruthFor(entity) {
  for (const [type, entities] of Object.entries(GROUND_TRUTH)) {
    if (entities[entity]) return { type, ...entities[entity] };
  }
  return null;
}

export default GROUND_TRUTH;
