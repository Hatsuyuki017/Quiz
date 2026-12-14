// Fixed-window request budgets with Retry-After, an injectable clock and per-budget overrides.
//
// Keys look like "<budget>:<subject>", e.g. "login:<digest>" or "practice:42".
// Defaults are the values passed at each call site; QL_LIMITS (JSON) can raise
// or lower any budget by name without a code change, e.g. {"address":900}.
// Counters live in memory: a restart forgets them. That is acceptable for a
// single instance because each budget is small relative to the scrypt and
// mail costs it protects; multi-instance deployments need a shared store
// (see docs/OPERATIONS.md, "Rate limits").
export const WINDOW = 600000;

export function parseOverrides(text) {
  if (!text) return {};
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !Object.entries(value).every(([k, v]) => /^[a-z-]+$/.test(k) && Number.isSafeInteger(v) && v > 0)) {
    throw Error('QL_LIMITS must map budget names to positive integers');
  }
  return value;
}

export function limiter({now = Date.now, overrides = {}, capacity = 20000} = {}) {
  const windows = new Map();
  const stats = new Map();
  function sweep(at) {
    for (const [k, v] of windows) if (v.until <= at) windows.delete(k);
  }
  /** Count one call. Returns 0 when allowed, otherwise the seconds until the window resets. */
  function hit(key, max, window = WINDOW) {
    const at = now(), budget = key.slice(0, key.indexOf(':')) || key;
    const limit = overrides[budget] ?? max;
    if (windows.size > capacity) {
      sweep(at);
      // Never let the table itself grow without bound; refuse new subjects until space frees up.
      if (windows.size > capacity && !windows.has(key)) return Math.ceil(window / 1000);
    }
    let entry = windows.get(key);
    if (!entry || entry.until <= at) windows.set(key, entry = {until: at + window, count: 0});
    entry.count++;
    const record = stats.get(budget) || {allowed: 0, limited: 0};
    stats.set(budget, record);
    if (entry.count > limit) { record.limited++; return Math.max(1, Math.ceil((entry.until - at) / 1000)); }
    record.allowed++;
    return 0;
  }
  // Concurrent large bodies share one budget so uploads cannot starve progress saves.
  let inflight = 0;
  function enter(max) {
    if (inflight >= max) return null;
    inflight++;
    let done = false;
    return () => { if (!done) { done = true; inflight--; } };
  }
  return {hit, enter, stats: () => Object.fromEntries(stats), inflight: () => inflight, size: () => windows.size};
}
