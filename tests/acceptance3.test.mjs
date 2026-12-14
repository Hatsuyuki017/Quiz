// Regression tests for the third independent acceptance (Quiz-PR6-Acceptance.md). Each test
// failed on b5c2684 and passes after the fix. Page flows: tests/acceptance3-ui.mjs; recovery:
// the last test in tests/backup.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createContext, runInContext } from 'node:vm';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config.mjs';
import { token } from '../server/secrets.mjs';

const origin = 'https://acceptance3.test';
const password = 'acceptance three ' + token().slice(0, 8);
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ql-acc3-'));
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
const singles = JSON.parse(readFileSync('banks/sizheng/mao.json', 'utf8')).questions.filter(q => q.type === 'single_choice');
const nonce = () => 'n' + token().slice(0, 14);

/* ---- group 2: one ranking round per practice round; no backfill from a time away ---- */

test('a practice round keeps one ranking round whatever nonce a page sends', async t => {
  const api = setup(t)();
  await api('register', {username: '同轮甲', password});
  await api('rankings/settings', {ack: true});
  const q = singles[0], key = 'mao:' + q.id, started = Date.now() - 5000;
  const first = await api('rankings/rounds', {nonce: nonce(), items: [key], started});
  assert.equal((await api('rankings/answers', {round: first.round, key, response: q.answer})).status, 'counted');
  // Another page (a toggle, an import, a lost nonce) registers the same practice round again.
  const again = await api('rankings/rounds', {nonce: nonce(), items: [key], started});
  assert.equal(again.round, first.round, 'the same ranking round, not a new one');
  assert.equal((await api('rankings/answers', {round: again.round, key, response: q.answer})).status, 'duplicate');
  assert.equal((await api('rankings/accuracy?bankId=mao')).me.attempts, 1);
  // A round the learner starts counts again.
  const next = await api('rankings/rounds', {nonce: nonce(), items: [key], started: started + 60000});
  assert.notEqual(next.round, first.round);
  assert.equal((await api('rankings/answers', {round: next.round, key, response: q.answer})).status, 'counted');
  assert.equal((await api('rankings/accuracy?bankId=mao')).me.attempts, 2);
});

// Found by the pack's two-rounds case under load: two devices started their own rounds in the
// same millisecond and the second was folded into the first. The round's own identity keeps
// them apart; the same identity from another page still joins the same ranking round.
test('two rounds begun in the same millisecond on two devices stay two ranking rounds', async t => {
  const api = setup(t)();
  await api('register', {username: '同毫秒甲', password});
  await api('rankings/settings', {ack: true});
  const q = singles[3], key = 'mao:' + q.id, started = Date.now() - 5000;
  const a = await api('rankings/rounds', {nonce: nonce(), items: [key], started, practice: 'pa' + token().slice(0, 14)});
  const pb = 'pb' + token().slice(0, 14);
  const b = await api('rankings/rounds', {nonce: nonce(), items: [key], started, practice: pb});
  assert.notEqual(b.round, a.round, 'a different practice round started at the same time');
  assert.equal((await api('rankings/answers', {round: a.round, key, response: q.answer})).status, 'counted');
  assert.equal((await api('rankings/answers', {round: b.round, key, response: q.answer})).status, 'counted');
  const resumed = await api('rankings/rounds', {nonce: nonce(), items: [key], started, practice: pb});
  assert.equal(resumed.round, b.round, 'the same practice round from another page');
  assert.equal((await api('rankings/answers', {round: resumed.round, key, response: q.answer})).status, 'duplicate');
  assert.equal((await api('rankings/accuracy?bankId=mao')).me.attempts, 2);
  await api('rankings/rounds', {nonce: nonce(), items: [key], practice: pb}, 400);   // an identity needs its start time
});

test('after leaving and rejoining, the same practice round never counts again', async t => {
  const api = setup(t)();
  await api('register', {username: '同轮乙', password});
  await api('rankings/settings', {ack: true});
  const q = singles[1], key = 'mao:' + q.id, started = Date.now() - 5000;
  const first = await api('rankings/rounds', {nonce: nonce(), items: [key], started});
  await api('rankings/answers', {round: first.round, key, response: q.answer});
  await api('rankings/rounds/' + first.round + '/finish', {});
  const v = (await api('rankings/settings')).version;
  const off = await api('rankings/settings', {enabled: false, version: v});
  const on = await api('rankings/settings', {enabled: true, version: off.version});
  const again = await api('rankings/rounds', {nonce: nonce(), items: [key], started, prefVersion: on.version});
  assert.equal(again.stale, true);
  assert.equal(again.round, first.round);
  assert.equal((await api('rankings/answers', {round: again.round, key, response: q.answer})).status, 'duplicate');
  assert.equal((await api('rankings/accuracy?bankId=mao')).me.attempts, 1, 'still 1/1');
});

test('a page that never read its setting cannot backfill a round begun before a change', async t => {
  const api = setup(t)();
  await api('register', {username: '无版本甲', password});
  await api('rankings/settings', {ack: true});
  const started = Date.now() - 1000;                         // began while taking part, setting unread
  await new Promise(r => setTimeout(r, 5));
  const v = (await api('rankings/settings')).version;
  const off = await api('rankings/settings', {enabled: false, version: v});
  await api('rankings/settings', {enabled: true, version: off.version});
  const q = singles[2], key = 'mao:' + q.id;
  const late = await api('rankings/rounds', {nonce: nonce(), items: [key], started});   // no prefVersion
  assert.equal(late.stale, true);
  assert.equal(late.reason, 'participation_changed');
  assert.equal(late.round ?? null, null);
  assert.equal((await api('rankings/accuracy?bankId=mao')).me.attempts, 0, 'stays 0/0');
  // Fifth acceptance round (latency-control): once participation has ever changed, a new round
  // must carry the current prefVersion (a round without one is refused as participation_changed).
  const on = await api('rankings/settings');
  const fresh = await api('rankings/rounds', {nonce: nonce(), items: [key], started: Date.now(), prefVersion: on.version});
  assert.equal((await api('rankings/answers', {round: fresh.round, key, response: q.answer})).status, 'counted');
});

/* ---- group 3: unconfirmed answers from two devices are merged per round ---- */

test('two devices keep each other\'s unconfirmed rounds; finished rounds are dropped', async t => {
  const api = setup(t)();
  const {user} = await api('register', {username: '两端待发', password});
  const entry = (n, k) => ({n, id: null, pv: 0, s: Date.now(), closed: true, q: {[k]: 'A'}, fp: {}, res: {}});
  const a = entry('device-a-' + token().slice(0, 8), 'mao:q1'), b = entry('device-b-' + token().slice(0, 8), 'mao:q2');
  let rev = (await api('practice/ops', {uid: user.uid, revision: 0, ops: [{id: 'two-000001', t: Date.now(), type: 'rank-pending', list: [a]}]})).revision;
  rev = (await api('practice/ops', {uid: user.uid, revision: rev, ops: [{id: 'two-000002', t: Date.now(), type: 'rank-pending', list: [b]}]})).revision;
  assert.deepEqual((await api('practice')).data.rankPending.map(x => x.n).sort(), [a.n, b.n].sort(), 'B does not erase A');
  const data = (await api('practice')).data;
  rev = (await api('practice', {uid: user.uid, revision: rev, data: {...data, rankPending: [b]}})).revision;
  assert.equal((await api('practice')).data.rankPending.length, 2, 'a full save from B keeps A too');
  await api('practice/ops', {uid: user.uid, revision: rev, ops: [{id: 'two-000003', t: Date.now(), type: 'rank-pending', list: [], drop: [a.n]}]});
  assert.deepEqual((await api('practice')).data.rankPending.map(x => x.n), [b.n]);
});

/* ---- group 4: imports, late writes and changed questions ---- */

test('a round position composed before another page replaced everything cannot bring the old round back', async t => {
  const api = setup(t)();
  const {user} = await api('register', {username: '迟到翻页', password});
  const round = (drafts, extra = {}) => ({v: 1, items: ['mao:q1', 'mao:q2'], courses: ['mao'], index: 0, answers: {}, drafts, ranges: {single_choice: [0, 2]}, pos: {}, tab: 'single_choice', ...extra});
  const now = Date.now();
  const rev = (await api('practice/ops', {uid: user.uid, revision: 0, ops: [{id: 'late-a00001', t: now, type: 'round', round: round({})}]})).revision;
  // Tab B imports (a full replacement) while tab A's draft update is still on its way.
  const imported = round({}, {rk: {off: true, imported: true, res: {}}});
  await api('practice', {uid: user.uid, revision: rev, data: {stats: {}, history: [], notes: {}, daily: {}, round: imported}});
  const late = await api('practice/ops', {uid: user.uid, revision: rev, ops: [{id: 'late-a00002', t: now + 50, type: 'round', round: round({'mao:q1': ['A']})}]});
  assert.equal(late.results['late-a00002'], 'stale');
  const {data} = await api('practice');
  assert.equal(data.round.rk.imported, true);
  assert.deepEqual(data.round.drafts, {});
  assert.equal('replacedRev' in data, false, 'server bookkeeping is not sent to pages');
});

const memory = () => { const m = new Map(); return {getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k)}; };
function pageEnv(extra = {}, files = ['js/types.js', 'js/validation.js', 'js/store.js', 'js/sync.js']) {
  const env = createContext({setTimeout, clearTimeout, TextEncoder, document: {getElementById: () => null}, addEventListener() {}, location: {protocol: 'file:'}, console, ...extra});
  env.window = env;
  for (const path of files) runInContext(readFileSync(path, 'utf8'), env, {filename: path});
  return env.QL;
}
const entry = i => ({t: 1797206400000 + i, k: 'mao:q' + (i % 50), c: 'mao', id: 'q' + (i % 50), ty: 'single_choice', ua: 'A', ca: 'A', ok: true});
const backup = data => ({app: 'quiz-ledger', version: 1, data: {stats: {}, history: [], notes: {}, daily: {}, round: null, ...data}});

test('a guest import rolled back for lack of space also puts the page memory back', () => {
  const m = new Map(); let cap = Infinity;
  const size = () => [...m].reduce((n, [k, v]) => n + k.length + v.length, 0);
  const storage = {getItem: k => m.get(k) ?? null, removeItem: k => m.delete(k),
    setItem: (k, v) => { const old = m.get(k); m.delete(k); if (size() + k.length + v.length > cap) { if (old !== undefined) m.set(k, old); throw Error('quota'); } m.set(k, v); }};
  const store = pageEnv({localStorage: storage}, ['js/types.js', 'js/validation.js', 'js/store.js']).store;
  const history = Array.from({length: 20}, (_, i) => entry(i));
  store.importAll(backup({history, stats: Object.fromEntries(history.map(e => [e.k, {a: 1, c: 1, oc: {A: 1}}]))}));
  cap = size() + 200;
  store.importAll(backup({history: [entry(99)], notes: {'mao:q1': 'x'.repeat(4000)}}));
  assert.equal(store.importStored, false);
  assert.equal(store.history().length, 20, 'the page shows the original 20 records, not the import');
  assert.equal(Object.keys(store.stats()).length, 20);
  cap = Infinity;
  store.record({key: 'mao:q20', bank: 'mao', id: 'q20', type: 'single_choice'}, 'A', 'A', true, ['A']);
  assert.equal(store.history().length, 21, 'one more answer makes 21');
  assert.equal(JSON.parse(m.get('quiz-ledger.history.v1')).length, 21, 'and so does a reload');
});

test('damaged nested practice settings are refused before anything is replaced', () => {
  const store = pageEnv({localStorage: memory()}, ['js/types.js', 'js/validation.js', 'js/store.js']).store;
  for (const setup of [{types: {}}, {types: 'single_choice'}, {units: {mao: 'u1'}}, {difficulty: ['x']}, {tags: 3}, {limit: -1}, {scope: 1}]) {
    const pf = store.preflight(backup({prefs: {setup}}));
    assert.ok([...pf.errors].includes('prefs'), JSON.stringify(setup));
  }
  assert.deepEqual([...store.preflight(backup({prefs: {setup: {scope: 'all', types: null, units: {}, difficulty: [0, 1], tags: null, order: 'seq', limit: 0}}})).errors], []);
});

async function signedIn(t, name) {
  const api = setup(t)();
  const user = (await api('register', {username: name, password})).user;
  return {api, user};
}
test('a refused import puts the cloud templates back as well', async t => {
  const {api, user} = await signedIn(t, '模板甲');
  const template = {schema: 'quiz-ledger/template@1', name: '测试模板', defaults: {id: 'Q1', unit: 'U1', type: 'true_false', question: '模板题干', answer: false}, required: []};
  await api('question-templates', {uid: user.uid, revision: 0, data: [template]});
  const QL = pageEnv();
  // The practice store refuses this import as too large (413), as in the report.
  const sync = QL.cloudPractice(async (path, body) => {
    if (body && !body.ops && path === 'practice' && body.data.stats['mao:q9']) throw Object.assign(Error('记录过大'), {status: 413});
    return api(path, body);
  }, user.uid, () => {}, zh => zh);
  await sync.start();
  assert.equal(QL.store.pref('questionTemplates', []).length, 1);
  // A backup with an empty template list.
  QL.store.importAll({app: 'quiz-ledger', version: 1, data: {stats: {'mao:q9': {a: 1, c: 1, oc: {A: 1}}}, history: [], notes: {}, daily: {}, round: null, prefs: {questionTemplates: []}}});
  await sync.flush();
  assert.equal(sync.blocked(), true);
  assert.equal((await api('question-templates')).data.length, 1, 'the cloud templates were not replaced by the refused import');
  await sync.discard();
  assert.equal(QL.store.pref('questionTemplates', []).length, 1, 'and the page has them back');
  assert.equal(QL.store.pref('questionTemplates', [])[0].name, '测试模板');
  sync.stop();
});

test('an import refused after the learner already cleared keeps the clear', async t => {
  const {api, user} = await signedIn(t, '清空乙');
  const QL = pageEnv();
  let hold = null;
  const sync = QL.cloudPractice(async (path, body) => {
    // The import's full write is held, then refused as too large (413) without being stored.
    if (hold && body && !body.ops && path === 'practice') { const h = hold; hold = null; await h; throw Object.assign(Error('记录过大'), {status: 413}); }
    return api(path, body);
  }, user.uid, () => {}, zh => zh);
  await sync.start();
  QL.store.setNote('mao:q1', 'old note');
  await sync.flush();
  let open; hold = new Promise(r => { open = r; });
  QL.store.importAll(backup({notes: {'mao:q1': 'proposed note'}}));
  const sending = sync.flush();
  await new Promise(r => setTimeout(r, 20));
  QL.store.clearAll();
  open();
  await sending; await sync.flush();
  assert.equal(sync.blocked(), false, 'the refused import was superseded, nothing to undo');
  assert.equal((await api('practice')).data.notes['mao:q1'], undefined, 'the cloud keeps the clear');
  assert.equal(QL.store.note('mao:q1'), '');
  sync.stop();
});

async function quizPage() {
  const catalog = JSON.parse(readFileSync('banks/catalog.json', 'utf8'));
  const courses = catalog.semesters.flatMap(s => s.courses);
  const bundle = {'catalog.json': catalog};
  for (const {bank} of courses) bundle[bank] = JSON.parse(readFileSync('banks/' + bank, 'utf8'));
  const QL = pageEnv({QL_BUNDLE: bundle, localStorage: memory()}, ['js/types.js', 'js/validation.js', 'js/store.js', 'js/bank.js', 'js/quiz.js']);
  await QL.catalog.init();
  await QL.catalog.loadMany(courses.map(c => c.id));
  return QL;
}
const flip = q => q.options.map(o => o.label ?? o).find(l => l !== q.answer);

test('after an answer change, a draft written for the new version is graded with it', async () => {
  const QL = await quizPage();
  const r = QL.quiz.start({courses: ['mao'], order: 'seq', limit: 2, types: ['single_choice']});
  const [k0, k1] = r.items, q0 = QL.catalog.question(k0), q1 = QL.catalog.question(k1);
  q0.answer = flip(q0); q1.answer = flip(q1);               // v2 changes both answers
  QL.quiz.restore();
  QL.quiz.setDraft(k0, [q0.answer]);                         // first pick after v2 was shown
  QL.quiz.setDraft(k1, [flip(q1)]);                          // a wrong pick on v2
  assert.equal(JSON.stringify(QL.quiz.staleDrafts()), '[]');
  QL.quiz.submitDrafts();
  assert.equal(QL.quiz.state(k0).ok, true);
  assert.equal(QL.quiz.state(k1).ok, false);
  assert.equal(QL.store.history().length, 2);
});

test('an old draft handed in alone follows the same rule as the whole round, and stays findable', async () => {
  const QL = await quizPage();
  const r = QL.quiz.start({courses: ['mao'], order: 'seq', limit: 1, types: ['single_choice']});
  const [k0] = r.items, q0 = QL.catalog.question(k0), was = q0.answer;
  QL.quiz.setDraft(k0, [was]);
  q0.answer = flip(q0);
  QL.quiz.restore();
  const a = QL.quiz.answer(QL.quiz.response(q0, [was]));     // single submit of the unchanged draft
  assert.equal(a.ok, null, 'not marked wrong with the new key');
  assert.equal(a.versionChanged, true);
  assert.equal(QL.store.history().length, 0);
  // Contract change in the fourth acceptance round (version-longnote): the original answer used
  // to be appended to the note, which a note near its 20,000-character limit could refuse. It is
  // now kept in the question's own "earlier-version answers" record, and the note is left alone.
  const kept = QL.store.unscored(k0);
  assert.equal(kept.length, 1);
  assert.match(kept[0].ua, new RegExp(was), 'the original answer is kept, ungraded, with the question');
  assert.equal(QL.store.note(k0), '', 'and the note is not changed');
});
