// Item 02 and R15: encrypted backup, isolated restore with replay of later opt-outs
// and deletions, rankings closed until verification, and a working restored service.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config.mjs';
import { token, digest } from '../server/secrets.mjs';
import { createBackup, restoreBackup, verifyRestore, readBackup } from '../tools/backup.mjs';

const origin = 'https://backup.test';
const password = 'a long and memorable passphrase';

test('backup, restore into an isolated directory, replay later privacy requests and verify before reopening rankings', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ql-backup-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const live = join(root, 'live'), store = join(root, 'backups'), restored = join(root, 'restored');
  const env = {DATA_KEY: token(), BACKUP_KEY: token()};
  const config = {...readConfig({DATA_KEY: env.DATA_KEY, APP_ORIGIN: origin, OWNER_SETUP_HASH: digest(token())}), privacyJournal: join(live, 'privacy.jsonl')};
  const {mkdirSync} = await import('node:fs');
  mkdirSync(live);
  const app = createApp(join(live, 'ledger.sqlite'), config);
  async function api(path, cookie = '', data) {
    const res = await app.fetch(new Request(origin + '/api/' + path, {method: data === undefined ? 'GET' : 'POST',
      headers: {origin, cookie, 'Content-Type': 'application/json'}, body: data === undefined ? undefined : JSON.stringify(data)}));
    return {value: await res.json(), status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] || cookie};
  }
  const users = {};
  for (const name of ['留下者', '退出者', '注销者']) {
    users[name] = (await api('register', '', {username: name, password})).cookie;
    await api('rankings/settings', users[name], {ack: true});
    const q = JSON.parse(readFileSync('banks/sizheng/mao.json')).questions.find(x => x.type === 'single_choice');
    const round = (await api('rankings/rounds', users[name], {nonce: 'b' + token().slice(0, 12), items: ['mao:' + q.id]})).value;
    await api('rankings/answers', users[name], {round: round.round, key: 'mao:' + q.id, response: q.answer});
  }
  const result = await createBackup({data: live, out: store, env, now: Date.now()});
  assert.equal(readdirSync(store).filter(f => f.endsWith('.qlbak')).length, 1);
  assert.ok(!readFileSync(result.file).includes(Buffer.from('SQLite format 3')), 'the backup file is encrypted');
  assert.ok(result.ms >= 0 && result.counts.users >= 4);
  // After the backup point: one user leaves the rankings, another deletes the account.
  await new Promise(r => setTimeout(r, 5));
  const s = (await api('rankings/settings', users.退出者)).value;
  await api('rankings/settings', users.退出者, {enabled: false, version: s.version});
  await api('account/delete', users.注销者, {confirm: 'DELETE', password});
  assert.match((await api('owner/metrics', users.留下者)).status.toString(), /403/);
  app.close();

  // Wrong key or a tampered file never restores.
  assert.throws(() => readBackup(result.file, {...env, BACKUP_KEY: token()}));
  const tampered = join(root, 'tampered.qlbak');
  const bytes = readFileSync(result.file); bytes[bytes.length - 5] ^= 1; writeFileSync(tampered, bytes);
  assert.throws(() => readBackup(tampered, env));
  await assert.rejects(createBackup({data: live, out: store, env: {...env, BACKUP_KEY: env.DATA_KEY}}), /differ|must/);

  const report = restoreBackup({input: result.file, to: restored, journal: config.privacyJournal, env});
  assert.equal(report.integrity, 'ok');
  assert.equal(report.foreignKeyViolations, 0);
  assert.deepEqual(report.replayed, {off: 1, on: 0, deleted: 1});
  assert.equal(report.counts.sessions, 0, 'every session is signed out');
  assert.equal(report.counts.challenges, 0);
  assert.throws(() => restoreBackup({input: result.file, to: restored, env}), /empty directory/);

  // The restored service keeps the rankings closed until verification.
  const copy = createApp(join(restored, 'ledger.sqlite'), config);
  const login = async name => (await (async () => {
    const res = await copy.fetch(new Request(origin + '/api/login', {method: 'POST', headers: {origin, 'Content-Type': 'application/json'}, body: JSON.stringify({username: name, password})}));
    return {status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0]};
  })());
  const stayer = await login('留下者');
  assert.equal(stayer.status, 200);
  assert.equal((await login('注销者')).status, 401, 'a deletion after the backup is replayed');
  const read = async path => { const r = await copy.fetch(new Request(origin + '/api/' + path, {headers: {origin, cookie: stayer.cookie}})); return {status: r.status, value: await r.json()}; };
  assert.equal((await read('rankings/volume')).status, 503);
  copy.close();
  const verified = verifyRestore({data: restored, env});
  assert.equal(verified.ok, true, JSON.stringify(verified));
  const reopened = createApp(join(restored, 'ledger.sqlite'), config);
  const res = await reopened.fetch(new Request(origin + '/api/rankings/volume', {headers: {origin, cookie: (await (async () => {
    const r = await reopened.fetch(new Request(origin + '/api/login', {method: 'POST', headers: {origin, 'Content-Type': 'application/json'}, body: JSON.stringify({username: '留下者', password})}));
    return r.headers.get('set-cookie').split(';')[0];
  })())}}));
  const board = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(board.rows.map(r => r.username), ['留下者'], 'the replayed opt-out stays hidden');
  reopened.close();
  assert.equal(verifyRestore({data: restored, env: {DATA_KEY: token()}, open: false}).ok, false);
});
