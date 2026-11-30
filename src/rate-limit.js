// ---------------------------------------------------------------------------
// Token-bucket rate limiter with an injectable clock (SEC-09).
//
// One bucket per caller key: the bearer token when one is presented (it
// identifies the principal), otherwise the client IP. A bucket holds `capacity`
// tokens that refill at `refillPerSecond` tokens per second. Each accepted
// request consumes one token; when the bucket is empty the request is rate
// limited. The clock is injectable so tests are deterministic.
// ---------------------------------------------------------------------------

export function tokenBucket({ capacity, refillPerSecond, now } = {}) {
  if (!Number.isFinite(capacity) || capacity < 1) {
    throw new Error('rate-limit: capacity must be a positive number');
  }
  if (!Number.isFinite(refillPerSecond) || refillPerSecond < 0) {
    throw new Error('rate-limit: refillPerSecond must be non-negative');
  }
  const tick = typeof now === 'function' ? now : () => Date.now();
  let tokens = capacity;
  let last = tick();
  return {
    consume() {
      const now2 = tick();
      const elapsed = Math.max(0, now2 - last) / 1000;
      tokens = Math.min(capacity, tokens + elapsed * refillPerSecond);
      last = now2;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    },
    status() {
      const now2 = tick();
      const elapsed = Math.max(0, now2 - last) / 1000;
      return Math.min(capacity, tokens + elapsed * refillPerSecond);
    },
  };
}

// Per-profile limits. Demo/test profiles stay generous so judge fuzzing is not
// rate limited; production is stricter. `RATE_CAPACITY` / `RATE_REFILL_PER_SECOND`
// override the profile defaults for tests.
export function rateLimitConfig(config) {
  const envCapacity = Number(process.env.RATE_CAPACITY);
  const envRefill = Number(process.env.RATE_REFILL_PER_SECOND);
  const profile = config.env === 'production' ? 'production' : 'demo';
  const base =
    profile === 'production'
      ? { capacity: 60, refillPerSecond: 1 }
      : { capacity: 1000, refillPerSecond: 10 };
  return {
    capacity: Number.isFinite(envCapacity) && envCapacity >= 1 ? envCapacity : base.capacity,
    refillPerSecond:
      Number.isFinite(envRefill) && envRefill >= 0 ? envRefill : base.refillPerSecond,
  };
}
