// Item 03: liveness vs readiness, storage states, alert delivery with a 15-minute
// dedupe, 5xx bursts, backup age, and logs that never carry private values.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { observer } from '../server/observe.mjs';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config.mjs';
import { token } from '../server/secrets.mjs';

test('5xx bursts alert once per 15 minutes; low disk and stale backups alert; readiness separates database and storage', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ql-observe-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  let now = 1_000_000;
  const alerts = [];
  const file = join(dir, 'x.sqlite');
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE metadata(key TEXT PRIMARY KEY, value TEXT)");
  const watch = observer({file, now: () => now, alert: a => alerts.push(a), thresholds: {errorsPerMinute: 3, freeBytes: 1e18, criticalBytes: 1}});
  for (let i = 0; i < 3; i++) watch.record({id: 'r' + i, method: 'GET', route: 'public.list', status: 500, ms: 5, bytes: 10});
  assert.deepEqual(alerts.map(a => a.kind), ['errors']);
  for (let i = 0; i < 5; i++) watch.record({id: 'x' + i, method: 'GET', route: 'public.list', status: 503, ms: 5, bytes: 10});
  assert.equal(alerts.length, 1, 'deduplicated within 15 minutes');
  now += 15 * 60000 + 1;
  for (let i = 0; i < 3; i++) watch.record({id: 'y' + i, method: 'GET', route: 'public.list', status: 500, ms: 5, bytes: 10});
  assert.equal(alerts.length, 2);
  // Every volume reports less than 10^18 bytes free, so this threshold means "low".
  const ready = watch.readiness(db);
  assert.equal(ready.ready, true);
  assert.equal(ready.checks.storage, 'low');
  assert.ok(alerts.some(a => a.kind === 'storage'));
  const snap = watch.snapshot(db);
  assert.equal(snap.backupAgeHours, null);
  assert.ok(alerts.some(a => a.kind === 'backup' && /no backup/.test(a.detail)));
  assert.equal(snap.groups.public.status['5xx'], 11);
  db.close();
  assert.equal(watch.readiness(db).checks.database, 'fail', 'a closed database is not ready');
  watch.close();
});

test('the access log has route templates and status only: no cookies, codes, emails, queries or bodies', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ql-log-'));
  const lines = [];
  const origin = 'https://log.test';
  const app = createApp(join(dir, 'ledger.sqlite'), {...readConfig({DATA_KEY: token(), APP_ORIGIN: origin}), accessLog: l => lines.push(l)});
  t.after(() => { app.close(); rmSync(dir, {recursive: true, force: true}); });
  const secret = 'Secret passphrase 12345 xyz', email = 'private@example.test';
  const res = await app.fetch(new Request(origin + '/api/register', {method: 'POST', headers: {origin, 'Content-Type': 'application/json'},
    body: JSON.stringify({username: '日志用户', password: secret, email})}));
  const cookie = res.headers.get('set-cookie').split(';')[0];
  await app.fetch(new Request(origin + '/api/rankings/accuracy?bankId=mao&page=0', {headers: {origin, cookie}}));
  await app.fetch(new Request(origin + '/api/ready'));
  const text = lines.join('\n');
  for (const value of [secret, email, cookie.split('=')[1], 'bankId', '日志用户']) assert.ok(!text.includes(value), value);
  const entry = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(entry).sort(), ['bytes', 'id', 'method', 'ms', 'route', 'status', 't']);
  assert.ok(lines.some(l => JSON.parse(l).route === 'health.ready'));
});
