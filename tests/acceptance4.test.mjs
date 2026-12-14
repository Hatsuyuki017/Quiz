// Regression tests for the fourth independent acceptance (Quiz-PR6-R4.md). Each test failed on
// 95ee814 (fe8f523 merged with hatsuyuki-backend 923b714) and passes after the fix. Page flows:
// tests/acceptance4-ui.mjs. Synthetic accounts and temporary databases only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createContext, runInContext } from 'node:vm';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config.mjs';
import { token } from '../server/secrets.mjs';
import { createBackup, restoreBackup, verifyRestore, latestSequence } from '../tools/backup.mjs';

const origin = 'https://acceptance4.test';
const password = 'acceptance four ' + token().slice(0, 8);
function setup(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ql-acc4-'));
  const app = createApp(join(dir, 'ledger.sqlite'), {...readConfig({DATA_KEY: token(), APP_ORIGIN: origin}), ...extra});
  t.after(() => { app.close(); rmSync(dir, {recursive: true, force: true}); });
  return () => {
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
}
const singles = JSON.parse(readFileSync('banks/sizheng/mao.json', 'utf8')).questions.filter(q => q.type === 'single_choice');
const nonce = () => 'n' + token().slice(0, 14);
const practiceId = () => 'p' + token().slice(0, 14);

/* ---- section 1: restore cut-over and the privacy journal ---- */

async function recoverySite(t, beforeBackup = null) {
  const root = mkdtempSync(join(tmpdir(), 'ql-acc4-restore-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const data = join(root, 'data');
  mkdirSync(data);
  const env = {DATA_KEY: token(), BACKUP_KEY: token()};
  const config = {...readConfig({DATA_KEY: env.DATA_KEY, APP_ORIGIN: origin}), privacyJournal: join(data, 'privacy.jsonl')};
  const app = createApp(join(data, 'ledger.sqlite'), config);
  const call = async (target, path, cookie = '', body) => {
    const res = await target.fetch(new Request(origin + '/api/' + path, {method: body === undefined ? 'GET' : 'POST',
      headers: {origin, cookie, 'Content-Type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)}));
    return {status: res.status, value: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] || cookie};
  };
  const q = singles[0], key = 'mao:' + q.id, cookies = {};
  for (const name of ['正常者', '已退出者', '已注销者']) {
    cookies[name] = (await call(app, 'register', '', {username: name, password})).cookie;
    const r = (await call(app, 'rankings/rounds', cookies[name], {nonce: nonce(), items: [key]})).value;
    assert.equal((await call(app, 'rankings/answers', cookies[name], {round: r.round, key, response: q.answer})).value.correct, true);
  }
  const optOut = async name => {
    const {version} = (await call(app, 'rankings/settings', cookies[name])).value;
    assert.equal((await call(app, 'rankings/settings', cookies[name], {enabled: false, version})).status, 200);
  };
  const remove = async name => assert.equal((await call(app, 'account/delete', cookies[name], {confirm: 'DELETE', password})).status, 200);
  if (beforeBackup) await beforeBackup({optOut, remove});
  const backup = await createBackup({data, out: join(root, 'copies'), env});
  const open = to => createApp(join(to, 'ledger.sqlite'), {...config, privacyJournal: join(to, 'privacy.jsonl')});
  const look = async to => {
    const copy = open(to);
    try {
      const normal = await call(copy, 'login', '', {username: '正常者', password});
      const deleted = await call(copy, 'login', '', {username: '已注销者', password});
      const board = normal.status === 200 ? await call(copy, 'rankings/volume', normal.cookie) : null;
      return {login: normal.status, deletedLogin: deleted.status, visible: board?.value.rows?.map(r => r.username) ?? null};
    } finally { copy.close(); }
  };
  return {root, data, env, config, app, call, cookies, optOut, remove, backup, look, liveDb: join(data, 'ledger.sqlite')};
}

test('a restored copy that fails its repeat verification is closed and held again (cli-freeze)', async t => {
  const site = await recoverySite(t);
  const to = join(site.root, 'candidate');
  // Restored and verified while the original service still accepted writes.
  restoreBackup({input: site.backup.file, to, journal: site.config.privacyJournal, liveDb: site.liveDb, env: site.env});
  assert.equal(verifyRestore({data: to, env: site.env, liveDb: site.liveDb}).ok, true);
  assert.equal((await site.look(to)).login, 200, 'the first verification opened the copy');
  // The original service took an opt-out and a deletion after that verification.
  await site.optOut('已退出者');
  await site.remove('已注销者');
  site.app.close();
  const again = verifyRestore({data: to, env: site.env, liveDb: site.liveDb});
  assert.equal(again.ok, false, 'the repeat verification sees the newer events');
  const seen = await site.look(to);
  assert.equal(seen.login, 503, 'ordinary logins are held again, not left open from the earlier pass');
  assert.equal(seen.deletedLogin, 503, 'the deleted account cannot sign in on the stale copy');
  // A fresh restore from the stopped service shows only the account still taking part.
  const fresh = join(site.root, 'fresh');
  restoreBackup({input: site.backup.file, to: fresh, journal: site.config.privacyJournal, liveDb: site.liveDb, env: site.env});
  assert.equal(verifyRestore({data: fresh, env: site.env, liveDb: site.liveDb}).ok, true);
  assert.deepEqual(await site.look(fresh), {login: 200, deletedLogin: 401, visible: ['正常者']});
});

test('read-only maintenance (WRITES_PAUSED) refuses every change and keeps reads (cli-freeze)', async t => {
  await setup(t)()('register', {username: '停写前', password});      // control: accepted normally
  const paused = setup(t, {writesPaused: true})();
  const refused = await paused('register', {username: '停写中', password}, 503);
  assert.match(refused.error, /只读维护/);
  await paused('public');      // reads still work
});

for (const [mode, damage] of [['missing-uid', rows => { delete rows.at(-2).uid; }], ['missing-action', rows => { delete rows.at(-1).action; }],
  ['unknown-action', rows => { rows.at(-1).action = 'rankings-maybe'; }], ['missing-version', rows => { delete rows.at(-2).version; }]]) {
  test('a privacy journal line without its required fields stops the replay (' + mode + ')', async t => {
    const site = await recoverySite(t);
    await site.optOut('已退出者');
    await site.remove('已注销者');
    site.app.close();
    const rows = readFileSync(site.config.privacyJournal, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(rows.slice(-2).map(r => r.action), ['rankings-off', 'account-deleted']);
    damage(rows);
    const journal = join(site.root, mode + '.jsonl');
    writeFileSync(journal, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    const to = join(site.root, mode);
    const report = restoreBackup({input: site.backup.file, to, journal, liveDb: site.liveDb, env: site.env});
    assert.equal(report.replay.status, 'corrupt');
    assert.ok(report.alert, 'the restore alerts');
    assert.ok(report.replay.to < latestSequence(site.liveDb), 'the applied number does not move past the damaged line');
    assert.equal(verifyRestore({data: to, env: site.env, liveDb: site.liveDb}).ok, false);
    assert.equal((await site.look(to)).login, 503, 'logins stay held');
  });
}

test('an account missing from the backup is legitimate only when it was created after it', async t => {
  // 已注销者 is deleted before the backup: the backup has issued that number but no longer holds it.
  const site = await recoverySite(t, async s => s.remove('已注销者'));
  await site.optOut('已退出者');
  site.app.close();
  const rows = readFileSync(site.config.privacyJournal, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const gone = rows.find(r => r.action === 'account-deleted'), last = rows.at(-1);
  const issued = (await import('node:sqlite')).DatabaseSync;
  const live = new issued(site.liveDb);
  const top = live.prepare("SELECT seq FROM sqlite_sequence WHERE name='users'").get().seq;
  live.close();
  const write = (name, extra) => { const f = join(site.root, name + '.jsonl'); writeFileSync(f, [...rows, {seq: last.seq + 1, at: Date.now(), ...extra}].map(r => JSON.stringify(r)).join('\n') + '\n'); return f; };
  // A later line for an account created after the backup point: skipped, the replay completes.
  const later = restoreBackup({input: site.backup.file, to: join(site.root, 'later'), journal: write('later', {uid: top + 5, action: 'rankings-off', version: 1}), expectSeq: last.seq + 1, env: site.env});
  assert.equal(later.replay.status, 'complete');
  assert.equal(later.replayed.absent, 1);
  // A later line for a number the backup issued and does not hold: the copy is damaged.
  const ghost = restoreBackup({input: site.backup.file, to: join(site.root, 'ghost'), journal: write('ghost', {uid: gone.uid, action: 'rankings-off', version: 2}), expectSeq: last.seq + 1, env: site.env});
  assert.equal(ghost.replay.status, 'corrupt');
  assert.equal(verifyRestore({data: join(site.root, 'ghost'), env: site.env, expectSeq: last.seq + 1}).ok, false);
});

/* ---- section 2: rankings ---- */

async function member(t, name, extra) {
  const api = setup(t, extra)();
  const {user} = await api('register', {username: name, password});
  await api('rankings/settings', {ack: true});
  return {api, user};
}
const settle = ms => new Promise(r => setTimeout(r, ms));

test('a setting read late does not vouch for a round begun while away (delayed, skew)', async t => {
  const {api} = await member(t, '迟到设置');
  const q = singles[0], key = 'mao:' + q.id;
  const v0 = (await api('rankings/settings')).version;
  const started = Date.now() - 2000;
  await settle(5);
  const off = await api('rankings/settings', {enabled: false, version: v0});   // left while the page was answering
  const on = await api('rankings/settings', {enabled: true, version: off.version});
  // The page registers only now. Before the fix it filled in the version it had just read.
  const late = await api('rankings/rounds', {nonce: nonce(), items: [key], started, practice: practiceId(), prefVersion: on.version, age: Date.now() - started});
  assert.equal(late.stale, true, 'still 0/0');
  // Device clock one minute fast: started is in the future by the server's clock, the age is not.
  const fast = await api('rankings/rounds', {nonce: nonce(), items: [key], started: started + 60000, practice: practiceId(), age: 2000});
  assert.equal(fast.stale, true);
  assert.equal(fast.reason, 'participation_changed');
  assert.equal((await api('rankings/accuracy?bankId=mao')).me.attempts, 0);
});

test('a page with an old cached setting refreshes its version before counting new rounds (cached, latency-control)', async t => {
  const {api} = await member(t, '缓存设置');
  const v0 = (await api('rankings/settings')).version;
  const off = await api('rankings/settings', {enabled: false, version: v0});
  const on = await api('rankings/settings', {enabled: true, version: off.version});
  await settle(5);
  // Fifth acceptance round: an expired prefVersion is refused even with age 0, because an
  // in-flight registration from while participation was off looks identical on arrival.
  // The reply carries the current prefVersion so an untouched new round refreshes and retries.
  const stale = await api('rankings/rounds', {nonce: nonce(), items: ['mao:' + singles[0].id], started: Date.now(), practice: practiceId(), prefVersion: v0, age: 0});
  assert.equal(stale.stale, true, 'expired version cannot vouch for a new round');
  assert.equal(stale.reason, 'participation_changed');
  assert.equal(stale.prefVersion, on.version, 'the reply carries the current version so the page refreshes');
  let counted = 0;
  for (let i = 0; i < 2; i++) {
    const q = singles[i], key = 'mao:' + q.id;
    const r = await api('rankings/rounds', {nonce: nonce(), items: [key], started: Date.now(), practice: practiceId(), prefVersion: on.version, age: 0});
    assert.equal(r.stale, false, 'a round registered with the verified current version counts');
    assert.equal(r.prefVersion, on.version);
    if ((await api('rankings/answers', {round: r.round, key, response: q.answer})).status === 'counted') counted++;
  }
  assert.equal(counted, 2);
  assert.equal((await api('rankings/accuracy?bankId=mao')).me.attempts, 2);
});

test('after routine clean-up the same practice round registered again stays closed (retention)', async t => {
  let now = Date.now();
  const {api} = await member(t, '清理后', {clock: () => now});
  const q = singles[4], key = 'mao:' + q.id;
  const initial = {nonce: nonce(), items: [key], practice: practiceId(), started: now, prefVersion: 0};
  const first = await api('rankings/rounds', initial);
  assert.equal((await api('rankings/answers', {round: first.round, key, response: q.answer})).status, 'counted');
  await api('rankings/rounds/' + first.round + '/finish', {});
  now += 38 * 86400000;
  const other = setup(t, {clock: () => now})();
  await other('register', {username: '清理触发', password});
  const random = Math.random;
  try { Math.random = () => 0.01; await api('rankings/rounds', {nonce: nonce(), items: ['mao:' + singles[5].id], started: now, practice: practiceId()}); }
  finally { Math.random = random; }
  const replay = await api('rankings/rounds', initial);
  assert.equal(replay.stale, true, 'the original registration is closed');
  const renamed = await api('rankings/rounds', {...initial, nonce: nonce()});
  assert.equal(renamed.stale, true, 'the same practice round under another nonce is closed too');
  assert.equal(renamed.round ?? null, null);
  assert.equal((await api('rankings/accuracy?bankId=mao')).me.attempts, 1, 'still 1/1');
  // A round the learner really starts counts.
  const fresh = await api('rankings/rounds', {nonce: nonce(), items: [key], started: now, practice: practiceId()});
  assert.equal((await api('rankings/answers', {round: fresh.round, key, response: q.answer})).status, 'counted');
});

test('a whole-record write marks a round the account does not hold as personal practice (legacy import)', async t => {
  const {api, user} = await member(t, '旧版导入');
  const round = (extra = {}) => ({v: 1, started: Date.now() - 1000, rid: practiceId(), items: ['mao:q1'], courses: ['mao'], index: 0, answers: {}, drafts: {'mao:q1': ['A']},
    ranges: {single_choice: [0, 1]}, pos: {}, tab: 'single_choice', ...extra});
  // An older page imported a backup and dropped the import mark (or never set one).
  const fromOldPage = round({rk: {n: nonce(), q: {}, res: {}}});
  const saved = await api('practice', {uid: user.uid, revision: 0, data: {stats: {}, history: [], notes: {}, daily: {}, round: fromOldPage}});
  let {data} = await api('practice');
  assert.equal(data.round.rk.off, true);
  assert.equal(data.round.rk.imported, true, 'personal practice only, whatever the page said');
  assert.equal(data.round.rk.s, fromOldPage.started);
  // The page's own round, already held by the account, keeps its state on a whole-record write.
  const live = round();
  const rev = (await api('practice/ops', {uid: user.uid, revision: saved.revision, ops: [{id: 'live-000001', t: Date.now(), type: 'round', round: live}]})).revision;
  await api('practice', {uid: user.uid, revision: rev, data: {stats: {}, history: [], notes: {}, daily: {}, round: {...live, rk: {n: nonce(), q: {}, res: {}}}}});
  ({data} = await api('practice'));
  assert.equal(data.round.rk.imported, undefined, 'the same round is not demoted');
});

test('two devices answering different questions of one round keep both (shared-round)', async t => {
  const {api, user} = await member(t, '同轮两端');
  const n = nonce(), s = Date.now();
  const a = {n, id: null, pv: 0, s, closed: false, q: {'mao:q1': 'A'}, fp: {}, res: {}};
  const b = {n, id: null, pv: 0, s, closed: false, q: {'mao:q2': 'B'}, fp: {}, res: {}};
  let rev = (await api('practice/ops', {uid: user.uid, revision: 0, ops: [{id: 'shared-0001', t: Date.now(), type: 'rank-pending', list: [a]}]})).revision;
  rev = (await api('practice/ops', {uid: user.uid, revision: rev, ops: [{id: 'shared-0002', t: Date.now(), type: 'rank-pending', list: [b]}]})).revision;
  let pending = (await api('practice')).data.rankPending;
  assert.equal(pending.length, 1);
  assert.deepEqual(Object.keys(pending[0].q).sort(), ['mao:q1', 'mao:q2'], 'B does not erase A\'s answer to the same round');
  // A confirms its question; B's stays, and an older list from A cannot bring q1 back.
  rev = (await api('practice/ops', {uid: user.uid, revision: rev, ops: [{id: 'shared-0003', t: Date.now(), type: 'rank-pending', list: [], ack: [n + ' mao:q1']}]})).revision;
  await api('practice/ops', {uid: user.uid, revision: rev, ops: [{id: 'shared-0004', t: Date.now(), type: 'rank-pending', list: [a]}]});
  pending = (await api('practice')).data.rankPending;
  assert.deepEqual(Object.keys(pending[0].q), ['mao:q2']);
  assert.equal('rankAcked' in (await api('practice')).data, false, 'bookkeeping is not sent to pages');
});

test('21 unconfirmed rounds are all kept; past capacity the page is told, nothing is dropped (round-limit)', async t => {
  const {api, user} = await member(t, '待发容量');
  const entry = i => ({n: 'round-' + String(i).padStart(4, '0') + token().slice(0, 6), id: null, pv: 0, s: Date.now() + i, closed: true, q: {['mao:q' + i]: 'A'}, fp: {}, res: {}});
  const list = Array.from({length: 21}, (_, i) => entry(i));
  const one = await api('practice/ops', {uid: user.uid, revision: 0, ops: [{id: 'limit-00001', t: Date.now(), type: 'rank-pending', list}]});
  assert.equal(one.results['limit-00001'], 'applied');
  assert.equal((await api('practice')).data.rankPending.length, 21, 'the 21st round is kept');
  const more = Array.from({length: 100}, (_, i) => entry(100 + i));
  const over = await api('practice/ops', {uid: user.uid, revision: one.revision, ops: [{id: 'limit-00002', t: Date.now(), type: 'rank-pending', list: more}]});
  assert.equal(over.results['limit-00002'], 'full', 'over capacity is reported, not silently cut');
  assert.equal((await api('practice')).data.rankPending.length, 21, 'what was kept stays');
});

/* ---- section 3: imports, late edits, changed questions ---- */

test('an edit queued before another page\'s import is judged by the revision it was made on (late-two)', async t => {
  const {api, user} = await member(t, '两条迟到');
  const round = drafts => ({v: 1, started: 1797206400000, rid: 'late-round-01', items: ['mao:q1', 'mao:q2'], courses: ['mao'], index: 0, answers: {}, drafts,
    ranges: {single_choice: [0, 2]}, pos: {}, tab: 'single_choice'});
  const base = (await api('practice/ops', {uid: user.uid, revision: 0, ops: [{id: 'late2-00001', t: Date.now(), type: 'round', round: round({})}]})).revision;
  const imported = {...round({}), rk: {off: true, imported: true, res: {}}};
  const replaced = (await api('practice', {uid: user.uid, revision: base, data: {stats: {}, history: [], notes: {}, daily: {}, round: imported}})).revision;
  // The first edit, sent on the old base, is refused; the second, made before the import but
  // sent afterwards on the newest revision, carries its own base and is refused as well.
  const first = await api('practice/ops', {uid: user.uid, revision: base, ops: [{id: 'late2-00002', t: Date.now(), base, type: 'round', round: round({'mao:q1': ['A']})}]});
  assert.equal(first.results['late2-00002'], 'stale');
  const second = await api('practice/ops', {uid: user.uid, revision: replaced, ops: [{id: 'late2-00003', t: Date.now() + 1, base, type: 'round', round: round({'mao:q1': ['A'], 'mao:q2': ['B']})}]});
  assert.equal(second.results['late2-00003'], 'stale');
  const {data} = await api('practice');
  assert.equal(data.round.rk.imported, true);
  assert.deepEqual(data.round.drafts, {});
  // An edit made after the import (its base is the new revision) applies normally.
  const after = await api('practice/ops', {uid: user.uid, revision: replaced, ops: [{id: 'late2-00004', t: Date.now() + 2, base: replaced, type: 'round', round: {...imported, drafts: {'mao:q1': ['C']}}}]});
  assert.equal(after.results['late2-00004'], 'applied');
});

test('an import that brings templates saves them with its records, all or nothing (refuse-template)', async t => {
  const {api, user} = await member(t, '整体导入');
  const template = name => ({schema: 'quiz-ledger/template@1', name, defaults: {id: 'Q1', unit: 'U1', type: 'true_false', question: '题干', answer: false}, required: []});
  const t1 = await api('question-templates', {uid: user.uid, revision: 0, data: [template('原模板')]});
  const body = (notes, templates) => ({uid: user.uid, revision: 0, data: {stats: {}, history: [], notes, daily: {}, round: null}, templates});
  // The templates half is refused: nothing is replaced.
  const refused = await api('practice', body({'mao:q1': 'proposed note'}, {revision: t1.revision, data: [{name: 'broken'}]}), 400);
  assert.equal(refused.part, 'templates');
  await api('practice', body({'mao:q1': 'proposed note'}, {revision: t1.revision + 5, data: [template('新模板')]}), 409);
  assert.equal((await api('practice')).revision, 0, 'the practice records were not replaced');
  assert.deepEqual((await api('question-templates')).data.map(x => x.name), ['原模板']);
  // Both halves accepted: both are saved, and the reply carries the new template revision.
  const saved = await api('practice', body({'mao:q1': 'proposed note'}, {revision: t1.revision, data: [template('新模板')]}));
  assert.equal(saved.templatesRevision, t1.revision + 1);
  assert.equal((await api('practice')).data.notes['mao:q1'], 'proposed note');
  assert.deepEqual((await api('question-templates')).data.map(x => x.name), ['新模板']);
});

test('answers kept for an earlier version of a question are stored apart from notes (version-longnote)', async t => {
  const {api, user} = await member(t, '旧版作答');
  const long = 'a'.repeat(19995);
  let rev = (await api('practice/ops', {uid: user.uid, revision: 0, ops: [{id: 'long-000001', t: Date.now(), type: 'note', k: 'mao:q1', text: long, prev: ''}]})).revision;
  const kept = await api('practice/ops', {uid: user.uid, revision: rev, ops: [{id: 'long-000002', t: Date.now(), type: 'unscored', entry: {t: Date.now(), k: 'mao:q1', ua: 'B'}}]});
  assert.equal(kept.results['long-000002'], 'applied');
  const {data} = await api('practice');
  assert.equal(data.notes['mao:q1'].length, 19995, 'the note is untouched');
  assert.deepEqual(data.unscored.map(e => [e.k, e.ua]), [['mao:q1', 'B']]);
  // A whole-record write keeps them too.
  rev = (await api('practice', {uid: user.uid, revision: kept.revision, data: {...data}})).revision;
  assert.equal((await api('practice')).data.unscored.length, 1);
});

/* ---- page side (store and sync in a VM, as in tests/acceptance3.test.mjs) ---- */

const memory = () => { const m = new Map(); return {getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k)}; };
function pageEnv(extra = {}, files = ['js/types.js', 'js/validation.js', 'js/store.js', 'js/sync.js']) {
  const env = createContext({setTimeout, clearTimeout, TextEncoder, document: {getElementById: () => null}, addEventListener() {}, location: {protocol: 'file:'}, console, ...extra});
  env.window = env;
  for (const path of files) runInContext(readFileSync(path, 'utf8'), env, {filename: path});
  return env.QL;
}
const backup = data => ({app: 'quiz-ledger', version: 1, data: {stats: {}, history: [], notes: {}, daily: {}, round: null, ...data}});
const template = name => ({schema: 'quiz-ledger/template@1', name, defaults: {id: 'Q1', unit: 'U1', type: 'true_false', question: '模板题干', answer: false}, required: []});

test('a refused import whose templates cannot be read back is quarantined, then replaced, never sent (template-retry)', async t => {
  const api = setup(t)();
  const {user} = await api('register', {username: '模板回读', password});
  await api('question-templates', {uid: user.uid, revision: 0, data: [template('测试模板')]});
  const QL = pageEnv();
  let failRead = false;
  const writes = [];
  const sync = QL.cloudPractice(async (path, body) => {
    if (body && path === 'question-templates') writes.push(body.data.map(x => x.name));
    if (body && !body.ops && path === 'practice') throw Object.assign(Error('模拟容量不足'), {status: 413});
    if (!body && path === 'question-templates' && failRead) { failRead = false; throw Object.assign(Error('模拟恢复读取失败'), {status: 503}); }
    return api(path, body);
  }, user.uid, () => {}, zh => zh);
  await sync.start();
  QL.store.importAll(backup({notes: {'mao:q1': 'proposed note'}, prefs: {questionTemplates: []}}));
  await sync.flush();
  assert.equal(sync.blocked(), true);
  failRead = true;
  assert.equal(await sync.discard(), false, 'the cloud templates could not be read back');
  assert.match(sync.status(), /未恢复/);
  await sync.flush();
  assert.deepEqual(writes, [], 'the refused templates are not sent');
  await sync.retry(async () => true);
  assert.deepEqual(writes, [], 'nor on a manual retry');
  assert.deepEqual(QL.store.pref('questionTemplates', []).map(x => x.name), ['测试模板'], 'the page has the account\'s templates again');
  assert.deepEqual((await api('question-templates')).data.map(x => x.name), ['测试模板']);
  sync.stop();
});

test('a template refusal during an import replaces nothing, and the page shows the account copy (refuse-template)', async t => {
  const api = setup(t)();
  const {user} = await api('register', {username: '模板拒收', password});
  await api('question-templates', {uid: user.uid, revision: 0, data: [template('测试模板')]});
  const QL = pageEnv();
  const sync = QL.cloudPractice(async (path, body) => {
    if (body && path === 'practice' && body.templates) throw Object.assign(Error('模拟模板容量不足'), {status: 413, details: {part: 'templates'}});
    if (body && path === 'question-templates') throw Object.assign(Error('模拟模板容量不足'), {status: 413});
    return api(path, body);
  }, user.uid, () => {}, zh => zh);
  await sync.start();
  QL.store.setNote('mao:q1', 'old note');
  await sync.flush();
  QL.store.importAll(backup({notes: {'mao:q1': 'proposed note'}, prefs: {questionTemplates: []}}));
  await sync.flush();
  assert.equal(sync.blocked(), true, 'the import is refused as a whole');
  assert.equal((await api('practice')).data.notes['mao:q1'], 'old note', 'the practice records were not replaced');
  assert.equal(await sync.discard(), true);
  assert.equal(QL.store.note('mao:q1'), 'old note');
  assert.deepEqual(QL.store.pref('questionTemplates', []).map(x => x.name), ['测试模板']);
  sync.stop();
});

test('queued edits carry the revision they were made on (late-two)', async t => {
  const api = setup(t)();
  const {user} = await api('register', {username: '入队版本', password});
  const QL = pageEnv();
  let hold = null;
  const sent = [];
  const sync = QL.cloudPractice(async (path, body) => {
    if (body && path === 'practice/ops') { sent.push(...body.ops.map(op => ({base: op.base, revision: body.revision}))); if (hold) { const h = hold; hold = null; await h; } }
    return api(path, body);
  }, user.uid, () => {}, zh => zh);
  await sync.start();
  let open; hold = new Promise(r => { open = r; });
  QL.store.setNote('mao:q1', 'first');
  const going = sync.flush();
  await settle(20);
  QL.store.setNote('mao:q2', 'second');      // made on revision 0, sent after revision 1 exists
  open(); await going; await sync.flush();
  assert.deepEqual(sent.map(s => s.base), [0, 0]);
  assert.deepEqual(sent.map(s => s.revision), [0, 1]);
  sync.stop();
});

test('a guest import rolled back keeps the newer note that only the page held (guest-memory)', () => {
  const m = new Map(); let cap = Infinity;
  const size = () => [...m].reduce((n, [k, v]) => n + k.length + v.length, 0);
  const storage = {getItem: k => m.get(k) ?? null, removeItem: k => m.delete(k),
    setItem: (k, v) => { const old = m.get(k); m.delete(k); if (size() + k.length + v.length > cap) { if (old !== undefined) m.set(k, old); throw Error('quota'); } m.set(k, v); }};
  const QL = pageEnv({localStorage: storage}, ['js/types.js', 'js/validation.js', 'js/store.js']);
  const store = QL.store;
  store.setNote('mao:q1', 'saved note');
  cap = size() + 40;
  store.setNote('mao:q1', 'latest note' + 'L'.repeat(600));         // the browser refuses it: page only
  assert.equal(JSON.parse(m.get('quiz-ledger.notes.v1'))['mao:q1'], 'saved note');
  assert.equal(store.note('mao:q1').length, 611);
  store.importAll(backup({notes: {'mao:q1': 'n'.repeat(2600)}}));
  assert.equal(store.importStored, false);
  assert.equal(store.note('mao:q1').length, 611, 'the page shows what it held before the import');
  assert.equal(JSON.parse(m.get('quiz-ledger.notes.v1'))['mao:q1'], 'saved note', 'and the disk what it held');
});

/* ---- changed questions in the quiz (js/quiz.js with a recording rankings stub) ---- */

async function quizPage() {
  const catalog = JSON.parse(readFileSync('banks/catalog.json', 'utf8'));
  const courses = catalog.semesters.flatMap(s => s.courses);
  const bundle = {'catalog.json': catalog};
  for (const {bank} of courses) bundle[bank] = JSON.parse(readFileSync('banks/' + bank, 'utf8'));
  const QL = pageEnv({QL_BUNDLE: bundle, localStorage: memory()}, ['js/types.js', 'js/validation.js', 'js/store.js', 'js/bank.js', 'js/quiz.js']);
  await QL.catalog.init();
  await QL.catalog.loadMany(courses.map(c => c.id));
  const calls = [];
  QL.rankings = {onAnswer: (q, resp, written) => calls.push(['answer', q.key, written]), skip: (key, reason) => calls.push(['skip', key, reason]), onFinish() {}, attach() {}};
  return {QL, calls};
}
const flip = q => q.options.map(o => o.label ?? o).find(l => l !== q.answer);

test('a draft written on a middle version never enters the ranking flow (version-steps)', async () => {
  const {QL, calls} = await quizPage();
  const r = QL.quiz.start({courses: ['mao'], order: 'seq', limit: 1, types: ['single_choice']});
  const [k0] = r.items, q0 = QL.catalog.question(k0), v1 = q0.answer, v2 = flip(q0);
  q0.answer = v2; q0.question += ' (updated)';            // version 2 changes the answer
  QL.quiz.restore();
  QL.quiz.setDraft(k0, [v2]);                              // correct on version 2
  q0.answer = v1; q0.question = q0.question.replace(' (updated)', '');   // version 3 restores version 1
  QL.quiz.restore();
  QL.quiz.submitDrafts();
  assert.equal(QL.quiz.state(k0).versionChanged, true);
  assert.equal(QL.store.history().length, 0, 'not graded personally');
  assert.deepEqual(calls, [['skip', k0, 'version_changed']], 'and not sent for scoring');
});

test('an old draft handed in alone is kept ungraded with no self-assessment (version-single)', async () => {
  const {QL, calls} = await quizPage();
  const r = QL.quiz.start({courses: ['mao'], order: 'seq', limit: 1, types: ['single_choice']});
  const [k0] = r.items, q0 = QL.catalog.question(k0), was = q0.answer;
  QL.quiz.setDraft(k0, [was]);
  q0.answer = flip(q0);
  QL.quiz.restore();
  const a = QL.quiz.answer(QL.quiz.response(q0, [was]));
  assert.equal(a.versionChanged, true);
  assert.equal(QL.quiz.counts().pending, 0, 'nothing waits for self-assessment');
  assert.deepEqual(calls.map(c => c[0]), ['skip']);
});
