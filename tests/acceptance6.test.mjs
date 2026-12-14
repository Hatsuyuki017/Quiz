// Regression tests for the sixth independent acceptance (Quiz-PR6-R6.md).
// Every test reproduces a failure on 7f9bc40 and passes after the Round 6 fixes.
// Page flows: tests/acceptance6-ui.mjs. Synthetic accounts and temporary databases only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createContext, runInContext } from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config.mjs';
import { token, digest } from '../server/secrets.mjs';
import { createBackup, restoreBackup, verifyRestore, latestSequence } from '../tools/backup.mjs';

const origin = 'https://acceptance6.test';
const password = 'acceptance six ' + token().slice(0, 8);
const singles = JSON.parse(readFileSync('banks/sizheng/mao.json', 'utf8')).questions.filter(q => q.type === 'single_choice');
const nonce = () => 'n' + token().slice(0, 14);
const practiceId = () => 'p' + token().slice(0, 14);

function setup(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ql-acc6-'));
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

async function recoverySite(t) {
  const root = mkdtempSync(join(tmpdir(), 'ql-acc6-restore-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const data = join(root, 'data');
  mkdirSync(data);
  const env = {DATA_KEY: token(), BACKUP_KEY: token()};
  const config = {...readConfig({DATA_KEY: env.DATA_KEY, OWNER_SETUP_HASH: digest(token()), APP_ORIGIN: origin}), privacyJournal: join(data, 'privacy.jsonl')};
  const app = createApp(join(data, 'ledger.sqlite'), config);
  const call = async (target, path, cookie = '', body) => {
    const res = await target.fetch(new Request(origin + '/api/' + path, {method: body === undefined ? 'GET' : 'POST',
      headers: {origin, cookie, 'Content-Type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)}));
    return {status: res.status, value: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] || cookie};
  };
  const q = singles[0], key = 'mao:' + q.id, cookies = {};
  const signup = async username => {
    const res = await call(app, 'register', '', {username, password});
    assert.equal(res.status, 200);
    cookies[username] = res.cookie;
    const r = (await call(app, 'rankings/rounds', res.cookie, {nonce: nonce(), items: [key]})).value;
    assert.equal((await call(app, 'rankings/answers', res.cookie, {round: r.round, key, response: q.answer})).value.correct, true);
    return res.value.user.uid;
  };
  const createOnly = async (target, username) => {
    const res = await call(target, 'register', '', {username, password});
    assert.equal(res.status, 200);
    return {cookie: res.cookie, uid: res.value.user.uid};
  };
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
  const meta = to => {
    const db = new DatabaseSync(join(to, 'ledger.sqlite'), {readOnly: true});
    try {
      return Object.fromEntries(db.prepare("SELECT key,value FROM metadata WHERE key IN ('privacy_seq','privacy_target','login_hold')").all().map(r => [r.key, Number(r.value)]));
    } finally { db.close(); }
  };
  return {root, data, env, config, app, call, cookies, signup, createOnly, open, look, meta, liveDb: join(data, 'ledger.sqlite')};
}

/* ---- section 1: restore target persistence across wrong key, secondary backup, live-at-verify and UID range ---- */

test('wrong DATA_KEY with final expectSeq still persists privacy_target and stays locked on retry (restore-chain)', async t => {
  const site = await recoverySite(t);
  await site.signup('正常者');
  await site.signup('已退出者');
  await site.signup('已注销者');
  const snap = await createBackup({data: site.data, out: join(site.root, 'copies'), env: site.env});
  const {version} = (await site.call(site.app, 'rankings/settings', site.cookies['已退出者'])).value;
  await site.call(site.app, 'rankings/settings', site.cookies['已退出者'], {enabled: false, version});
  await site.call(site.app, 'account/delete', site.cookies['已注销者'], {confirm: 'DELETE', password});
  site.app.close();
  assert.equal(latestSequence(site.liveDb), 2);

  const copy = join(site.root, 'key-retry');
  restoreBackup({input: snap.file, to: copy, env: site.env, expectSeq: 0});
  const bad = verifyRestore({data: copy, env: {DATA_KEY: token()}, expectSeq: 2});
  assert.equal(bad.ok, false);
  assert.equal(bad.keyMatches, false);
  assert.equal(site.meta(copy).privacy_target, 2, 'higher target recorded before key check returns');
  assert.equal(site.meta(copy).login_hold, 1);

  // Fixing DATA_KEY and running default verify or downgrading expectSeq to 0 must keep the copy locked.
  for (const extra of [{}, {expectSeq: 0}]) {
    const retry = verifyRestore({data: copy, env: site.env, ...extra});
    assert.equal(retry.ok, false);
    assert.equal(site.meta(copy).login_hold, 1);
    const seen = await site.look(copy);
    assert.equal(seen.login, 503);
    assert.equal(seen.deletedLogin, 503);
  }

  // If independent evidence cannot be read at all (missing liveDb), a subsequent default retry must not trust cached 0.
  const io = join(site.root, 'unreadable-live');
  restoreBackup({input: snap.file, to: io, env: site.env, expectSeq: 0});
  assert.throws(() => verifyRestore({data: io, env: site.env, liveDb: join(site.root, 'missing.sqlite')}));
  assert.equal(verifyRestore({data: io, env: site.env}).ok, false, 'default retry demands fresh evidence after failed read');
  assert.equal(site.meta(io).login_hold, 1);
});

test('backing up a held copy and re-restoring with older monitor value stays locked until full replay (restore-chain)', async t => {
  const site = await recoverySite(t);
  await site.signup('正常者');
  await site.signup('已退出者');
  await site.signup('已注销者');
  const snap = await createBackup({data: site.data, out: join(site.root, 'copies'), env: site.env});
  const {version} = (await site.call(site.app, 'rankings/settings', site.cookies['已退出者'])).value;
  await site.call(site.app, 'rankings/settings', site.cookies['已退出者'], {enabled: false, version});
  await site.call(site.app, 'account/delete', site.cookies['已注销者'], {confirm: 'DELETE', password});
  site.app.close();

  const known = join(site.root, 'known');
  restoreBackup({input: snap.file, to: known, env: site.env, expectSeq: 0});
  assert.equal(verifyRestore({data: known, env: site.env, expectSeq: 2}).ok, false);
  const secondary = await createBackup({data: known, out: join(site.root, 'secondary'), env: site.env});

  // Stale monitor 0 cannot downgrade privacy_target 2 carried inside the secondary backup.
  const stale = join(site.root, 'stale-re');
  const staleRep = restoreBackup({input: secondary.file, to: stale, env: site.env, expectSeq: 0});
  assert.notEqual(staleRep.replay.status, 'complete');
  assert.equal(verifyRestore({data: stale, env: site.env}).ok, false);
  assert.equal(site.meta(stale).privacy_target, 2);
  assert.equal((await site.look(stale)).deletedLogin, 503);

  // Full journal + liveDb recovers cleanly: deleted cannot login (401), opted-out hidden, normal visible.
  const full = join(site.root, 'full-re');
  const fullRep = restoreBackup({input: secondary.file, to: full, env: site.env, journal: site.config.privacyJournal, liveDb: site.liveDb});
  assert.equal(fullRep.replay.status, 'complete');
  assert.equal(verifyRestore({data: full, env: site.env}).ok, true);
  const seen = await site.look(full);
  assert.equal(seen.login, 200);
  assert.equal(seen.deletedLogin, 401);
  assert.deepEqual(seen.visible, ['正常者']);
});

test('verify with liveDb advances max issued UID when original DB becomes readable only at verify time (live-at-verify)', async t => {
  const site = await recoverySite(t);
  await site.signup('正常者');
  await site.signup('已退出者');
  await site.signup('已注销者');
  const snap = await createBackup({data: site.data, out: join(site.root, 'copies'), env: site.env});
  const {version} = (await site.call(site.app, 'rankings/settings', site.cookies['已退出者'])).value;
  await site.call(site.app, 'rankings/settings', site.cookies['已退出者'], {enabled: false, version});
  await site.call(site.app, 'account/delete', site.cookies['已注销者'], {confirm: 'DELETE', password});
  const silent = await site.createOnly(site.app, '快照后静默');
  assert.equal(silent.uid, '000000005');
  site.app.close();

  const to = join(site.root, 'live-at-verify');
  restoreBackup({input: snap.file, to, env: site.env, journal: site.config.privacyJournal, expectSeq: 2});
  assert.equal(verifyRestore({data: to, env: site.env, liveDb: site.liveDb}).ok, true);
  const copy = site.open(to);
  try {
    const newcomer = await site.createOnly(copy, '恢复后新号');
    assert.equal(newcomer.uid, '000000006', 'must not reuse silent post-snapshot UID 5');
  } finally { copy.close(); }

  // A corrupt liveDb whose issued UIDs cannot be determined aborts verify and leaves the copy locked.
  const badLive = join(site.root, 'corrupt-live.sqlite');
  const bdb = new DatabaseSync(badLive);
  bdb.exec("CREATE TABLE metadata(key TEXT PRIMARY KEY, value TEXT); INSERT INTO metadata VALUES('privacy_seq','2');");
  bdb.close();
  const to2 = join(site.root, 'indeterminate-uid');
  restoreBackup({input: snap.file, to: to2, env: site.env, journal: site.config.privacyJournal, expectSeq: 2});
  assert.throws(() => verifyRestore({data: to2, env: site.env, liveDb: badLive}), /restore again|issued/i);
  assert.equal(site.meta(to2).login_hold, 1);
});

test('re-restoring from an unverified held copy distinguishes snapshot UIDs from reserved UIDs (replay-uid)', async t => {
  const site = await recoverySite(t);
  await site.signup('正常者');
  const snap = await createBackup({data: site.data, out: join(site.root, 'copies'), env: site.env});
  const post1 = await site.createOnly(site.app, '快照后甲');
  const {version} = (await site.call(site.app, 'rankings/settings', post1.cookie)).value;
  await site.call(site.app, 'rankings/settings', post1.cookie, {enabled: false, version});
  const post2 = await site.createOnly(site.app, '快照后乙');
  await site.call(site.app, 'account/delete', post2.cookie, {confirm: 'DELETE', password});
  site.app.close();

  const held = join(site.root, 'held');
  const missing = restoreBackup({input: snap.file, to: held, journal: join(site.root, 'absent.jsonl'), env: site.env, liveDb: site.liveDb});
  assert.equal(missing.replay.status, 'missing');
  assert.equal(verifyRestore({data: held, env: site.env}).ok, false);

  const secondary = await createBackup({data: held, out: join(site.root, 'held-bak'), env: site.env});
  const restored = join(site.root, 'from-held');
  const rep = restoreBackup({input: secondary.file, to: restored, env: site.env, journal: site.config.privacyJournal, liveDb: site.liveDb});
  assert.equal(rep.replay.status, 'complete', rep.replay.problem || '');
  assert.equal(verifyRestore({data: restored, env: site.env}).ok, true);
  assert.deepEqual((await site.look(restored)).visible, ['正常者']);
});

/* ---- section 2: active round per-question merge, offline-start fixed items, legacy 923b714 safe refusal ---- */

test('same active round merges per-question answers and pending ranking state even out of timestamp order (active)', async t => {
  const client = setup(t);
  const a = client(), b = client();
  const {user} = await a('register', {username: '同轮合并', password});
  await b('login', {username: '同轮合并', password});
  const items = singles.slice(0, 3).map(q => 'mao:' + q.id);
  const started = Date.now() - 10000, rid = practiceId(), n = nonce();
  const reg = await a('rankings/rounds', {nonce: n, items, started, practice: rid, prefVersion: 0, age: 100});
  const baseRound = {v: 1, started, rid, scope: 'all', order: 'seq', courses: ['mao'], items, ranges: {single_choice: [0, 3]}, pos: {single_choice: 0}, tab: 'single_choice', index: 0, answers: {}, drafts: {}, rk: {n, id: reg.round, pv: 0, s: started, r: rid, res: {}, q: {}}};
  const r1 = await a('practice/ops', {uid: user.uid, revision: 0, ops: [{id: 'op-init-0001', t: started + 10, type: 'round', round: baseRound}]});

  // Device A answers Q1 (timestamp t=started+5000); Device B answers Q2 with an earlier clock (t=started+4000).
  const roundA = {...baseRound, index: 0, answers: {[items[0]]: {ua: singles[0].answer, ca: singles[0].answer, picks: [singles[0].answer], ok: true}}, rk: {...baseRound.rk, q: {[items[0]]: singles[0].answer}, res: {[items[0]]: {s: 'pending'}}}};
  const roundB = {...baseRound, index: 1, answers: {[items[1]]: {ua: singles[1].answer, ca: singles[1].answer, picks: [singles[1].answer], ok: true}}, rk: {...baseRound.rk, q: {[items[1]]: singles[1].answer}, res: {[items[1]]: {s: 'pending'}}}};
  const r2 = await a('practice/ops', {uid: user.uid, revision: r1.revision, ops: [{id: 'op-a-0000001', t: started + 5000, type: 'round', round: roundA}]});
  await b('practice/ops', {uid: user.uid, revision: r1.revision, ops: [{id: 'op-b-0000001', t: started + 4000, type: 'round', round: roundB}]});

  const cloud = (await a('practice')).data;
  assert.deepEqual(Object.keys(cloud.round.answers).sort(), [items[0], items[1]].sort(), 'both answers kept');
  assert.deepEqual(Object.keys(cloud.round.rk.q).sort(), [items[0], items[1]].sort(), 'both pending ranking answers kept');
  assert.equal(cloud.round.index, 0, 'newer timestamp keeps navigation position');

  // Healthy mode: confirmed result for Q1 is never overwritten by a stale pending or absent entry from B.
  const roundADone = {...roundA, rk: {...roundA.rk, q: {}, res: {[items[0]]: {s: 'counted', c: true}}}};
  await a('practice/ops', {uid: user.uid, revision: r2.revision, ops: [{id: 'op-a-done001', t: started + 6000, type: 'round', round: roundADone}]});
  const roundBDone = {...roundB, index: 2, rk: {...roundB.rk, q: {}, res: {[items[1]]: {s: 'counted', c: true}}}};
  await b('practice/ops', {uid: user.uid, revision: r1.revision, ops: [{id: 'op-b-done001', t: started + 7000, type: 'round', round: roundBDone}]});
  const afterHealthy = (await a('practice')).data;
  assert.equal(afterHealthy.round.rk.res[items[0]].s, 'counted');
  assert.equal(afterHealthy.round.rk.res[items[1]].s, 'counted');
  assert.deepEqual(Object.keys(afterHealthy.round.rk.q), []);
  assert.equal(afterHealthy.round.index, 2);
});

test('rank-pending preserves original fixed item list so A-first recovery never drops B answer as not_in_round (offline-start)', async t => {
  const client = setup(t);
  const a = client(), b = client();
  const {user} = await a('register', {username: '离线题单', password});
  await b('login', {username: '离线题单', password});
  const items = singles.slice(0, 3).map(q => 'mao:' + q.id);
  const started = Date.now() - 5000, rid = practiceId(), n = nonce();

  // Invalid `it` entries in rankPending must be rejected by validation.
  await a('practice/ops', {uid: user.uid, revision: 0, ops: [{
    id: 'rp-bad-00001', t: started + 50, type: 'rank-pending',
    list: [{n, id: null, pv: 0, s: started, r: rid, it: ['not-a-valid-key'], q: {[items[0]]: singles[0].answer}, res: {}}]
  }]}, 400);

  // Device A initially lacks `it`; Device B carries the fixed item list `it`; mergePending must preserve `it`.
  const r1 = await a('practice/ops', {uid: user.uid, revision: 0, ops: [{
    id: 'rp-a-0000001', t: started + 100, type: 'rank-pending',
    list: [{n, id: null, pv: 0, s: started, r: rid, q: {[items[0]]: singles[0].answer}, res: {}}]
  }]});
  await b('practice/ops', {uid: user.uid, revision: r1.revision, ops: [{
    id: 'rp-b-0000001', t: started + 200, type: 'rank-pending',
    list: [{n, id: null, pv: 0, s: started, r: rid, it: items, q: {[items[1]]: singles[1].answer}, res: {}}]
  }]});
  const stored = (await a('practice')).data.rankPending[0];
  assert.deepEqual(stored.it, items, 'fixed item list merged and preserved in cloud rankPending');

  // Device A recovers first with the fixed item list, delivers Q1, finish returns pending Q2, delivers Q2, closes.
  const reg = await a('rankings/rounds', {nonce: n, items: stored.it, started, practice: rid, prefVersion: 0, age: 5000});
  assert.ok(reg.round);
  assert.equal((await a('rankings/answers', {round: reg.round, key: items[0], response: singles[0].answer})).status, 'counted');
  const hold = await a('rankings/rounds/' + reg.round + '/finish', {});
  assert.equal(hold.ok, false);
  assert.deepEqual(Object.keys(hold.pending[0].q), [items[1]]);
  const second = await a('rankings/answers', {round: reg.round, key: items[1], response: singles[1].answer});
  assert.equal(second.status, 'counted', 'B answer is in the original round, never not_in_round');
  assert.equal((await a('rankings/rounds/' + reg.round + '/finish', {})).ok, true);

  // Q3 submitted after the round truly closed is still refused as round_closed; retries are duplicates.
  assert.equal((await a('rankings/answers', {round: reg.round, key: items[2], response: singles[2].answer})).reason, 'round_closed');
  assert.equal((await a('rankings/answers', {round: reg.round, key: items[0], response: singles[0].answer})).status, 'duplicate');
  const me = (await a('rankings/accuracy?bankId=mao')).me;
  assert.deepEqual([me.correct, me.attempts], [2, 2]);
});

test('legacy 923b714 page stops after one attempt on HTTP 426 for rejoined accounts without relaxing opt-out (rollover)', async t => {
  const client = setup(t);
  const c = client();
  await c('register', {username: '旧页升级', password});
  const items = [singles[0]].map(q => 'mao:' + q.id);
  // While pref.version === 0 (always-on), legacy {nonce, items} still registers cleanly.
  const alwaysOn = await c('rankings/rounds', {nonce: nonce(), items});
  assert.ok(alwaysOn.round);

  // Leave and rejoin -> pref.version === 2.
  for (const enabled of [false, true]) {
    const {version} = await c('rankings/settings');
    await c('rankings/settings', {enabled, version});
  }
  // Legacy {nonce, items} (no prefVersion, started, age) gets HTTP 426 client_refresh_required.
  const refused = await c('rankings/rounds', {nonce: nonce(), items}, 426);
  assert.equal(refused.reason, 'client_refresh_required');
  assert.equal(refused.refreshRequired, true);
  // Modern request with current prefVersion succeeds; pre-rejoin age is still rejected.
  const modern = await c('rankings/rounds', {nonce: nonce(), items, prefVersion: 2, started: Date.now(), age: 0});
  assert.ok(modern.round);
  const backdated = await c('rankings/rounds', {nonce: nonce(), items, prefVersion: 2, started: Date.now() - 60000, age: 60000});
  assert.equal(backdated.stale, true);
  assert.equal(backdated.reason, 'participation_changed');

  // Verify the real 923b714 js/rankings.js stops after 1 attempt and keeps personal practice usable.
  let oldSource = '';
  try { oldSource = execFileSync('git', ['show', '923b7145123faa97ac8d7859401c0be7671a7f0a:js/rankings.js'], {encoding: 'utf8'}); }
  catch { if (process.env.QL_REQUIRE_BASELINE) throw Error('Baseline 923b714 required'); return; }
  let attempts = 0;
  const saved = [];
  const doc = {getElementById: () => null, addEventListener() {}};
  const round = {items, answers: {}, rk: null};
  const win = {
    document: doc, location: {hash: '#quiz'}, crypto, addEventListener() {},
    QL: {
      lang: 'zh', esc: s => String(s), views: {}, app: {isReady: () => false},
      quiz: {round, save: () => saved.push(round.rk)},
      types: {get: () => ({mode: 'single'})},
      community: {
        rankingApi: () => ({
          user: () => ({uid: '000000002'}), hosted: true, enabled: true, origin,
          async request(path, body) {
            if (path === 'rankings/rounds') {
              attempts++;
              const err = Error(refused.error);
              err.status = 426;
              err.details = refused;
              throw err;
            }
            return {enabled: true, version: 2, noticed: true};
          }
        })
      }
    }
  };
  win.window = win;
  runInContext(oldSource, createContext(win));
  win.QL.rankings.state.settings = {enabled: true, version: 2, noticed: true};
  win.QL.rankings.attach(round);
  await new Promise(r => setTimeout(r, 80));
  assert.equal(attempts, 1, 'old 923b714 page stops after one attempt on 426');
  assert.equal(round.rk.id, null);
  assert.match(round.rk.err || '', /刷新/);
});

/* ---- section 3: stale-round suppression during adopt-delay and dual recovery for template-second ---- */

function loadSync(request, uid, hooks = {}) {
  let state = {stats: {}, history: [], notes: {}, daily: {}, round: null, prefs: {questionTemplates: []}};
  const QL = {
    store: {
      journal: null,
      privateSession(data, changed, templates) {
        state = {
          stats: data?.stats || {}, history: data?.history || [], notes: data?.notes || {},
          daily: data?.daily || {}, round: data?.round ?? null,
          prefs: {questionTemplates: templates ?? state.prefs.questionTemplates ?? []}
        };
        QL.store._changed = changed;
      },
      replaceTemplates(t) { state.prefs.questionTemplates = t; },
      pref(k, fb) { return k in state.prefs ? state.prefs[k] : fb; },
      round() { return state.round; },
      exportAll() { return {data: state}; }
    },
    quiz: {round: null, restore() { QL.quiz.round = state.round; }},
    app: {refresh() {}, async syncAdopted() { if (state.round !== QL.quiz.round) QL.quiz.restore(); hooks.onAdopted?.(); }}
  };
  const win = {QL, setTimeout: (fn, ms) => setTimeout(fn, ms).unref(), clearTimeout, addEventListener() {}, sessionStorage: {getItem: () => null, setItem() {}}};
  win.window = win;
  runInContext(readFileSync('js/sync.js', 'utf8'), createContext(win));
  const sync = win.QL.cloudPractice(request, uid, () => {}, zh => zh);
  return {sync, QL, getState: () => state, setState: s => { state = s; }};
}

test('sync blocks stale round ops during slow/503 adopt after replacement while protecting new notes (adopt-delay)', async t => {
  const client = setup(t);
  const a = client(), b = client();
  const {user} = await a('register', {username: '慢采纳测试', password});
  await b('login', {username: '慢采纳测试', password});
  const key = 'mao:' + singles[0].id;
  const round = {v: 1, started: Date.now() - 1000, rid: practiceId(), scope: 'all', order: 'seq', courses: ['mao'], items: [key], ranges: {single_choice: [0, 1]}, pos: {single_choice: 0}, tab: 'single_choice', index: 0, answers: {}, drafts: {}};
  await a('practice', {uid: user.uid, revision: 0, data: {stats: {}, history: [], notes: {[key]: 'old'}, daily: {}, round}});

  let failGetOnce = true, getCalls = 0;
  const request = async (path, body) => {
    if (path === 'practice' && body === undefined) {
      getCalls++;
      if (getCalls > 1 && failGetOnce) { failGetOnce = false; throw Object.assign(Error('暂时不可用'), {status: 503}); }
    }
    return a(path, body);
  };
  const {sync, QL} = loadSync(request, user.uid);
  await sync.start();
  QL.quiz.restore();
  // Device B clears everything while A has not seen it yet.
  await b('practice', {uid: user.uid, revision: 1, data: {stats: {}, history: [], notes: {}, daily: {}, round: null}});
  // A sends a stale round op from revision 1 -> server replies replaced: true; first adopt GET fails with 503.
  const withDraft = {...round, drafts: {[key]: [singles[0].answer]}};
  QL.store.journal({type: 'round', round: withDraft});
  await sync.flush();
  assert.match(sync.status(), /待恢复/, 'failed adopt after replacement must not claim synced');
  // Navigating on the stale round while un-adopted must not resurrect old drafts.
  QL.store.journal({type: 'round', round: {...withDraft, index: 0}});
  // A real new note edit made during the pending-restore window is still preserved.
  QL.store.journal({type: 'note', k: key, text: 'brand new note'});
  await sync.flush();
  // Wait for adopt to complete and confirm cloud has 0 drafts, round === null, and the new note.
  for (let i = 0; i < 40 && sync.status() !== '已同步'; i++) await new Promise(r => setTimeout(r, 50));
  assert.equal(sync.status(), '已同步');
  const cloud = (await b('practice')).data;
  assert.equal(cloud.round, null, 'stale round never resurrected');
  assert.match(cloud.notes[key] || '', /brand new note/, 'real new note edit preserved');
});

test('sync refuses partial second import until both practice and templates restore from cloud (template-second)', async t => {
  const client = setup(t);
  const a = client();
  const {user} = await a('register', {username: '二次联合导入', password});
  const key = 'mao:' + singles[0].id;
  const tpl1 = {schema: 'quiz-ledger/template@1', name: '旧模板', required: ['tags'], defaults: {id: 'Q1', unit: 'U1', type: 'true_false', question: '旧题干', answer: true}};
  const tpl2 = {...tpl1, name: '新模板'};
  await a('practice', {uid: user.uid, revision: 0, data: {stats: {}, history: [], notes: {[key]: 'old note'}, daily: {}, round: null}, templates: {revision: 0, data: [tpl1]}});

  let refusePost = true, failTplGet = true;
  const posts = [];
  const request = async (path, body) => {
    if (path === 'practice' && body) {
      posts.push(body);
      if (refusePost) throw Object.assign(Error('容量不足'), {status: 413});
    }
    if (path === 'question-templates' && !body && failTplGet) throw Object.assign(Error('模板读取失败'), {status: 503});
    return a(path, body);
  };
  const {sync, QL, getState} = loadSync(request, user.uid);
  failTplGet = false;
  await sync.start();
  assert.equal(sync.ready(), true);

  // First import fails with 413, then template read-back fails with 503.
  failTplGet = true;
  getState().notes = {[key]: 'proposed note'};
  getState().prefs.questionTemplates = [];
  QL.store.journal({type: 'replace'});
  QL.store._changed('questionTemplates');
  await sync.flush();
  assert.equal(sync.blocked(), true);
  assert.equal(await sync.discard(), false);
  assert.equal(sync.ready(), false, 'must not be ready for a second import while templates are unrestored');
  assert.equal(await sync.ensureLoaded(), false, 'ensureLoaded blocks while 503 persists');

  // Network recovers: ensureLoaded restores both practice and templates before the second import.
  failTplGet = false;
  refusePost = false;
  assert.equal(await sync.ensureLoaded(), true);
  assert.equal(sync.ready(), true);
  assert.equal(getState().notes[key], 'old note');
  assert.deepEqual(getState().prefs.questionTemplates.map(x => x.name), ['旧模板']);

  // Second combined import sends BOTH practice and templates together.
  posts.length = 0;
  getState().notes = {[key]: 'second note'};
  getState().prefs.questionTemplates = [tpl2];
  QL.store.journal({type: 'replace'});
  QL.store._changed('questionTemplates');
  assert.equal(await sync.flush(), true);
  assert.equal(posts.length, 1);
  assert.ok(posts[0].data && posts[0].templates, 'combined save includes both practice and templates');
  assert.equal((await a('practice')).data.notes[key], 'second note');
  assert.deepEqual((await a('question-templates')).data.map(x => x.name), ['新模板']);
});
