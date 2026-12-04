// ---------------------------------------------------------------------------
// Lab fault injection (P3-12).
//
// Provides fault injection functions for simulating provider failures and data
// corruption in the lab environment.
// ---------------------------------------------------------------------------

export const FAULT_TYPES = Object.freeze(['corrupt_value', 'delay', 'drop']);

/**
 * Inject a fault into a write value based on the fault type.
 * - `corrupt_value`: multiplies numbers by 10 or appends `_FAULTED` to strings.
 * - `delay`: returns `value` unchanged (synchronous runner models timing via `clock()`).
 * - `drop`: returns `undefined`, which `runner.runScenario` treats as a dropped/skipped write.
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
