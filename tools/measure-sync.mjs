// Node 24 · node tools/measure-sync.mjs [--json]
// Re-measures the task-book sample (§3, item 15) with the incremental practice
// protocol: the same browser store, quiz and sync modules as the page, talking
// to the real server in a temporary directory with a throwaway key and account.
// Every gesture waits for its save, like measure-quiz-baseline.mjs. Request
// bodies are counted as JSON bytes, the same unit as the baseline script.
// Ranking requests are sent through the same server, so their bytes are real.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createContext, runInContext } from 'node:vm';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config.mjs';
import { token } from '../server/secrets.mjs';

const root = resolve(import.meta.dirname, '..');
const read = path => readFileSync(resolve(root, path), 'utf8');
const jsonBytes = value => Buffer.byteLength(JSON.stringify(value));
const catalog = JSON.parse(read('banks/catalog.json'));
const courses = catalog.semesters.flatMap(s => s.courses);
const bundle = {'catalog.json': catalog};
for (const {bank} of courses) {
  bundle[bank] = JSON.parse(read('banks/' + bank));
  if (bundle[bank].questions.some(q => q.figure?.latex)) {
    const figures = bank.replace(/\.json$/, '.figures.json');
    bundle[figures] = JSON.parse(read('banks/' + figures));
  }
}
const dir = mkdtempSync(join(tmpdir(), 'ql-measure-'));
const origin = 'https://account.test';
const app = createApp(join(dir, 'ledger.sqlite'), readConfig({DATA_KEY: token(), APP_ORIGIN: origin}));
let cookie = '';
const traffic = {};
async function call(path, data) {
  const res = await app.fetch(new Request(origin + '/api/' + path, {method: data === undefined ? 'GET' : 'POST',
    headers: {origin, cookie, 'Content-Type': 'application/json'}, body: data === undefined ? undefined : JSON.stringify(data)}));
  const value = await res.json();
  if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
  if (!res.ok) throw Object.assign(Error(value.error), {status: res.status, retryAfter: value.retryAfter});
  return value;
}

class FixedDate extends Date {
  static now() { return 1797206400000 + (FixedDate.tick += 1); }
  constructor(...args) { super(...(args.length ? args : [FixedDate.now()])); }
}
FixedDate.tick = 0;
try {
  const me = (await call('register', {username: '测量用户', password: 'measure only passphrase'})).user;
  await call('rankings/settings', {ack: true});
  const env = createContext({Date: FixedDate, location: {protocol: 'file:'}, QL_BUNDLE: bundle, setTimeout, clearTimeout,
    document: {getElementById: () => null}, addEventListener() {}, console});
  env.window = env;
  for (const path of ['js/store.js', 'js/types.js', 'js/validation.js', 'js/bank.js', 'js/quiz.js', 'js/sync.js']) runInContext(read(path), env, {filename: path});
  const {catalog: banks, quiz, store, cloudPractice} = env.QL;
  await banks.init();
  const ids = courses.map(c => c.id);
  await banks.loadMany(ids);
  const all = ids.flatMap(id => banks.banks[id].questions);

  // Minimal ranking client with the request shapes of js/rankings.js (attach, onAnswer, onFinish).
  let round = null;
  env.QL.rankings = {
    attach(r) { round = {r, nonce: 'n' + Math.random().toString(36).slice(2), id: null}; },
    onAnswer(q, response) { (round.answers ||= []).push({key: q.key, response}); },
    onFinish() {}
  };
  async function rankingTraffic() {
    if (!round) return 0;
    let bytes = 0;
    const body = {nonce: round.nonce, items: round.r.items};
    bytes += jsonBytes(body);
    const reg = await call('rankings/rounds', body);
    for (const a of round.answers || []) {
      const b = {round: reg.round, key: a.key, response: a.response};
      bytes += jsonBytes(b);
      await call('rankings/answers', b);
    }
    bytes += jsonBytes({});
    await call('rankings/rounds/' + reg.round + '/finish', {});
    round = null;
    return bytes;
  }

  async function tenQuestions(label) {
    let writes = 0, bytes = 0;
    const sync = cloudPractice(async (route, body) => {
      if (body) { writes += 1; bytes += jsonBytes(body); traffic[route] = (traffic[route] || 0) + 1; }
      return call(route, body);
    }, me.uid, () => {}, zh => zh);
    await sync.start();
    const flush = async () => assert.equal(await sync.flush(), true, sync.status());
    const startHistory = store.history().length;
    assert.ok(quiz.start({courses: ids, order: 'seq', limit: 10}));
    await flush();
    for (let i = 0; i < 10; i++) {
      assert.equal(quiz.answer(quiz.current().answer).ok, true);
      await flush();
      if (i < 9) { assert.equal(quiz.next(), true); await flush(); }
    }
    quiz.finish();
    await flush();
    assert.equal(sync.unsaved(), false);
    sync.stop();
    const saved = await call('practice');
    assert.equal(saved.data.history.length, Math.min(5000, startHistory + 10), 'the server kept every answer');
    return {label, startingHistory: startHistory, writes, practiceBodyBytes: bytes, rankingBodyBytes: await rankingTraffic()};
  }
  const empty = await tenQuestions('empty history');

  // Seed 5,000 history entries with one full write, as an imported backup would.
  store.privateSession(null);
  for (let i = 0; i < 5000; i++) {
    const q = all[i % all.length], g = quiz.grade(q, q.answer);
    store.record(q, g.ua, quiz.answerText(q), g.ok, g.picks);
  }
  const d = store.exportAll().data;
  const latest = await call('practice');
  await call('practice', {uid: me.uid, revision: latest.revision, data: {stats: d.stats, history: d.history, notes: d.notes, daily: d.daily, round: null}});
  const full = await tenQuestions('5,000 history');
  const result = {sessions: [empty, full], routes: traffic, baseline: {empty: 37316, full: 14837954, writes: 21}};
  console.log(JSON.stringify(result, null, 2));
  assert.ok(full.practiceBodyBytes < 1024 * 1024, 'ten questions with 5,000 history stay under 1 MiB');
} finally {
  app.close();
  rmSync(dir, {recursive: true, force: true});
}
