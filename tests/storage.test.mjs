// Item 06: byte quotas measured from stored ciphertext, a reserve for progress,
// disk-pressure modes, no partial writes, and recounts that always agree.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config.mjs';
import { token } from '../server/secrets.mjs';
import { PRACTICE_RESERVE } from '../server/storage.mjs';

const origin = 'https://storage.test';
const password = 'storage quota passphrase';
function setup(t, extra) {
  const dir = mkdtempSync(join(tmpdir(), 'ql-storage-'));
  const file = join(dir, 'ledger.sqlite');
  const disk = {state: 'ok', free: null};
  const app = createApp(file, {...readConfig({DATA_KEY: token(), APP_ORIGIN: origin}), space: () => disk, ...extra});
  t.after(() => { app.close(); rmSync(dir, {recursive: true, force: true}); });
  const client = () => {
    let cookie = '';
    return async (path, data, status = 200) => {
      const res = await app.fetch(new Request(origin + '/api/' + path, {method: data === undefined ? 'GET' : 'POST',
        headers: {origin, cookie, 'Content-Type': 'application/json'}, body: data === undefined ? undefined : JSON.stringify(data)}));
      const value = await res.json();
      assert.equal(res.status, status, path + ' ' + JSON.stringify(value).slice(0, 200));
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
      return value;
    };
  };
  return {client, disk, file};
}
// k questions of about 1 KB each.
const bank = (n, k = 1) => ({schema: 'quiz-ledger/bank@1', id: 'quota-' + n, course: {code: 'QT' + n, title: '配额课' + n, institution: '北京大学', term: '2026-spring'},
  units: [{id: 'u1', title: '一'}], questions: Array.from({length: k}, (_, i) => ({id: 'q' + (i + 1), type: 'true_false', unit: 'u1', question: '判断' + i + 'x'.repeat(1000), answer: true}))});

test('a small quota refuses the upload that would exceed it, leaves nothing half-written, and recounts match', async t => {
  const s = setup(t, {userQuotaBytes: 40000});
  const me = s.client();
  const {user} = await me('register', {username: '配额者', password});
  await me('banks', bank(1, 8), 201);
  const before = await me('account/storage');
  assert.ok(before.banks > 8000 && before.total === before.banks + before.versions + before.practice + before.tickets + before.omni);
  const refused = await me('banks', bank(2, 30), 507);
  assert.match(refused.error, /导出/);
  assert.equal((await me('banks')).length, 1, 'no partial bank row');
  assert.deepEqual(await me('account/storage'), before);
  // A new version counts the new copy and the archived first version.
  const [b] = await me('banks');
  await me('banks/' + b.id + '/versions', {bank: bank(1, 14), note: '扩充', base: b.version}, 507);
  await me('banks/' + b.id + '/versions', {bank: bank(1, 2), note: '精简', base: b.version}, 201);
  const after = await me('account/storage');
  assert.ok(after.versions > 0);
  // Recount straight from the database: the same numbers, so nothing can drift.
  const db = new DatabaseSync(s.file);
  const recount = db.prepare('SELECT coalesce(sum(length(CAST(payload AS BLOB))+length(CAST(summary AS BLOB))),0) AS n FROM banks WHERE uid=?').get(Number(user.uid)).n;
  db.close();
  assert.equal(after.banks, recount);
  // Deleting frees space and is always allowed, even over quota.
  await me('banks/' + b.id + '/remove', {});
  assert.equal((await me('account/storage')).banks, 0);
});

test('progress keeps saving in its reserve when banks fill the quota; disk pressure pauses uploads first', async t => {
  const s = setup(t, {userQuotaBytes: 30000});
  const me = s.client();
  const {user} = await me('register', {username: '练习者', password});
  await me('banks', bank(1, 9), 201);
  await me('banks', bank(2, 14), 507);
  // Account full of banks, yet practice still saves.
  await me('practice/ops', {uid: user.uid, revision: 0, ops: [{id: 'reserve-op1', t: Date.now(), type: 'note', k: 'mao:q1', text: '仍可保存', prev: ''}]});
  assert.ok(PRACTICE_RESERVE >= 1024 * 1024);
  // Low disk: uploads pause with a retry hint, progress continues.
  s.disk.state = 'low';
  const paused = await me('banks', bank(3, 1), 507);
  assert.ok(paused.retryAfter > 0);
  await me('practice/ops', {uid: user.uid, revision: 1, ops: [{id: 'reserve-op2', t: Date.now(), type: 'note', k: 'mao:q1', text: '磁盘紧张也能保存', prev: '仍可保存'}]});
  // Critical: only small progress writes. Reading and exporting still work.
  s.disk.state = 'critical';
  await me('tickets', {category: 'correction', bank: 'mao', question: 'single-mao-15', message: '请核对'}, 507);
  await me('practice/ops', {uid: user.uid, revision: 2, ops: [{id: 'reserve-op3', t: Date.now(), type: 'note', k: 'mao:q1', text: '告急时的小写入', prev: '磁盘紧张也能保存'}]});
  assert.equal((await me('practice')).data.notes['mao:q1'], '告急时的小写入');
  assert.ok((await me('account/export')).data);
});
