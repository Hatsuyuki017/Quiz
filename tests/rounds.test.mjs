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
  for (const path of ['js/store.js', 'js/bank.js', 'js/quiz.js']) runInContext(readFileSync(path, 'utf8'), env, {filename: path});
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
