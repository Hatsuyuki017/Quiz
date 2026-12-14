// Items 08–10: device sessions, password change, idle timeout, minimal registration and data export.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config.mjs';
import { token, digest } from '../server/secrets.mjs';

const origin = 'https://account.test';
const activation = token();
const strong = 'a long and memorable passphrase';
function setup(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ql-account-'));
  const file = join(dir, 'ledger.sqlite');
  const app = createApp(file, {...readConfig({DATA_KEY: token(), APP_ORIGIN: origin, OWNER_SETUP_HASH: digest(activation)}), ...extra});
  t.after(() => { app.close(); rmSync(dir, {recursive: true, force: true}); });
  function client(agent = '') {
    let cookie = '';
    return async (path, data, status = 200) => {
      const res = await app.fetch(new Request(origin + '/api/' + path, {method: data === undefined ? 'GET' : 'POST',
        headers: {origin, cookie, 'Content-Type': 'application/json', 'User-Agent': agent}, body: data === undefined ? undefined : JSON.stringify(data)}));
      const value = await res.json();
      assert.equal(res.status, status, path + ' ' + JSON.stringify(value).slice(0, 160));
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
      return value;
    };
  }
  return {client, file};
}

test('minimal registration needs only a username and a password; partial study details are refused', async t => {
  const s = setup(t);
  const user = s.client();
  const {user: me} = await user('register', {username: '自习者', password: strong});
  assert.deepEqual([me.school, me.department, me.major, me.grade], ['', '', '', '']);
  await s.client()('register', {username: '半填者', password: strong, school: '北京大学'}, 400);
  // Practice and rankings work without study details.
  await user('practice');
  assert.equal((await user('rankings/settings')).enabled, true);
});

test('sessions are listed per device, revoked individually or all at once, and expire when idle', async t => {
  const s = setup(t, {idleMs: 60 * 60 * 1000});
  const phone = s.client('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1');
  const laptop = s.client('Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36');
  await phone('register', {username: '多设备', password: strong});
  await laptop('login', {username: '多设备', password: strong});
  const list = await laptop('account/sessions');
  assert.equal(list.length, 2);
  assert.deepEqual(list.map(x => x.label).sort(), ['Chrome · Windows', 'Safari · iOS']);
  assert.equal(list.filter(x => x.current).length, 1);
  assert.doesNotMatch(JSON.stringify(list), /Mozilla|digest/);
  const other = list.find(x => !x.current);
  await laptop('account/sessions/revoke', {handle: other.handle});
  assert.equal((await phone('me')).user, null);
  await phone('login', {username: '多设备', password: strong});
  await laptop('account/sessions/revoke', {scope: 'others'});
  assert.equal((await phone('me')).user, null);
  // Idle timeout on the server, independent of the 12-hour absolute lifetime.
  const db = new DatabaseSync(s.file);
  db.prepare('UPDATE session_meta SET seen=?').run(Date.now() - 2 * 60 * 60 * 1000);
  db.close();
  assert.equal((await laptop('me')).user, null);
  await laptop('practice', undefined, 401);
});

test('changing the password needs the current one, signs out other devices and applies the new rule only to new passwords (old ones: features.test.mjs legacy login)', async t => {
  const s = setup(t);
  const a = s.client(), b = s.client();
  await a('register', {username: '改密者', password: strong});
  await b('login', {username: '改密者', password: strong});
  await a('account/password', {password: 'wrong password here', next: 'another long passphrase here'}, 403);
  await a('account/password', {password: strong, next: 'short'}, 400);
  await a('account/password', {password: strong, next: 'another long passphrase here'});
  assert.equal((await b('me')).user, null, 'other devices are signed out');
  assert.equal((await a('me')).user.username, '改密者', 'the current device stays signed in');
  await s.client()('login', {username: '改密者', password: strong}, 401);
  await s.client()('login', {username: '改密者', password: 'another long passphrase here'});
});

test('account export contains only the user’s own data and a verifiable digest', async t => {
  const s = setup(t);
  const a = s.client(), b = s.client();
  await a('register', {username: '导出者', password: strong, email: ''});
  await b('register', {username: '旁人', password: strong});
  const bank = JSON.parse(readFileSync('templates/quickstart.zh.json'));
  await a('banks', bank, 201);
  const uid = (await a('me')).user.uid;
  await a('practice', {uid, revision: 0, data: {stats: {}, history: [], notes: {'mao:q1': '我的笔记'}, daily: {}, round: null}});
  const out = await a('account/export');
  assert.equal(out.app, 'quiz-ledger-account-export');
  assert.equal(out.data.profile.username, '导出者');
  assert.equal(out.data.banks.length, 1);
  assert.deepEqual(out.data.banks[0].original, bank);
  assert.equal(out.data.practice.data.notes['mao:q1'], '我的笔记');
  assert.equal(out.sha256, digest(JSON.stringify(out.data)));
  assert.doesNotMatch(JSON.stringify(out), /旁人/);
  await s.client()('account/export', undefined, 401);
});
