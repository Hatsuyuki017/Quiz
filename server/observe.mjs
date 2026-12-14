// Request logging, metrics, readiness and alerts.
//
// Only operational facts are recorded: request ID, method, route template,
// status, duration and response size. Never cookies, passwords, codes,
// OAuth parameters, email addresses, notes, query strings or bodies.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { statSync, statfsSync } from 'node:fs';
import { dirname } from 'node:path';

const GROUPS = {asset: 'public', public: 'public', directory: 'public', health: 'health', auth: 'auth', reset: 'auth',
  practice: 'practice', rankings: 'rankings', banks: 'submissions', owner: 'owner', omni: 'omni', tickets: 'tickets', account: 'account'};
const WATCHED = [401, 403, 409, 413, 429];

function quantile(values, q) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
}

export function observer({file, log = null, alert = null, now = Date.now, thresholds = {}} = {}) {
  const limits = {freeBytes: 512 * 1024 * 1024, criticalBytes: 64 * 1024 * 1024, backupHours: 26, errorsPerMinute: 20, ...thresholds};
  const groups = new Map();
  const minute = [];
  let loop = null;
  try { loop = monitorEventLoopDelay({resolution: 20}); loop.enable(); loop.unref?.(); } catch { loop = null; }
  const lastAlert = new Map();
  function notify(kind, detail) {
    const at = now();
    if (!alert || (lastAlert.get(kind) || 0) > at - 15 * 60000) return false;
    lastAlert.set(kind, at);
    try { alert({kind, detail, at}); } catch {}
    return true;
  }
  function group(name) {
    if (!groups.has(name)) groups.set(name, {count: 0, durations: [], status: {}, bytes: 0});
    return groups.get(name);
  }
  function record({id, method, route, status, ms, bytes}) {
    const g = group(GROUPS[route.split('.')[0]] || 'other');
    g.count++;
    g.bytes += bytes;
    g.durations.push(ms);
    if (g.durations.length > 2000) g.durations.splice(0, 1000);
    const cls = WATCHED.includes(status) ? String(status) : status >= 500 ? '5xx' : String(status)[0] + 'xx';
    g.status[cls] = (g.status[cls] || 0) + 1;
    if (status >= 500) {
      const at = now();
      minute.push(at);
      while (minute.length && minute[0] < at - 60000) minute.shift();
      if (minute.length >= limits.errorsPerMinute) notify('errors', minute.length + ' server errors in one minute');
    }
    if (log) log(JSON.stringify({t: new Date(now()).toISOString(), id, method, route, status, ms: Math.round(ms * 10) / 10, bytes}));
  }
  function storage() {
    if (!file || file === ':memory:') return {database: 0, wal: 0, free: null};
    const size = path => { try { return statSync(path).size; } catch { return 0; } };
    let free = null;
    try { const s = statfsSync(dirname(file)); free = s.bavail * s.bsize; } catch {}
    return {database: size(file), wal: size(file + '-wal'), free};
  }
  function space() {
    const {free} = storage();
    return {free, state: free === null ? 'ok' : free < limits.criticalBytes ? 'critical' : free < limits.freeBytes ? 'low' : 'ok'};
  }
  function readiness(db) {
    let database = 'ok';
    try { db.prepare('SELECT 1').get(); } catch { database = 'fail'; }
    const {free} = storage();
    const space = free === null ? 'ok' : free < limits.criticalBytes ? 'critical' : free < limits.freeBytes ? 'low' : 'ok';
    const ready = database === 'ok' && space !== 'critical';
    if (!ready) notify('readiness', database !== 'ok' ? 'database unavailable' : 'disk space critical');
    else if (space === 'low') notify('storage', 'disk space low');
    return {ready, checks: {database, storage: space}};
  }
  function backupAge(db) {
    const row = db.prepare("SELECT value FROM metadata WHERE key='last_backup'").get();
    const hours = row ? (now() - Number(row.value)) / 3600000 : null;
    if (hours === null || hours > limits.backupHours) notify('backup', hours === null ? 'no backup recorded' : 'backup is ' + Math.round(hours) + ' h old');
    return hours;
  }
  function snapshot(db, extra = {}) {
    const memory = process.memoryUsage();
    return {
      at: new Date(now()).toISOString(),
      groups: Object.fromEntries([...groups].map(([name, g]) => [name, {count: g.count, bytes: g.bytes, status: g.status,
        p50: Math.round(quantile(g.durations, 0.5) * 10) / 10, p95: Math.round(quantile(g.durations, 0.95) * 10) / 10}])),
      eventLoopDelayMs: loop ? {p50: Math.round(loop.percentile(50) / 1e4) / 100, p99: Math.round(loop.percentile(99) / 1e4) / 100, max: Math.round(loop.max / 1e4) / 100} : null,
      memory: {rss: memory.rss, heapUsed: memory.heapUsed},
      storage: storage(),
      backupAgeHours: backupAge(db),
      readiness: readiness(db),
      ...extra
    };
  }
  return {record, readiness, snapshot, notify, space, close() { loop?.disable(); }};
}
