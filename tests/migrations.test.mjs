// Item 22: empty, old, migrated, interrupted and restarted databases, plus a
// code rollback onto an upgraded database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { migrate, migrations, inspect } from '../server/migrations.mjs';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config.mjs';
import { token } from '../server/secrets.mjs';

const BASELINE = 'bbb3e2f';
const latest = Math.max(...migrations.map(m => m.version));
const temp = t => { const d = mkdtempSync(join(tmpdir(), 'ql-migrate-')); t.after(() => rmSync(d, {recursive: true, force: true})); return d; };

test('an empty database reaches the latest version, and a restart applies nothing', t => {
  const db = new DatabaseSync(join(temp(t), 'a.sqlite'));
  const first = migrate(db);
  assert.equal(first.version, latest);
  assert.deepEqual(first.applied, migrations.map(m => m.version));
  const again = migrate(db);
  assert.deepEqual(again.applied, []);
  assert.equal(again.version, latest);
  const facts = inspect(db);
  assert.equal(facts.integrity, 'ok');
  assert.equal(facts.foreignKeyViolations, 0);
  for (const table of ['ranking_facts', 'ranking_totals', 'session_meta', 'audit_log', 'access_grants', 'practice_ops']) assert.ok(table in facts.counts, table);
  db.close();
});

test('an interrupted step rolls back completely and the next start finishes it; edited steps are refused', t => {
  const db = new DatabaseSync(join(temp(t), 'b.sqlite'));
  migrate(db);
  const broken = [...migrations, {version: latest + 1, name: 'test step', sql: 'CREATE TABLE half_done(a INTEGER); INSERT INTO missing_table VALUES(1);'}];
  assert.throws(() => migrate(db, broken), /Migration \d+ failed/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='half_done'").get().n, 0, 'no half-applied table');
  assert.equal(db.prepare('SELECT max(version) AS v FROM schema_migrations').get().v, latest);
  const fixed = [...migrations, {version: latest + 1, name: 'test step', sql: 'CREATE TABLE half_done(a INTEGER);'}];
  assert.deepEqual(migrate(db, fixed).applied, [latest + 1]);
  const edited = [...migrations, {version: latest + 1, name: 'test step', sql: 'CREATE TABLE half_done(a INTEGER, b INTEGER);'}];
  assert.throws(() => migrate(db, edited), /changed after it ran/);
  db.close();
});

function baselineCheckout(t) {
  try { execFileSync('git', ['cat-file', '-e', BASELINE + '^{commit}'], {stdio: 'ignore'}); } catch { return null; }
  const dir = temp(t);
  const tar = join(dir, 'old.tar');
  execFileSync('git', ['archive', '-o', tar, BASELINE, 'server', 'js', 'banks', 'schema']);
  mkdirSync(join(dir, 'old'));
  execFileSync('tar', ['-xf', tar, '-C', join(dir, 'old')]);
  return join(dir, 'old');
}

test('a database written by the baseline code upgrades in place, and the baseline code still runs on it (rollback)', async t => {
  const old = baselineCheckout(t);
  if (!old) {
    // tools/ci.py requires the rollback check; only a local quick run may skip it.
    assert.notEqual(process.env.QL_REQUIRE_BASELINE, '1', 'baseline commit ' + BASELINE + ' is missing: CI needs the full history (fetch-depth: 0)');
    t.skip('baseline commit ' + BASELINE + ' is not in this clone (shallow checkout)'); return;
  }
  const {createApp: oldApp} = await import(pathToFileURL(join(old, 'server/app.mjs')).href);
  const dir = temp(t), file = join(dir, 'ledger.sqlite');
  const origin = 'https://account.test';
  const config = readConfig({DATA_KEY: token(), APP_ORIGIN: origin});
  const password = 'Abcdef12';
  const session = app => {
    let cookie = '';
    return async (path, data, status = 200) => {
      const res = await app.fetch(new Request(origin + '/api/' + path, {method: data === undefined ? 'GET' : 'POST',
        headers: {origin, cookie, 'Content-Type': 'application/json'}, body: data === undefined ? undefined : JSON.stringify(data)}));
      const value = await res.json();
      assert.equal(res.status, status, path + ' ' + JSON.stringify(value).slice(0, 160));
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
      return value;
    };
  };
  // 1. Baseline code creates an account with practice data.
  let app = oldApp(file, config);
  let api = session(app);
  const study = {school: '北京大学', department: '数学科学学院', major: '统计学', grade: '2024级'};
  const {user} = await api('register', {username: '老用户', password, ...study});
  const data = {stats: {'mao:q1': {a: 1, c: 1, oc: {}}}, history: [{t: 1, k: 'mao:q1', c: 'mao', id: 'q1', ty: 'single_choice', ua: 'A', ca: 'A', ok: true}], notes: {'mao:q1': '旧笔记'}, daily: {}, round: null};
  await api('practice', {uid: user.uid, revision: 0, data});
  app.close();
  let db = new DatabaseSync(file);
  const before = inspect(db);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='schema_migrations'").get().n, 0, 'baseline has no ledger');
  db.close();

  // 2. New code upgrades it; nothing is lost and the old password still works.
  app = createApp(file, config);
  api = session(app);
  await api('login', {username: '老用户', password});
  assert.equal((await api('practice')).data.notes['mao:q1'], '旧笔记');
  const settings = await api('rankings/settings');
  assert.equal(settings.enabled, true, 'old accounts default to taking part');
  await api('practice/ops', {uid: user.uid, revision: 1, ops: [{id: 'after-upgrade', t: Date.now(), type: 'note', k: 'mao:q2', text: '升级后的笔记', prev: ''}]});
  app.close();
  db = new DatabaseSync(file);
  const after = inspect(db);
  assert.equal(after.integrity, 'ok');
  assert.equal(after.foreignKeyViolations, 0);
  for (const [table, n] of Object.entries(before.counts)) if (table !== 'sessions') assert.ok(after.counts[table] >= n, table);
  assert.equal(db.prepare('SELECT max(version) AS v FROM schema_migrations').get().v, latest);
  db.close();

  // 3. Rolling the code back keeps working and does not erase newer progress it reads.
  app = oldApp(file, config);
  api = session(app);
  await api('login', {username: '老用户', password});
  const seen = await api('practice');
  assert.equal(seen.data.notes['mao:q2'], '升级后的笔记');
  app.close();
  // 4. Upgrading again after the rollback is a no-op that keeps every row.
  db = new DatabaseSync(file);
  assert.deepEqual(migrate(db).applied, []);
  db.close();
});
