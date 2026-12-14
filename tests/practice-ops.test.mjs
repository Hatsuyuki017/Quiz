// Items 14 and 15: incremental practice operations, dedupe, merge rules and
// the sync status machine (backoff, 429 wait, 413 and 409 blocks).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createContext, runInContext } from 'node:vm';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config.mjs';
import { token } from '../server/secrets.mjs';
import { CONFLICT_MARK, ACCEPT_MS } from '../server/practice.mjs';

const origin = 'https://account.test';
const password = 'practice operations passphrase';
function setup(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ql-ops-'));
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
const entry = (n, ok = true) => ({t: 1797206400000 + n, k: 'mao:q' + n, c: 'mao', id: 'q' + n, ty: 'single_choice', ua: 'A', ca: 'A', ok});
const answer = (id, n, t = Date.now(), ok = true) => ({id, t, type: 'answer', entry: entry(n, ok), picks: ['A'], day: '2026-12-14'});

test('a resent operation is applied once; stats, history and daily totals agree', async t => {
  const api = setup(t)();
  const {user} = await api('register', {username: '增量者', password});
  const ops = [answer('op-000001', 1), answer('op-000002', 2, Date.now(), false)];
  const first = await api('practice/ops', {uid: user.uid, revision: 0, ops});
  assert.equal(first.revision, 1);
  assert.deepEqual(first.results, {'op-000001': 'applied', 'op-000002': 'applied'});
  // Same ids again (a lost reply, another tab, or a reconnect) change nothing.
  const again = await api('practice/ops', {uid: user.uid, revision: 1, ops});
  assert.deepEqual(again.results, {'op-000001': 'duplicate', 'op-000002': 'duplicate'});
  assert.equal(again.revision, 1);
  const {data} = await api('practice');
  assert.equal(data.history.length, 2);
  assert.deepEqual(data.history.map(e => e.id), ['q2', 'q1'], 'newest first, like the browser store');
  assert.deepEqual(data.stats['mao:q1'], {a: 1, c: 1, oc: {A: 1}});
  assert.deepEqual(data.daily['2026-12-14'].mao.single_choice, [2, 1]);
});

test('a batch of graded drafts retains partial credit, written answers and retry IDs', async t => {
  const api = setup(t)();
  const {user} = await api('register', {username: '草稿练习', password});
  const {QL, run} = browser();
  const sync = QL.cloudPractice(api, user.uid, () => {}, zh => zh);
  await sync.start();
  const partial = {key:'mao:q1', bank:'mao', id:'q1', type:'partial_choice'};
  const essay = {key:'mao:q2', bank:'mao', id:'q2', type:'essay'};
  QL.store.recordMany([
    {q:partial, ua:'A', ca:'A, B', ok:false, picks:['A'], score:0.5},
    {q:essay, ua:'写'.repeat(4500), ca:'参考', ok:true, picks:[], score:1}
  ]);
  await run();
  assert.equal(sync.unsaved(), false);
  const {data} = await api('practice');
  assert.equal(data.history.length, 2);
  assert.equal(data.history.find(e => e.ty === 'partial_choice').score, 0.5);
  assert.equal(data.history.find(e => e.ty === 'essay').ua.length, 4500);
  assert.deepEqual(data.stats[partial.key], {a:1, c:0, oc:{A:1}});
  assert.deepEqual(data.stats[essay.key], {a:1, c:1, oc:{}});
});

test('an old client full write and a new client op merge instead of overwriting; the reply says so', async t => {
  const api = setup(t)();
  const {user} = await api('register', {username: '新旧端', password});
  // Old client: a full snapshot at revision 0.
  await api('practice', {uid: user.uid, revision: 0, data: {stats: {}, history: [entry(1)], notes: {'mao:q1': '旧端笔记'}, daily: {}, round: null}});
  // New client still thinks the base is 0. Its answer is merged, not refused.
  const r = await api('practice/ops', {uid: user.uid, revision: 0, ops: [answer('op-new-0001', 2)]});
  assert.equal(r.merged, true);
  const {data, revision} = await api('practice');
  assert.equal(revision, 2);
  assert.equal(data.history.length, 2);
  assert.equal(data.notes['mao:q1'], '旧端笔记');
  // The full write still guards its own base.
  await api('practice', {uid: user.uid, revision: 1, data}, 409);
});

test('two devices editing the same note keep both texts; a plain edit replaces', async t => {
  const api = setup(t)();
  const {user} = await api('register', {username: '笔记者', password});
  const note = (id, text, prev) => ({id, t: Date.now(), type: 'note', k: 'mao:q1', text, prev});
  await api('practice/ops', {uid: user.uid, revision: 0, ops: [note('note-a-001', '第一版', '')]});
  // Device A edits from what it saw: replaced.
  await api('practice/ops', {uid: user.uid, revision: 1, ops: [note('note-a-002', '第二版', '第一版')]});
  // Device B still saw the first version.
  const r = await api('practice/ops', {uid: user.uid, revision: 1, ops: [note('note-b-001', '设备B', '第一版')]});
  assert.equal(r.results['note-b-001'], 'merged');
  const {data} = await api('practice');
  assert.equal(data.notes['mao:q1'], '第二版' + CONFLICT_MARK + '设备B');
});

test('late round positions do not move a newer one back; finished rounds stay finished', async t => {
  const api = setup(t)();
  const {user} = await api('register', {username: '续练者', password});
  const round = index => ({v: 1, items: ['mao:q1', 'mao:q2'], courses: ['mao'], index, answers: {}, ranges: {single_choice: [0, 2]}, pos: {}, tab: 'single_choice'});
  const now = Date.now();
  await api('practice/ops', {uid: user.uid, revision: 0, ops: [{id: 'round-0002', t: now, type: 'round', round: round(1)}]});
  const late = await api('practice/ops', {uid: user.uid, revision: 1, ops: [{id: 'round-0001', t: now - 5000, type: 'round', round: round(0)}]});
  assert.equal(late.results['round-0001'], 'stale');
  assert.equal((await api('practice')).data.round.index, 1);
  await api('practice/ops', {uid: user.uid, revision: 1, ops: [{id: 'round-0003', t: now + 10, type: 'round', round: null}]});
  assert.equal((await api('practice')).data.round, null);
});

test('bad or expired operations never write a partial result', async t => {
  const api = setup(t)();
  const {user} = await api('register', {username: '校验者', password});
  await api('practice/ops', {uid: user.uid, revision: 0, ops: [answer('ok-0000001', 1), {id: 'bad-000001', t: Date.now(), type: 'answer', entry: {...entry(2), ty: 'unsupported'}, day: '2026-12-14'}]}, 400);
  assert.equal((await api('practice')).revision, 0, 'the valid op in the same batch was rolled back');
  await api('practice/ops', {uid: user.uid, revision: 0, ops: [answer('dup-000001', 1), answer('dup-000001', 2)]}, 400);
  await api('practice/ops', {uid: user.uid, revision: 0, ops: [{id: 'x-0000001', t: Date.now(), type: 'teleport'}]}, 400);
  await api('practice/ops', {uid: '000000099', revision: 0, ops: [answer('uid-000001', 1)]}, 403);
  const old = await api('practice/ops', {uid: user.uid, revision: 0, ops: [answer('old-000001', 1, Date.now() - ACCEPT_MS - 1000)]});
  assert.equal(old.results['old-000001'], 'expired');
  assert.equal((await api('practice')).revision, 0);
  await api('practice/ops', {uid: user.uid, revision: 0, ops: Array.from({length: 201}, (_, i) => answer('many-' + String(i).padStart(6, '0'), i))}, 400);
});

/* ---- browser sync state machine, run in a vm with a fake clock ---- */
function browser() {
  const timers = [];
  const env = createContext({
    setTimeout: (fn, ms) => { const t = {fn, ms}; timers.push(t); return t; },
    clearTimeout: t => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    document: {getElementById: () => null}, addEventListener() {}, location: {protocol: 'file:'}, console
  });
  env.window = env;
  for (const path of ['js/store.js', 'js/sync.js']) runInContext(readFileSync(path, 'utf8'), env, {filename: path});
  const run = async () => { while (timers.length) { const t = timers.shift(); t.fn(); await new Promise(r => setImmediate(r)); } };
  return {QL: env.QL, timers, run};
}
const q = {key: 'mao:q1', bank: 'mao', id: 'q1', type: 'single_choice'};

test('sync: offline retries back off and resend the same op ids; 429 waits for Retry-After', async () => {
  const {QL, timers, run} = browser();
  const sent = [];
  let fail = [Object.assign(Error('offline'), {}), Object.assign(Error('busy'), {status: 503}), Object.assign(Error('请求过多'), {status: 429, retryAfter: 7})];
  const server = async (route, body) => {
    if (!body) return {revision: 0, data: null};
    sent.push(body.ops.map(o => o.id).join());
    const e = fail.shift();
    if (e) throw e;
    return {revision: 1, results: {}};
  };
  const sync = QL.cloudPractice(server, '000000002', () => {}, zh => zh);
  await sync.start();
  QL.store.record(q, 'A', 'A', true, ['A']);
  const delays = [];
  for (let i = 0; i < 4; i++) {
    const t = timers[0];
    delays.push(t.ms);
    timers.shift(); t.fn();
    await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r));
    if (i < 3) assert.match(sync.status(), /^待同步/);
  }
  assert.deepEqual(delays, [0, 1000, 2000, 7000]);
  assert.equal(new Set(sent).size, 1, 'every retry carries the same op id');
  assert.equal(sync.status(), '已同步');
  assert.equal(sync.unsaved(), false);
  await run();
});

test('sync: 413 and 409 block with a recoverable message and keep the change', async () => {
  for (const [status, pattern] of [[413, /导出备份/], [409, /其他设备/], [400, /格式无效/]]) {
    const {QL, run} = browser();
    const sync = QL.cloudPractice(async (route, body) => {
      if (!body) return {revision: 0, data: null};
      throw Object.assign(Error('练习备份格式无效'), {status});
    }, '000000002', () => {}, zh => zh);
    await sync.start();
    QL.store.setNote('mao:q1', '要保留的笔记');
    await run();
    assert.match(sync.status(), /^保存失败：/);
    assert.match(sync.status(), pattern);
    assert.equal(sync.unsaved(), true, 'never shown as synced');
    assert.equal(await sync.flush(), false);
  }
});

test('sync: typing coalesces into one note op, and round moves wait for the slower timer', async () => {
  const {QL, timers, run} = browser();
  const bodies = [];
  const sync = QL.cloudPractice(async (route, body) => {
    if (!body) return {revision: 0, data: {stats: {}, history: [], notes: {'mao:q1': '服务器'}, daily: {}, round: null}};
    bodies.push(body);
    return {revision: bodies.length, results: {}};
  }, '000000002', () => {}, zh => zh);
  await sync.start();
  QL.store.setNote('mao:q1', '服务器 a');
  QL.store.setNote('mao:q1', '服务器 ab');
  QL.store.setRound({v: 1, items: ['mao:q1'], courses: ['mao'], index: 0, answers: {}, ranges: {single_choice: [0, 1]}, pos: {}, tab: 'single_choice'});
  assert.ok(timers.some(t => t.ms === 1500), 'round position uses the slower timer');
  await run();
  const ops = bodies.flatMap(b => b.ops);
  const notes = ops.filter(o => o.type === 'note');
  assert.equal(notes.length, 1);
  assert.equal(notes[0].text, '服务器 ab');
  assert.equal(notes[0].prev, '服务器');
  assert.equal(ops.filter(o => o.type === 'round').length, 1);
  // An import still sends one full snapshot guarded by the revision.
  QL.store.importAll({app: 'quiz-ledger', data: {stats: {}, history: [], notes: {}, daily: {}, round: null}});
  await run();
  assert.ok(bodies.at(-1).data && !bodies.at(-1).ops);
});

// Acceptance rework (blocker 14/15): the first note save reaches the server but its reply is lost.
// The next edit used to reuse the sent op's id, so the server dropped "second" as a duplicate
// while the page said 已同步. A sent op is now frozen; the edit travels under a new id.
test('a lost reply never lets a later edit reuse the sent op id; the server ends with the new text', async t => {
  const api = setup(t)();
  const user = (await api('register', {username: '笔记甲', password})).user;
  const {QL} = browser();
  const sent = [];
  let drop = true;
  const sync = QL.cloudPractice(async (path, body) => {
    if (body && body.ops) sent.push(...body.ops.map(op => ({id: op.id, text: op.text, prev: op.prev})));
    const reply = await api(path, body);
    if (body && drop) { drop = false; throw Error('reply lost'); }
    return reply;
  }, user.uid, () => {}, zh => zh);
  await sync.start();
  QL.store.setNote('mao:q1', 'first');
  assert.equal(await sync.flush(), false);
  assert.match(sync.status(), /^待同步/);
  QL.store.setNote('mao:q1', 'second');
  assert.equal(await sync.flush(), true);
  assert.equal(sync.status(), '已同步');
  const notes = sent.filter(s => s.text !== undefined);
  const firstIds = notes.filter(s => s.text === 'first').map(s => s.id);
  const secondIds = notes.filter(s => s.text === 'second').map(s => s.id);
  assert.ok(firstIds.length >= 1 && secondIds.length >= 1, JSON.stringify(notes));
  assert.equal(firstIds.filter(id => secondIds.includes(id)).length, 0, 'an id is never reused for different text');
  assert.equal(notes.find(s => s.text === 'second').prev, 'first', 'the new op chains onto the text already sent');
  assert.equal((await api('practice')).data.notes['mao:q1'], 'second');
  assert.equal(QL.store.note('mao:q1'), 'second');
  sync.stop();
});

test('a new edit during a 429 wait does not shorten Retry-After', async () => {
  const {QL, timers} = browser();
  let calls = 0;
  const sync = QL.cloudPractice(async (route, body) => {
    if (!body) return {revision: 0, data: null};
    calls += 1;
    if (calls === 1) throw Object.assign(Error('请求过多'), {status: 429, retryAfter: 9});
    return {revision: calls, results: {}};
  }, '000000002', () => {}, zh => zh);
  await sync.start();
  QL.store.setNote('mao:q1', 'one');
  const first = timers.shift(); first.fn();
  await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r));
  assert.equal(calls, 1);
  assert.ok(timers.at(-1).ms >= 8900, 'waits for Retry-After: ' + timers.at(-1).ms);
  QL.store.setNote('mao:q2', 'two');
  assert.equal(timers.length, 1);
  assert.ok(timers[0].ms >= 8000, 'still waiting after a new edit: ' + timers[0].ms);
  sync.stop();
});

test('a round position sent before the round was finished cannot bring it back when it arrives late', async t => {
  const api = setup(t)();
  const user = (await api('register', {username: '轮次甲', password})).user;
  const now = Date.now();
  const round = {v: 1, items: ['mao:q1', 'mao:q2'], courses: ['mao'], index: 0, answers: {}, drafts: {}, ranges: {single_choice: [0, 2]}, pos: {}, tab: 'single_choice'};
  let rev = (await api('practice')).revision;
  rev = (await api('practice/ops', {uid: user.uid, revision: rev, ops: [{id: 'late-000001', t: now, type: 'round', round}]})).revision;
  rev = (await api('practice/ops', {uid: user.uid, revision: rev, ops: [{id: 'late-000002', t: now + 1000, type: 'round', round: null}]})).revision;
  const late = await api('practice/ops', {uid: user.uid, revision: rev, ops: [{id: 'late-000003', t: now + 500, type: 'round', round: {...round, index: 1}}]});
  assert.equal(late.results['late-000003'], 'stale');
  assert.equal((await api('practice')).data.round, null);
  // A genuinely new round afterwards still starts.
  await api('practice/ops', {uid: user.uid, revision: late.revision, ops: [{id: 'late-000004', t: now + 2000, type: 'round', round}]});
  assert.equal((await api('practice')).data.round.index, 0);
});

test('an import the service refuses is undone on the page: the cloud copy comes back', async t => {
  const api = setup(t)();
  const user = (await api('register', {username: '导入甲', password})).user;
  const env = createContext({setTimeout, clearTimeout, TextEncoder, document: {getElementById: () => null}, addEventListener() {}, location: {protocol: 'file:'}, console});
  env.window = env;
  for (const path of ['js/types.js', 'js/validation.js', 'js/store.js', 'js/sync.js']) runInContext(readFileSync(path, 'utf8'), env, {filename: path});
  const QL = env.QL;
  const sync = QL.cloudPractice((path, body) => api(path, body, body && !body.ops && path === 'practice' && body.data.stats['mao:q9'] ? 400 : 200)
    .then(v => { if (v.error) throw Object.assign(Error(v.error), {status: 400}); return v; }), user.uid, () => {}, zh => zh);
  await sync.start();
  QL.store.setNote('mao:q1', '我的正常笔记');
  assert.equal(await sync.flush(), true);
  // Bypass the preflight on purpose: the service is the last line of defence.
  QL.store.importAll({app: 'quiz-ledger', version: 1, data: {stats: {'mao:q9': {a: 1, c: 2, oc: {}}}, history: [], notes: {}, daily: {}, round: null}});
  assert.equal(QL.store.note('mao:q1'), '');
  assert.equal(await sync.flush(), false);
  assert.equal(sync.blocked(), true);
  assert.equal(await sync.discard(), true);
  assert.equal(QL.store.note('mao:q1'), '我的正常笔记');
  assert.equal(sync.status(), '已同步');
  sync.stop();
});
