// Item 19 and 20: in-browser question search over the real built-in banks,
// with the task-book examples and a fixed evaluation set (tests/search/queries.json).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

function load() {
  const env = createContext({});
  env.window = env;
  runInContext(readFileSync('js/search.js', 'utf8'), env, {filename: 'js/search.js'});
  const catalog = JSON.parse(readFileSync('banks/catalog.json', 'utf8'));
  const banks = catalog.semesters.flatMap(s => s.courses).map(c => ({...JSON.parse(readFileSync('banks/' + c.bank, 'utf8')), id: c.id}));
  const inner = env.QL.search;
  // Results come from another realm; copy them so deepEqual compares plain values.
  const search = {query: (...a) => JSON.parse(JSON.stringify(inner.query(...a)))};
  return {search, docs: inner.build(banks), banks};
}

test('task-book examples: course code, an id in several courses, and an English phrase', () => {
  const {search, docs} = load();
  const statx = search.query(docs, 'STATX 303', 500);
  assert.ok(statx.length > 10 && statx.every(r => r.bank === 'statx303-2026s2'), 'the course code narrows to that course');
  const tf01 = search.query(docs, 'TF01');
  assert.deepEqual(tf01.slice(0, 2).map(r => r.key).sort(), ['ao-2026s2:TF01', 'statx303-2026s2:TF01']);
  assert.deepEqual(search.query(docs, 'statx303 tf01').map(r => r.key).slice(0, 1), ['statx303-2026s2:TF01']);
  const phrase = search.query(docs, 'transition matrix');
  assert.ok(phrase.slice(0, 5).some(r => r.key === 'statx303-2026s2:TF01'), 'in the top five');
});

test('Chinese, full-width, typos, formulas, empty and no-result queries; answers never appear', () => {
  const {search, docs, banks} = load();
  assert.deepEqual(search.query(docs, '   '), []);
  assert.deepEqual(search.query(docs, 'zzzz qqqq 不存在的词语'), []);
  assert.deepEqual(search.query(docs, 'ＴＦ０１').slice(0, 2).map(r => r.id), ['TF01', 'TF01'], 'full-width input');
  const zh = search.query(docs, '转移矩阵');
  assert.ok(zh.some(r => r.bank === 'statx303-2026s2'), 'alias reaches the English course');
  assert.ok(search.query(docs, 'transiton').length > 0, 'one-letter typo in a long word');
  const formula = search.query(docs, '$P$');
  assert.ok(formula.length > 0);
  const mao = banks.find(b => b.id === 'mao');
  const stem = mao.questions.find(q => q.question.length > 12).question.replace(/[\s\p{P}]/gu, '');
  const typo = stem.slice(0, 4) + '某' + stem.slice(5, 9);
  assert.ok(search.query(docs, typo).some(r => r.bank === 'mao'), 'Chinese two-character overlap tolerates one wrong character');
  for (const r of search.query(docs, 'matrix', 50)) {
    const bank = banks.find(b => b.id === r.bank), q = bank.questions.find(x => x.id === r.id);
    assert.ok(!('answer' in r) && !('explanation' in r));
    if (q.explanation) assert.ok(!r.snippet.includes(q.explanation.slice(0, 40)) || q.question.includes(q.explanation.slice(0, 40)));
  }
});

test('evaluation set: exact ids always hit, top-5 rate, zero-result rate and timing', () => {
  const {search, docs} = load();
  const cases = JSON.parse(readFileSync('tests/search/queries.json', 'utf8')).cases;
  assert.ok(cases.length >= 100, 'about 100 queries');
  let top5 = 0, zero = 0;
  const times = [];
  for (const c of cases) {
    const t0 = performance.now();
    const results = search.query(docs, c.q, 50);
    times.push(performance.now() - t0);
    if (!results.length) zero++;
    const hit = results.slice(0, 5).some(r => c.accept.includes(r.key));
    if (hit) top5++;
    if (c.kind === 'id') assert.ok(hit, 'exact id ' + c.q);
  }
  times.sort((a, b) => a - b);
  const p95 = times[Math.floor(times.length * 0.95)];
  const report = {queries: cases.length, top5: +(top5 / cases.length).toFixed(3), zeroResults: +(zero / cases.length).toFixed(3), p95ms: +p95.toFixed(2)};
  console.log('search evaluation', JSON.stringify(report));
  assert.ok(report.top5 >= 0.8, JSON.stringify(report));
  assert.ok(p95 < 150, 'desktop p95 well under the 150 ms phone target');
});
