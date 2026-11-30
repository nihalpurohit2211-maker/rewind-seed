// ---------------------------------------------------------------------------
// Lab simulated providers (P3-12).
//
// Provides simulated external providers for the lab. The refLookup boundary
// adapter is gated behind LAB_FAULTS: when set, ref lookups can return faulted
// data to test fault injection and detection.
// ---------------------------------------------------------------------------

export const PROVIDERS = {
  purchase_order: {
    'PO-1042': { id: 'PO-1042', approved_total: 18000, discount_rate: 0.1, tax_rate: 0.18 },
    'PO-1017': { id: 'PO-1017', approved_total: 9000, discount_rate: 0.1, tax_rate: 0.18 },
  },
};

/**
 * Boundary adapter for reference lookups. When LAB_FAULTS is set, lookups may
 * return faulted data to simulate provider corruption.
 *
 * @param {string} type - provider type (e.g. 'purchase_order')
 * @param {string} id - reference id
 * @returns {object|null} the reference record or null
 */
export function refLookup(type, id) {
  const providers = PROVIDERS[type];
  if (!providers) return null;
  const record = providers[id];
  if (!record) return null;

  if (process.env.LAB_FAULTS) {
    // Fault injection: corrupt numeric fields to simulate bad provider data.
    const faulted = { ...record };
    for (const key of Object.keys(faulted)) {
      if (typeof faulted[key] === 'number') {
        faulted[key] = faulted[key] * 2;
      }
    }
    return faulted;
  }

  return record;
}

export default { PROVIDERS, refLookup };
