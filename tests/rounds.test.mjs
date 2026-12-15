// Item 16: rounds remember what each question looked like when they began.
// Spacing-only edits are ignored; changed wording, changed answers and removed
// questions are told apart; earlier answers are never graded again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

async function browser() {
  const catalog = JSON.parse(readFileSync('banks/catalog.json', 'utf8'));
  const courses = catalog.semesters.flatMap(s => s.courses);
  const bundle = {'catalog.json': catalog};
  for (const {bank} of courses) bundle[bank] = JSON.parse(readFileSync('banks/' + bank, 'utf8'));
  const values = new Map();
  const env = createContext({QL_BUNDLE: bundle, location: {protocol: 'file:'}, document: {getElementById: () => null},
    localStorage: {getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k)}});
  env.window = env;
  for (const path of ['js/types.js', 'js/validation.js', 'js/store.js', 'js/bank.js', 'js/quiz.js']) runInContext(readFileSync(path, 'utf8'), env, {filename: path});
  await env.QL.catalog.init();
  await env.QL.catalog.loadMany(courses.map(c => c.id));
  return env.QL;
}

test('a resumed round tells spacing, wording, answer and removal changes apart and keeps earlier results', async () => {
  const QL = await browser();
  const {quiz, catalog} = QL;
  const round = quiz.start({courses: ['mao'], order: 'seq', limit: 6, types: ['single_choice']});
  assert.ok(round && round.items.length === 6);
  assert.equal(round.v, 1, 'old readers still recognise the round');
  assert.equal(Object.keys(round.marks).length, 6);
  const [k0, k1, k2, k3, k4] = round.items;
  const q0 = catalog.question(k0);
  // Answer the first question wrongly so its original correct answer is shown later.
  const wrong = q0.options.find(o => o.label !== q0.answer).label;
  const g = quiz.answer(wrong);
  assert.equal(g.ok, false);
  const original = quiz.answerText(q0);

  // Edits published while the round was paused.
  q0.answer = wrong;                                    // answer changed after it was answered
  catalog.question(k1).question = '  ' + catalog.question(k1).question.replace(/ /g, '   ') + '\n'; // spacing only
  catalog.question(k2).question += '（修订）';           // wording changed
  const q3 = catalog.question(k3);
  q3.answer = q3.options.find(o => o.label !== q3.answer).label; // answer changed, not yet answered
  delete catalog.banks.mao.byId[k4.split(':')[1]];      // removed

  const resumed = quiz.restore();
  assert.equal(resumed.dropped, 1);
  assert.equal(resumed.items.length, 5);
  assert.equal(quiz.change(k0), 'answer');
  assert.equal(quiz.change(k1), null, 'spacing-only edits are not a change');
  assert.equal(quiz.change(k2), 'text');
  assert.equal(quiz.change(k3), 'answer');
  // The earlier result stays as it was graded, with the answer shown at the time.
  assert.equal(quiz.state(k0).ok, false);
  assert.equal(quiz.state(k0).ca, original);
  assert.equal(QL.store.stat(k0).c, 0, 'no regrading of personal statistics');
});

test('rounds saved before version marks still resume, and two courses with the same question id stay apart', async () => {
  const QL = await browser();
  const {quiz, store} = QL;
  const round = quiz.start({courses: ['statx303-2026s2', 'ao-2026s2'], order: 'seq', limit: 0, types: ['true_false']});
  const legacy = JSON.parse(JSON.stringify(round));
  delete legacy.marks; delete legacy.bv;
  store.setRound(legacy);
  const resumed = quiz.restore();
  assert.ok(resumed);
  assert.equal(Object.keys(resumed.changes).length, 0);
  assert.ok(resumed.items.includes('statx303-2026s2:TF01') && resumed.items.includes('ao-2026s2:TF01'));
  assert.equal(new Set(resumed.items).size, resumed.items.length);
  for (const k of resumed.items) assert.equal(QL.catalog.question(k).key, k);
  // Answering TF01 in one course leaves the other course's TF01 untouched.
  quiz.go(resumed.items.indexOf('statx303-2026s2:TF01'));
  quiz.answer(quiz.current().answer);
  assert.equal(quiz.state('ao-2026s2:TF01'), null);
  assert.equal(store.stat('ao-2026s2:TF01'), null);
});

test('difficulty filter has an explicit "unrated" choice that keeps the original unrated state', async () => {
  const QL = await browser();
  const {quiz} = QL;
  assert.equal(quiz.pool({courses: ['mao'], difficulty: [1, 2, 3]}).length, 0, 'unrated questions are left out when only levels are picked');
  assert.equal(quiz.pool({courses: ['mao'], difficulty: [0]}).length, 245);
  assert.equal(quiz.pool({courses: ['ao-2026s2'], difficulty: [0]}).length, 0);
  assert.equal(quiz.pool({courses: ['mao', 'ao-2026s2'], difficulty: null}).length, 395);
  assert.ok(quiz.pool({courses: ['mao']}).every(q => !q.difficulty), 'unrated stays unrated');
});

test('topic review needs enough evidence, and counts a repeated submit once', async () => {
  const QL = await browser();
  const {quiz, catalog, store} = QL;
  const qs = catalog.banks['statx303-2026s2'].questions.filter(q => q.type === 'single_choice' || q.type === 'true_false');
  const bad = q => q.type === 'true_false' ? !q.answer : q.options.find(o => o.label !== q.answer).label;
  const counts = {};
  qs.forEach(q => { counts[q.topic] = (counts[q.topic] || 0) + 1; });
  const topic = Object.keys(counts).find(k => counts[k] >= 4);
  const same = qs.filter(q => q.topic === topic);
  // One wrong answer is not a weakness.
  quiz.start({courses: ['statx303-2026s2'], keys: [same[0].key], order: 'seq', limit: 0});
  const wrongPick = bad(same[0]);
  quiz.answer(wrongPick);
  assert.equal(quiz.answer(wrongPick), null, 'a second submit of the same question in a round is ignored');
  let tp = quiz.insights(['statx303-2026s2']).find(x => x.name === topic);
  assert.equal(tp.attempts, 1);
  assert.equal(tp.status, 'few');
  // Two more recent mistakes in the same topic make it weak, and unseen questions are suggested first.
  for (const q of same.slice(1, 3)) {
    quiz.start({courses: ['statx303-2026s2'], keys: [q.key], order: 'seq', limit: 0});
    quiz.answer(bad(q));
  }
  tp = quiz.insights(['statx303-2026s2']).find(x => x.name === topic);
  assert.equal(tp.status, 'weak', JSON.stringify({n: same.length, a: tp.attempts, c: tp.correct, r: tp.recentWrong}));
  assert.equal(tp.recentWrong, 3);
  assert.ok(tp.suggest.length > 0 && tp.suggest.every(k => !store.stat(k)), 'unseen questions of the weak topic come first');
  // The old 30 % wrong list is unchanged.
  assert.ok(same.slice(0, 3).every(q => store.isWrong(store.stat(q.key))));
});

// Acceptance rework (blockers 13/16/19).
test('a round whose only question is missing is kept, not erased', async () => {
  const QL = await browser();
  const {quiz, catalog, store} = QL;
  quiz.start({courses: ['mao'], order: 'seq', limit: 1, types: ['single_choice']});
  const key = quiz.round.items[0];
  const id = key.split(':')[1];
  const saved = catalog.banks.mao.byId[id];
  delete catalog.banks.mao.byId[id];
  assert.equal(quiz.restore(), null);
  assert.ok(store.round(), 'the stored round survives');
  assert.deepEqual([...store.round().items], [key]);
  assert.equal(quiz.orphan.items[0], key);
  catalog.banks.mao.byId[id] = saved;
  assert.equal(quiz.restore().items[0], key, 'it resumes once the question is back');
  assert.equal(quiz.orphan, null);
});

test('practising a search result asks before replacing a round with drafts', async () => {
  const QL = await browser();
  const {quiz, store} = QL;
  const env = QL;
  // Load search on top of the same page.
  const ctx = (await import('node:vm'));
  const round = quiz.start({courses: ['mao'], order: 'seq', limit: 3, types: ['single_choice']});
  quiz.setDraft(quiz.current().key, ['A']);
  const asked = [];
  env.app = {startRound: opts => asked.push(opts)};
  const actions = {};
  const sandbox = {QL: env, window: {QL: env}, document: {addEventListener() {}}, location: {hash: ''}};
  sandbox.window.document = sandbox.document; sandbox.window.location = sandbox.location;
  const context = ctx.createContext(sandbox);
  ctx.runInContext('var window = this.window;', context);
  ctx.runInContext(readFileSync('js/search.js', 'utf8'), ctx.createContext({...sandbox, window: sandbox.window}), {filename: 'js/search.js'});
  env.search.wire(actions);
  actions['search-practice']('mao:' + QL.catalog.banks.mao.questions[5].id);
  assert.equal(asked.length, 1, 'goes through the shared start guard');
  assert.deepEqual([...asked[0].keys], ['mao:' + QL.catalog.banks.mao.questions[5].id]);
  assert.equal(store.round().items.length, 3, 'nothing replaced before the learner confirms');
  assert.equal(Object.keys(store.round().drafts).length, 1);
  delete env.app;
  actions['search-practice']('mao:' + QL.catalog.banks.mao.questions[6].id);
  assert.equal(store.round().items.length, 3, 'without the page guard it still refuses to drop drafts');
  assert.equal(round, quiz.round);
});
