// Item 13: backup import preflight and the guest "this page only" warning.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

function browser(storage) {
  const env = createContext({TextEncoder, location: {protocol: 'file:'}, localStorage: storage});
  env.window = env;
  runInContext(readFileSync('js/store.js', 'utf8'), env, {filename: 'js/store.js'});
  return env.QL.store;
}
const memory = () => { const m = new Map(); return {getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k)}; };
const entry = (i, k = 'mao:q' + (i % 50)) => ({t: i, k, c: 'mao', id: k.split(':')[1], ty: 'single_choice', ua: 'A', ca: 'A', ok: true});
const backup = data => ({app: 'quiz-ledger', version: 1, data: {stats: {}, history: [], notes: {}, daily: {}, round: null, ...data}});

test('damaged, oversized, unknown-version and malformed backups are refused before anything changes', () => {
  const store = browser(memory());
  store.setNote('mao:q1', '保留');
  const cases = [[null, 'format'], [{app: 'other'}, 'format'], [{...backup({}), version: 2}, 'version'],
    [backup({history: {}}), 'history'], [backup({stats: []}), 'stats'], [backup({notes: 'x'}), 'notes'],
    [backup({history: [entry(1), {k: 'bad key'}]}), 'entries']];
  for (const [obj, code] of cases) assert.equal(store.preflight(obj).errors[0], code, code);
  const huge = JSON.stringify(backup({notes: {'mao:q1': 'x'.repeat(8 * 1024 * 1024)}}));
  assert.deepEqual([...store.preflight(JSON.parse(huge), huge).errors], ['size']);
  assert.equal(store.note('mao:q1'), '保留', 'a refused preflight changes nothing');
});

test('the preview counts history truncation, question changes and note conflicts; legacy backups convert first', () => {
  const store = browser(memory());
  store.record({key: 'mao:q1', bank: 'mao', id: 'q1', type: 'single_choice'}, 'A', 'A', true, ['A']);
  store.record({key: 'mao:q2', bank: 'mao', id: 'q2', type: 'single_choice'}, 'B', 'A', false, ['B']);
  store.setNote('mao:q1', '我的笔记');
  store.setNote('mao:q2', '只在本机');
  const history = Array.from({length: 5200}, (_, i) => entry(i));
  const pf = store.preflight(backup({history, stats: {'mao:q1': {a: 1, c: 1, oc: {}}, 'mao:q9': {a: 2, c: 0, oc: {}}}, notes: {'mao:q1': '备份里的笔记', 'mao:q3': '新笔记'}}));
  assert.equal(pf.errors.length, 0);
  assert.deepEqual({...pf.history}, {current: 2, incoming: 5200, kept: 5000, dropped: 200});
  assert.deepEqual({...pf.questions}, {added: 1, removed: 1, kept: 1});
  assert.deepEqual({...pf.notes}, {current: 2, incoming: 2, conflicts: 1, lost: 1});
  const legacy = store.preflight({stats: {'single-mao-1': {attempts: 1, correct: 1}}, history: [{id: 'single-mao-1', type: 'single', userAnswer: 'A', correctAnswer: 'A', isCorrect: true, time: '2025-01-01 10:00'}], notes: {}});
  assert.equal(legacy.legacy, true);
  assert.equal(legacy.errors.length, 0);
  assert.equal(legacy.normalized.app, 'quiz-ledger');
  // Import replaces; it never adds on top of current records.
  assert.equal(store.importAll(pf.normalized), true);
  assert.equal(store.history().length, 5000, 'the oldest entries beyond the cap are dropped, as previewed');
  assert.equal(store.note('mao:q2'), '', 'replaced, not merged');
});

test('a guest browser that cannot store progress is flagged once so the page can warn and offer an export', () => {
  const failing = {getItem: () => null, setItem: () => { throw Error('QuotaExceededError'); }, removeItem() {}};
  const store = browser(failing);
  let warned = 0;
  store.onPersistFail = () => warned++;
  assert.equal(store.persisted, true);
  store.setNote('mao:q1', '只在本页');
  store.setNote('mao:q2', '还是本页');
  assert.equal(store.persisted, false);
  assert.equal(warned, 1);
  assert.equal(store.note('mao:q1'), '只在本页', 'the page still keeps it in memory');
});

// Acceptance rework (blocker 13): the preflight ran only shape checks, so a backup with
// 2 correct out of 1 attempt was accepted, replaced the page, and the cloud then refused it.
function withValidation(storage) {
  const env = createContext({TextEncoder, location: {protocol: 'file:'}, localStorage: storage});
  env.window = env;
  for (const path of ['js/types.js', 'js/validation.js', 'js/store.js']) runInContext(readFileSync(path, 'utf8'), env, {filename: path});
  return env.QL.store;
}
test('preflight applies the account service rules: impossible counts, bad dates and rounds are refused', () => {
  const store = withValidation(memory());
  store.setNote('mao:q1', '我的正常笔记');
  const bad = [
    backup({stats: {'mao:q1': {a: 1, c: 2, oc: {}}}}),
    backup({stats: {'mao:q1': {a: -1, c: 0, oc: {}}}}),
    backup({daily: {'2026-13': {}}}),
    backup({round: {v: 1, items: ['mao:q1'], answers: {}, courses: ['mao'], index: 3, ranges: {}, pos: {}, tab: 'single_choice'}})
  ];
  for (const obj of bad) {
    const pf = store.preflight(obj);
    assert.deepEqual([...pf.errors], ['invalid'], JSON.stringify(obj.data).slice(0, 80));
    assert.ok(pf.problem);
  }
  assert.equal(store.note('mao:q1'), '我的正常笔记');
  assert.deepEqual([...store.preflight(backup({stats: {'mao:q1': {a: 2, c: 1, oc: {A: 2}}}})).errors], []);
});

test('a guest import the browser cannot store leaves the stored records as they were', () => {
  const m = memory();
  const store = withValidation(m);
  store.setNote('mao:q1', '原笔记');
  const stored = m.getItem('quiz-ledger.notes.v1');
  // Storage becomes full: the first write succeeds, every later one fails.
  let left = 1;
  const set = m.setItem;
  m.setItem = (k, v) => { if (left-- > 0) return set(k, v); throw Error('quota'); };
  assert.equal(store.importAll(backup({notes: {'mao:q1': '导入的笔记'}, stats: {'mao:q2': {a: 1, c: 1, oc: {}}}})), true);
  assert.equal(store.importStored, false);
  m.setItem = set;
  assert.equal(m.getItem('quiz-ledger.notes.v1'), stored, 'a reload shows the original note, never half an import');
  assert.equal(m.getItem('quiz-ledger.stats.v1'), null);
  // Third acceptance round (13): the page no longer keeps a half-stored import in memory (more
  // answers were then saved on top of it); it shows the original records again, like a reload.
  assert.equal(store.note('mao:q1'), '原笔记', 'the page shows the original records again');
});
