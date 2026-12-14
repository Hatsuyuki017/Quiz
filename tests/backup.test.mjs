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
import { createBackup, restoreBackup, verifyRestore, readBackup, readJournal } from '../tools/backup.mjs';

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

  // The latest journal number comes from the original database, not from the journal copy.
  const report = restoreBackup({input: result.file, to: restored, journal: config.privacyJournal, liveDb: join(live, 'ledger.sqlite'), env});
  assert.equal(report.integrity, 'ok');
  assert.equal(report.foreignKeyViolations, 0);
  assert.deepEqual(report.replayed, {off: 1, on: 0, deleted: 1, absent: 0});
  assert.equal(report.replay.status, 'complete');
  assert.equal(report.alert, null);
  assert.equal(report.counts.sessions, 0, 'every session is signed out');
  assert.equal(report.counts.challenges, 0);
  assert.throws(() => restoreBackup({input: result.file, to: restored, env}), /empty directory/);

  // The restored service keeps the rankings closed until verification.
  const copy = createApp(join(restored, 'ledger.sqlite'), config);
  const login = async name => (await (async () => {
    const res = await copy.fetch(new Request(origin + '/api/login', {method: 'POST', headers: {origin, 'Content-Type': 'application/json'}, body: JSON.stringify({username: name, password})}));
    return {status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0]};
  })());
  // Second acceptance round: even a complete replay holds ordinary logins until verify.
  assert.equal((await login('留下者')).status, 503, 'no ordinary login before verification');
  assert.equal((await login('注销者')).status, 401, 'a deletion after the backup is replayed');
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

// Acceptance blocker 02/29: a missing, gapped, truncated or lagging journal used to replay
// nothing while verify reopened the rankings and deleted accounts could sign in again.
test('a restore without a provably complete privacy journal alerts, keeps rankings closed and holds logins', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ql-backup-journal-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const {mkdirSync} = await import('node:fs');
  const live = join(root, 'live'), store = join(root, 'backups');
  mkdirSync(live);
  const env = {DATA_KEY: token(), BACKUP_KEY: token()};
  const journal = join(live, 'privacy.jsonl');
  const config = {...readConfig({DATA_KEY: env.DATA_KEY, APP_ORIGIN: origin}), privacyJournal: journal};
  const app = createApp(join(live, 'ledger.sqlite'), config);
  const call = async (target, path, cookie = '', data) => {
    const res = await target.fetch(new Request(origin + '/api/' + path, {method: data === undefined ? 'GET' : 'POST',
      headers: {origin, cookie, 'Content-Type': 'application/json'}, body: data === undefined ? undefined : JSON.stringify(data)}));
    return {status: res.status, value: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] || cookie};
  };
  const q = JSON.parse(readFileSync('banks/sizheng/mao.json')).questions.find(x => x.type === 'single_choice');
  const users = {};
  for (const name of ['早退出者', '正常者', '后退出者', '注销者']) {
    users[name] = (await call(app, 'register', '', {username: name, password})).cookie;
    const round = (await call(app, 'rankings/rounds', users[name], {nonce: 'j' + token().slice(0, 12), items: ['mao:' + q.id]})).value;
    assert.equal((await call(app, 'rankings/answers', users[name], {round: round.round, key: 'mao:' + q.id, response: q.answer})).value.correct, true);
  }
  const optOut = async name => {
    const s = (await call(app, 'rankings/settings', users[name])).value;
    assert.equal((await call(app, 'rankings/settings', users[name], {enabled: false, version: s.version})).status, 200);
  };
  await optOut('早退出者');                                   // seq 1, inside the backup
  const backup = await createBackup({data: live, out: store, env});
  assert.equal(backup.privacySeq, 1, 'the backup records the last journal number it contains');
  await new Promise(r => setTimeout(r, 5));
  await optOut('后退出者');                                   // seq 2
  assert.equal((await call(app, 'account/delete', users.注销者, {confirm: 'DELETE', password})).status, 200); // seq 3
  app.close();
  const lines = readFileSync(journal, 'utf8').trim().split('\n');
  assert.deepEqual(lines.map(l => JSON.parse(l).seq), [1, 2, 3]);
  assert.deepEqual(lines.map(l => JSON.parse(l).action), ['rankings-off', 'rankings-off', 'account-deleted']);

  const variant = (name, text) => { const f = join(root, name + '.jsonl'); writeFileSync(f, text); return f; };
  const cases = [
    ['missing', join(root, 'absent.jsonl'), 0, 'missing'],
    ['gap', variant('gap', lines[0] + '\n' + lines[2] + '\n'), 0, 'truncated'],
    ['cut-line', variant('cut', lines[0] + '\n' + lines[1] + '\n' + lines[2].slice(0, 12)), 0, 'truncated'],
    ['behind-backup', variant('empty', ''), 0, 'behind'],
    ['behind-expected', variant('short', lines[0] + '\n' + lines[1] + '\n'), 3, 'behind'],
    // Second acceptance round: a stale copy that ends cleanly looks complete on its own.
    ['unanchored', variant('stale', lines[0] + '\n' + lines[1] + '\n'), 0, 'unanchored']
  ];
  for (const [label, path, expectSeq, status] of cases) {
    const to = join(root, 'restore-' + label);
    const report = restoreBackup({input: backup.file, to, journal: path, expectSeq, env});
    assert.equal(report.replay.status, status, label);
    assert.match(report.alert || '', /ALERT/, label + ' raises an alert');
    assert.deepEqual(report.replayed, {off: 0, on: 0, deleted: 0, absent: 0}, label + ' replays nothing from an unproven journal');
    const verified = verifyRestore({data: to, env});
    assert.equal(verified.ok, false, label + ' never passes verification');
    assert.equal(verified.privacyReplay, status);
    const copy = createApp(join(to, 'ledger.sqlite'), config);
    try {
      const deleted = await call(copy, 'login', '', {username: '注销者', password});
      assert.equal(deleted.status, 503, label + ': an account deleted after the backup cannot sign in');
      assert.equal((await call(copy, 'login', '', {username: '正常者', password})).status, 503, label + ': logins wait for verification');
      assert.equal((await call(copy, 'register', '', {username: '新来者', password})).status, 503, label + ': no sign-ups either');
    } finally { copy.close(); }
  }

  // The complete journal (and a matching --expect-seq) replays only what came after the backup.
  const to = join(root, 'restore-full');
  const report = restoreBackup({input: backup.file, to, journal, expectSeq: 3, env});
  assert.equal(report.replay.status, 'complete');
  assert.deepEqual(report.replay, {status: 'complete', from: 1, to: 3, expected: 3, problem: null});
  assert.deepEqual(report.replayed, {off: 1, on: 0, deleted: 1, absent: 0});
  const held = createApp(join(to, 'ledger.sqlite'), config);
  try { assert.equal((await call(held, 'login', '', {username: '正常者', password})).status, 503, 'held until verify'); }
  finally { held.close(); }
  assert.equal(verifyRestore({data: to, env}).ok, true);
  const copy = createApp(join(to, 'ledger.sqlite'), config);
  try {
    assert.equal((await call(copy, 'login', '', {username: '注销者', password})).status, 401);
    const normal = await call(copy, 'login', '', {username: '正常者', password});
    assert.equal(normal.status, 200);
    const board = await call(copy, 'rankings/volume', normal.cookie);
    assert.deepEqual(board.value.rows.map(r => r.username), ['正常者']);
  } finally { copy.close(); }

  // Events of an account created after the backup are skipped, not a foreign-key failure.
  const later = variant('later', lines.join('\n') + '\n' +
    JSON.stringify({seq: 4, uid: 99, action: 'rankings-off', version: 1, at: Date.now()}) + '\n' +
    JSON.stringify({seq: 5, uid: 99, action: 'account-deleted', at: Date.now()}) + '\n');
  const after = restoreBackup({input: backup.file, to: join(root, 'restore-later'), journal: later, expectSeq: 5, env});
  assert.equal(after.replay.status, 'complete');
  assert.deepEqual(after.replayed, {off: 1, on: 0, deleted: 1, absent: 2});
  assert.equal(verifyRestore({data: join(root, 'restore-later'), env}).ok, true);
  // A restore that fails half-way leaves no database behind, so nothing can be verified as ready.
  const broken = variant('broken', lines.join('\n') + '\n' +
    JSON.stringify({seq: 4, uid: JSON.parse(lines[1]).uid, action: 'rankings-on', version: 'not a number', at: Date.now()}) + '\n');
  const failed = join(root, 'restore-failed');
  assert.throws(() => restoreBackup({input: backup.file, to: failed, journal: broken, expectSeq: 4, env}));
  assert.deepEqual(readdirSync(failed), [], 'the failed copy is removed');
  assert.throws(() => verifyRestore({data: failed, env}));

  // Backups taken before numbering cannot prove their replay position.
  assert.equal(readJournal(journal, undefined).status, 'unverifiable');
  // Unnumbered lines from before the upgrade may precede numbered ones, never follow them.
  const legacy = JSON.stringify({uid: 9, action: 'rankings-off', version: 2, at: 1});
  assert.equal(readJournal(variant('legacy-first', legacy + '\n' + lines.join('\n') + '\n'), 1).status, 'complete');
  assert.equal(readJournal(variant('legacy-after', lines.join('\n') + '\n' + legacy + '\n'), 1).status, 'corrupt');
});
