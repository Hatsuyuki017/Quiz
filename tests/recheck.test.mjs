// Regression tests for the second independent recheck (Quiz-Recheck.md). Each test failed on
// c823ad9 and passes after the fix. The page flows are in tests/recheck-ui.mjs; the recovery
// drill (group 6) is in tests/backup.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createContext, runInContext } from 'node:vm';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config.mjs';
import { token } from '../server/secrets.mjs';

const origin = 'https://recheck.test';
const password = 'recheck passphrase ' + token().slice(0, 8);
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ql-recheck-'));
  const app = createApp(join(dir, 'ledger.sqlite'), readConfig({DATA_KEY: token(), APP_ORIGIN: origin}));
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
const firstSingle = JSON.parse(readFileSync('banks/sizheng/mao.json', 'utf8')).questions.find(q => q.type === 'single_choice');
const round = index => ({v: 1, items: ['mao:q1', 'mao:q2'], courses: ['mao'], index, answers: {}, drafts: {}, ranges: {single_choice: [0, 2]}, pos: {}, tab: 'single_choice'});

// Group 2: a registration made under an older participation setting never creates a round,
// so answers given while participation was off cannot count after it is turned on again.
test('a registration carrying an old participation version is stale and creates no round', async t => {
  const api = setup(t)();
  await api('register', {username: '版本甲', password});
  await api('rankings/settings', {ack: true});
  const v1 = (await api('rankings/settings')).version;
  const off = await api('rankings/settings', {enabled: false, version: v1});
  const on = await api('rankings/settings', {enabled: true, version: off.version});
  const key = 'mao:' + firstSingle.id;
  const old = await api('rankings/rounds', {nonce: 'pv' + token().slice(0, 12), items: [key], prefVersion: v1});
  assert.equal(old.stale, true);
  assert.equal(old.reason, 'participation_changed');
  assert.equal(old.round ?? null, null);
  assert.equal((await api('rankings/accuracy?bankId=mao')).me.attempts, 0);
  const current = await api('rankings/rounds', {nonce: 'pv' + token().slice(0, 12), items: [key], prefVersion: on.version});
  assert.ok(current.round, 'the current version registers normally');
  assert.equal((await api('rankings/answers', {round: current.round, key, response: firstSingle.answer})).status, 'counted');
});

// Group 4: a full save (clear, import) keeps the server's "round finished" marker, so a page
// position sent before the round ended cannot bring it back afterwards.
test('a full write keeps the finished-round marker; a late page position stays stale', async t => {
  const api = setup(t)();
  const {user} = await api('register', {username: '结束标记', password});
  const now = Date.now();
  let rev = (await api('practice/ops', {uid: user.uid, revision: 0, ops: [{id: 'end-000001', t: now, type: 'round', round: round(0)}]})).revision;
  rev = (await api('practice/ops', {uid: user.uid, revision: rev, ops: [{id: 'end-000002', t: now + 1000, type: 'round', round: null}]})).revision;
  rev = (await api('practice', {uid: user.uid, revision: rev, data: {stats: {}, history: [], notes: {}, daily: {}, round: null}})).revision;
  const late = await api('practice/ops', {uid: user.uid, revision: rev, ops: [{id: 'end-000003', t: now + 500, type: 'round', round: round(1)}]});
  assert.equal(late.results['end-000003'], 'stale');
  assert.equal((await api('practice')).data.round, null);
});

// Group 5: unconfirmed ranking answers are kept with the account copy, so a closed tab or
// another device can still send them; an empty list removes them.
test('pending ranking answers are stored with the practice copy and removed once reported finished', async t => {
  const api = setup(t)();
  const {user} = await api('register', {username: '待交甲', password});
  const list = [{n: 'nonce' + token().slice(0, 10), id: null, pv: 2, closed: false, q: {'mao:q1': 'A'}, fp: {}, res: {}}];
  let rev = (await api('practice/ops', {uid: user.uid, revision: 0, ops: [{id: 'rp-0000001', t: Date.now(), type: 'rank-pending', list}]})).revision;
  assert.deepEqual((await api('practice')).data.rankPending, list);
  rev = (await api('practice', {uid: user.uid, revision: rev, data: {...(await api('practice')).data}})).revision;
  assert.deepEqual((await api('practice')).data.rankPending, list, 'a full write keeps them');
  // Third acceptance round: lists are merged per round, so an empty list no longer clears
  // another device's entries; a page reports the rounds it finished instead.
  rev = (await api('practice/ops', {uid: user.uid, revision: rev, ops: [{id: 'rp-0000002', t: Date.now(), type: 'rank-pending', list: []}]})).revision;
  assert.deepEqual((await api('practice')).data.rankPending, list, 'an empty list from another page keeps them');
  await api('practice/ops', {uid: user.uid, revision: rev, ops: [{id: 'rp-0000003', t: Date.now(), type: 'rank-pending', list: [], drop: [list[0].n]}]});
  assert.equal((await api('practice')).data.rankPending, undefined);
});

/* ---- page-side store and sync, in a vm ---- */
const memory = () => { const m = new Map(); return {getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k)}; };
function pageEnv(extra = {}, files = ['js/types.js', 'js/validation.js', 'js/store.js', 'js/sync.js']) {
  const env = createContext({setTimeout, clearTimeout, TextEncoder, document: {getElementById: () => null}, addEventListener() {}, location: {protocol: 'file:'}, console, ...extra});
  env.window = env;
  for (const path of files) runInContext(readFileSync(path, 'utf8'), env, {filename: path});
  return env.QL;
}
const entry = i => ({t: 1797206400000 + i, k: 'mao:q' + (i % 50), c: 'mao', id: 'q' + (i % 50), ty: 'single_choice', ua: 'A', ca: 'A', ok: true});
const backup = data => ({app: 'quiz-ledger', version: 1, data: {stats: {}, history: [], notes: {}, daily: {}, round: null, ...data}});

test('a backup whose preferences are damaged is refused before anything changes', () => {
  const store = pageEnv({localStorage: memory()}, ['js/types.js', 'js/validation.js', 'js/store.js']).store;
  for (const prefs of [{selected: 'mao'}, {selected: [1]}, {semester: 3}, {lang: 'fr'}, 'not an object']) {
    const pf = store.preflight(backup({prefs}));
    assert.ok([...pf.errors].includes('prefs'), JSON.stringify(prefs));
    assert.ok(pf.problem);
  }
  assert.deepEqual([...store.preflight(backup({prefs: {selected: ['mao'], lang: 'zh'}})).errors], []);
});

test('a guest import that runs out of space mid-way leaves all 20 records and statistics', () => {
  // A browser quota: writes fail once the stored total would pass the limit; removals free space.
  const m = new Map(); let cap = Infinity;
  const size = () => [...m].reduce((n, [k, v]) => n + k.length + v.length, 0);
  const storage = {getItem: k => m.get(k) ?? null, removeItem: k => m.delete(k),
    setItem: (k, v) => { const old = m.get(k); m.delete(k); if (size() + k.length + v.length > cap) { if (old !== undefined) m.set(k, old); throw Error('quota'); } m.set(k, v); }};
  const store = pageEnv({localStorage: storage}, ['js/types.js', 'js/validation.js', 'js/store.js']).store;
  const history = Array.from({length: 20}, (_, i) => entry(i));
  const stats = Object.fromEntries(history.map(e => [e.k, {a: 1, c: 1, oc: {A: 1}}]));
  assert.equal(store.importAll(backup({history, stats})), true);
  const before = {history: m.get('quiz-ledger.history.v1'), stats: m.get('quiz-ledger.stats.v1')};
  assert.ok(before.history && before.stats);
  cap = size() + 200;
  // The new backup's statistics and history are small; its notes take the space the old history
  // freed, and its daily totals no longer fit. Putting the old history back needs that space.
  const freed = before.history.length - JSON.stringify([entry(99)]).length;
  store.importAll(backup({history: [entry(99)], stats: {'mao:q49': {a: 1, c: 1, oc: {A: 1}}}, notes: {'mao:q1': 'x'.repeat(freed - 40)}, daily: {'2026-11-01': {mao: 'y'.repeat(2000)}}}));
  assert.equal(store.importStored, false);
  assert.equal(m.get('quiz-ledger.history.v1'), before.history, 'a reload still has the 20 records');
  assert.equal(m.get('quiz-ledger.stats.v1'), before.stats, 'and the matching statistics');
  assert.equal(store.importRolledBack, true);
});

function cloud(t) {
  const api = setup(t)();
  return api;
}
test('a refused import whose cloud copy cannot be read back says "not restored" until it is', async t => {
  const api = cloud(t);
  const user = (await api('register', {username: '未恢复甲', password})).user;
  const QL = pageEnv();
  let readFails = false;
  const sync = QL.cloudPractice(async (path, body) => {
    if (readFails && !body) throw Object.assign(Error('offline'), {});
    const v = await api(path, body, body && !body.ops && path === 'practice' && body.data.stats['mao:q9'] ? 400 : 200);
    if (v.error) throw Object.assign(Error(v.error), {status: 400});
    return v;
  }, user.uid, () => {}, zh => zh);
  await sync.start();
  QL.store.setNote('mao:q1', '云端笔记');
  assert.equal(await sync.flush(), true);
  QL.store.importAll(backup({stats: {'mao:q9': {a: 1, c: 2, oc: {}}}, notes: {'mao:q1': '被拒绝的笔记'}}));
  assert.equal(await sync.flush(), false);
  readFails = true;
  assert.equal(await sync.discard(), false);
  assert.match(sync.status(), /^未恢复/, 'never "synced" while the refused content is on the page');
  assert.equal(await sync.flush(), true);
  assert.match(sync.status(), /^未恢复/, 'a plain sync does not hide it');
  readFails = false;
  await sync.retry(async () => true);
  assert.equal(sync.status(), '已同步');
  assert.equal(QL.store.note('mao:q1'), '云端笔记');
  sync.stop();
});

test('clearing while an import is still being sent keeps the clear, on the page and in the cloud', async t => {
  const api = cloud(t);
  const user = (await api('register', {username: '清空甲', password})).user;
  const QL = pageEnv();
  let hold = null;
  const sync = QL.cloudPractice(async (path, body) => {
    if (hold && body && !body.ops) { const h = hold; hold = null; await h; }
    return api(path, body);
  }, user.uid, () => {}, zh => zh);
  await sync.start();
  let open; hold = new Promise(r => { open = r; });
  QL.store.importAll(backup({notes: {'mao:q1': '导入的笔记'}, history: [entry(1)]}));
  const sending = sync.flush();
  await new Promise(r => setTimeout(r, 20));
  QL.store.clearAll();
  open();
  await sending;
  await sync.flush();
  const {data} = await api('practice');
  assert.equal(data.notes['mao:q1'], undefined, 'the cloud keeps the later clear');
  assert.equal(data.history.length, 0);
  assert.equal(QL.store.note('mao:q1'), '');
  sync.stop();
});

test('a manual sync during a Retry-After wait sends nothing until the wait is over', async t => {
  const api = cloud(t);
  const user = (await api('register', {username: '等待甲', password})).user;
  const QL = pageEnv();
  const sent = [];
  let limited = true;
  const sync = QL.cloudPractice(async (path, body) => {
    if (body) sent.push(Date.now());
    if (body && limited) { limited = false; throw Object.assign(Error('请求过多'), {status: 429, retryAfter: 2}); }
    return api(path, body);
  }, user.uid, () => {}, zh => zh);
  await sync.start();
  QL.store.setNote('mao:q1', 'one');
  await sync.flush();
  assert.equal(sent.length, 1);
  await sync.flush(); await sync.flush();
  await sync.retry(async () => true);
  assert.equal(sent.length, 1, 'manual sync and retry respect Retry-After');
  await new Promise(r => setTimeout(r, 2300));
  assert.equal(sent.length, 2, 'sent once the wait is over');
  assert.equal((await api('practice')).data.notes['mao:q1'], 'one');
  sync.stop();
});

// Group 4: a draft written before the question's answer changed is not graded with the new
// answer: it is kept as written, ungraded and out of personal statistics.
test('drafts written before an answer change are kept ungraded at hand-in', async () => {
  const catalog = JSON.parse(readFileSync('banks/catalog.json', 'utf8'));
  const courses = catalog.semesters.flatMap(s => s.courses);
  const bundle = {'catalog.json': catalog};
  for (const {bank} of courses) bundle[bank] = JSON.parse(readFileSync('banks/' + bank, 'utf8'));
  const QL = pageEnv({QL_BUNDLE: bundle, localStorage: memory()}, ['js/types.js', 'js/validation.js', 'js/store.js', 'js/bank.js', 'js/quiz.js']);
  await QL.catalog.init();
  await QL.catalog.loadMany(courses.map(c => c.id));
  const r = QL.quiz.start({courses: ['mao'], order: 'seq', limit: 2, types: ['single_choice']});
  const [k0, k1] = r.items;
  const q0 = QL.catalog.question(k0), q1 = QL.catalog.question(k1);
  QL.quiz.setDraft(k0, [q0.answer]);
  QL.quiz.setDraft(k1, [q1.answer]);
  const was = q0.answer;
  q0.answer = q0.options.map(o => o.label ?? o).find(l => l !== was);   // v2 changes the answer
  QL.quiz.restore();
  assert.equal(QL.quiz.change(k0), 'answer');
  const stale = QL.quiz.staleDrafts?.();
  QL.quiz.submitDrafts();
  const a0 = QL.quiz.state(k0), a1 = QL.quiz.state(k1);
  assert.equal(a0.ok, null, 'not marked wrong with the new answer');
  assert.equal(a0.versionChanged, true);
  assert.deepEqual([...a0.picks], [was]);
  assert.equal(a1.ok, true);
  assert.equal(JSON.stringify(stale), JSON.stringify([k0]), 'the page can warn before hand-in');
  assert.equal(JSON.stringify(QL.store.history().map(e => e.k)), JSON.stringify([k1]), 'only the unchanged question enters personal records');
});
