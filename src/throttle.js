// Small in-memory attempt counter, keyed by account rather than by address.
// Complements the per-IP rate limit: guesses from many addresses still count
// against the same account. Counters are lost when the panel restarts.
export function createThrottle({ max, windowMs }) {
  const entries = new Map(); // key -> { count, resetAt }
  let nextSweep = 0;

  return {
    /** Counts one attempt. False when the key has used up its attempts. */
    hit(key, now = Date.now()) {
      if (now >= nextSweep) {
        for (const [k, e] of entries) if (e.resetAt <= now) entries.delete(k);
        nextSweep = now + windowMs;
      }
      let entry = entries.get(key);
      if (!entry || entry.resetAt <= now) {
        entry = { count: 0, resetAt: now + windowMs };
        entries.set(key, entry);
      }
      if (entry.count >= max) return false;
      entry.count += 1;
      return true;
    },
    clear(key) { entries.delete(key); },
  };
}
