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
  // Third acceptance round: null means "no independent number given"; 0 is now a real, verified
  // number (a database that never wrote a privacy event), so the cases without one pass null.
  const cases = [
    ['missing', join(root, 'absent.jsonl'), null, 'missing'],
    ['gap', variant('gap', lines[0] + '\n' + lines[2] + '\n'), null, 'truncated'],
    ['cut-line', variant('cut', lines[0] + '\n' + lines[1] + '\n' + lines[2].slice(0, 12)), null, 'truncated'],
    ['behind-backup', variant('empty', ''), null, 'behind'],
    ['behind-expected', variant('short', lines[0] + '\n' + lines[1] + '\n'), 3, 'behind'],
    // Second acceptance round: a stale copy that ends cleanly looks complete on its own.
    ['unanchored', variant('stale', lines[0] + '\n' + lines[1] + '\n'), null, 'unanchored']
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
  // A malformed line after the backup point (here a version that is not a number) used to stop
  // the restore half-way. Since the fourth acceptance round every line is checked before
  // anything is replayed: the copy is kept, reported corrupt, never verified, logins held.
  const broken = variant('broken', lines.join('\n') + '\n' +
    JSON.stringify({seq: 4, uid: JSON.parse(lines[1]).uid, action: 'rankings-on', version: 'not a number', at: Date.now()}) + '\n');
  const flagged = restoreBackup({input: backup.file, to: join(root, 'restore-malformed'), journal: broken, expectSeq: 4, env});
  assert.equal(flagged.replay.status, 'corrupt');
  assert.deepEqual(flagged.replayed, {off: 0, on: 0, deleted: 0, absent: 0}, 'nothing from a damaged journal is applied');
  assert.equal(verifyRestore({data: join(root, 'restore-malformed'), env}).ok, false);
  // A restore that fails half-way leaves no database behind, so nothing can be verified as ready.
  // The failure is now caused by a snapshot that breaks a foreign key (checked after the copy
  // was written to the target directory).
  const {DatabaseSync} = await import('node:sqlite');
  const {cpSync} = await import('node:fs');
  const damagedLive = join(root, 'live-damaged');
  cpSync(live, damagedLive, {recursive: true});
  const raw = new DatabaseSync(join(damagedLive, 'ledger.sqlite'));
  raw.exec('PRAGMA foreign_keys=OFF');
  raw.prepare('INSERT INTO ranking_prefs VALUES(9999,0,1,0,0)').run();
  raw.close();
  const damaged = await createBackup({data: damagedLive, out: join(root, 'backups-damaged'), env});
  const failed = join(root, 'restore-failed');
  assert.throws(() => restoreBackup({input: damaged.file, to: failed, journal, expectSeq: 3, env}), /inconsistent/);
  assert.deepEqual(readdirSync(failed), [], 'the failed copy is removed');
  assert.throws(() => verifyRestore({data: failed, env}));

  // Backups taken before numbering cannot prove their replay position.
  assert.equal(readJournal(journal, undefined).status, 'unverifiable');
  // Unnumbered lines from before the upgrade may precede numbered ones, never follow them.
  const legacy = JSON.stringify({uid: 9, action: 'rankings-off', version: 2, at: 1});
  assert.equal(readJournal(variant('legacy-first', legacy + '\n' + lines.join('\n') + '\n'), 1).status, 'complete');
  assert.equal(readJournal(variant('legacy-after', lines.join('\n') + '\n' + legacy + '\n'), 1).status, 'corrupt');
});

// Third acceptance round (02, 29, R15): a backup of a restore that skipped its replay claimed
// the target number, writes made between restore and verify were missed, and a verified zero
// was treated as "no number given".
test('applied and target sequences are kept apart; verify compares again; a verified zero counts', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ql-backup-cycle-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const {mkdirSync} = await import('node:fs');
  const live = join(root, 'live'), store = join(root, 'backups'), liveDb = join(live, 'ledger.sqlite');
  mkdirSync(live);
  const env = {DATA_KEY: token(), BACKUP_KEY: token()};
  const journal = join(live, 'privacy.jsonl');
  const config = {...readConfig({DATA_KEY: env.DATA_KEY, APP_ORIGIN: origin}), privacyJournal: journal};
  const app = createApp(liveDb, config);
  const call = async (target, path, cookie = '', data) => {
    const res = await target.fetch(new Request(origin + '/api/' + path, {method: data === undefined ? 'GET' : 'POST',
      headers: {origin, cookie, 'Content-Type': 'application/json'}, body: data === undefined ? undefined : JSON.stringify(data)}));
    return {status: res.status, value: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] || cookie};
  };
  const q = JSON.parse(readFileSync('banks/sizheng/mao.json')).questions.find(x => x.type === 'single_choice');
  const users = {};
  for (const name of ['正常者', '已退出者', '已注销者']) {
    users[name] = (await call(app, 'register', '', {username: name, password})).cookie;
    await call(app, 'rankings/settings', users[name], {ack: true});
    const round = (await call(app, 'rankings/rounds', users[name], {nonce: 'c' + token().slice(0, 12), items: ['mao:' + q.id]})).value;
    await call(app, 'rankings/answers', users[name], {round: round.round, key: 'mao:' + q.id, response: q.answer});
  }
  const toggle = async (name, enabled) => {
    const s = (await call(app, 'rankings/settings', users[name])).value;
    assert.equal((await call(app, 'rankings/settings', users[name], {enabled, version: s.version})).status, 200);
  };
  const visible = async dir => {
    const copy = createApp(join(dir, 'ledger.sqlite'), {...config, privacyJournal: join(dir, 'j.jsonl')});
    try {
      const signed = await call(copy, 'login', '', {username: '正常者', password});
      if (signed.status !== 200) return signed.status;
      return (await call(copy, 'rankings/volume', signed.cookie)).value.rows.map(r => r.username);
    } finally { copy.close(); }
  };

  // A database that never wrote a privacy event: 0 from the live database or --expect-seq 0 is a
  // real number, so the restore is complete; with no number at all it stays unanchored.
  const zero = await createBackup({data: live, out: store, env});
  assert.equal(zero.privacySeq, 0);
  const empty = join(root, 'empty.jsonl'); writeFileSync(empty, '');
  for (const [label, extra, status] of [['live', {liveDb}, 'complete'], ['explicit', {expectSeq: 0}, 'complete'], ['none', {}, 'unanchored']]) {
    const to = join(root, 'zero-' + label);
    assert.equal(restoreBackup({input: zero.file, to, journal: empty, env, ...extra}).replay.status, status, label);
    assert.equal(verifyRestore({data: to, env}).ok, status === 'complete', label);
  }

  await toggle('正常者', false); await toggle('正常者', true);          // seq 1, 2
  const snapshot = await createBackup({data: live, out: store, env});
  assert.equal(snapshot.privacySeq, 2);
  const stale = join(root, 'stale.jsonl'); writeFileSync(stale, readFileSync(journal));
  await toggle('已退出者', false);                                        // seq 3
  assert.equal((await call(app, 'account/delete', users.已注销者, {confirm: 'DELETE', password})).status, 200); // seq 4

  // 1. A restore that could not replay stays at 2. Backing that copy up records 2, not 4, so a
  //    later restore with the full journal still replays 3 and 4.
  const blocked = join(root, 'blocked');
  assert.equal(restoreBackup({input: snapshot.file, to: blocked, journal: stale, liveDb, env}).replay.status, 'behind');
  const again = await createBackup({data: blocked, out: store, env});
  assert.equal(again.privacySeq, 2, 'the backup of an unfinished restore claims only what it contains');
  const second = join(root, 'second');
  const report = restoreBackup({input: again.file, to: second, journal, liveDb, env});
  assert.deepEqual([report.replay.status, report.replayed.off, report.replayed.deleted], ['complete', 1, 1]);
  assert.equal(verifyRestore({data: second, env}).ok, true);
  assert.deepEqual(await visible(second), ['正常者']);
  app.close();

  // 2. Writes reach the original after the restore read its number: verify reads it again and
  //    keeps the copy closed; a restore after writes stopped opens with only the normal member.
  const app2 = createApp(liveDb, config);
  const early = join(root, 'early');
  const rejoin = (await call(app2, 'login', '', {username: '已退出者', password})).cookie;
  const before = restoreBackup({input: snapshot.file, to: early, journal, liveDb, env});
  assert.equal(before.replay.status, 'complete');
  const s = (await call(app2, 'rankings/settings', rejoin)).value;
  await call(app2, 'rankings/settings', rejoin, {enabled: true, version: s.version});        // seq 5, after the restore
  app2.close();
  const late = verifyRestore({data: early, env});
  assert.equal(late.ok, false, 'a write after the restore read its number keeps the copy closed');
  assert.deepEqual([late.privacySeq, late.latestSeq], [4, 5]);
  assert.equal(await visible(early), 503);
  const quiet = join(root, 'quiet');
  restoreBackup({input: snapshot.file, to: quiet, journal, liveDb, env});
  assert.equal(verifyRestore({data: quiet, env}).ok, true);
  assert.deepEqual(await visible(quiet), ['正常者', '已退出者']);
});
