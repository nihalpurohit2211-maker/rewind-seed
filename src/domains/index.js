// ---------------------------------------------------------------------------
// Domain packs (P3-06).
//
// A domain pack is the interface between the engine and a business domain.
// It wraps existing rules, repair and attribution with no behaviour change,
// and versions every rule as `id@v`.
//
// Interface (the pack contract):
//   pack.rules    : Array<{ id: `name@v`, sentence, fields, field, check }>
//   pack.repair   : (db, alertId, options) => repair result
//   pack.attribute: (db, alertId) => attribution result
// ---------------------------------------------------------------------------

import { rules } from '../rules.js';
import repair from '../repair.js';
import attribute from '../attribution.js';

// Rules are versioned `id@v` so a rule change bumps its version (DET-03,
// INC-05). The version is the pack version; every rule in the pack shares it.
const PACK_VERSION = '1';

function versionedRules() {
  return rules.map((rule) => ({
    ...rule,
    id: `${rule.id}@v${PACK_VERSION}`,
  }));
}

/** The invoice domain pack: existing rules, repair and attribution, wrapped. */
export function invoicePack() {
  return {
    domain: 'invoice',
    rules: versionedRules(),
    repair: (db, alertId, options = {}) => repair(db, alertId, options),
    attribute: (db, alertId) => attribute(db, alertId),
  };
}

export const domains = Object.freeze({ invoice: invoicePack() });

export default domains;
