// ---------------------------------------------------------------------------
// Lab fault injection (P3-12).
//
// Provides fault injection functions for simulating provider failures and data
// corruption in the lab environment.
// ---------------------------------------------------------------------------

export const FAULT_TYPES = Object.freeze(['corrupt_value', 'delay', 'drop']);

/**
 * Inject a fault into a write value based on the fault type.
 *
 * @param {string} faultType - type of fault to inject
 * @param {unknown} value - original value
 * @returns {unknown} the faulted value
 */
export function injectFault(faultType, value) {
  switch (faultType) {
    case 'corrupt_value':
      if (typeof value === 'number') return value * 10;
      if (typeof value === 'string') return value + '_FAULTED';
      return value;
    case 'delay':
      return value;
    case 'drop':
      return undefined;
    default:
      return value;
  }
}

export default { FAULT_TYPES, injectFault };
