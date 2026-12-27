// Rankings: fixed sample from Quiz-Agent-Prompt.md §8 and scenarios R01–R15.
// Expected values below are written out by hand from the specification table;
// none of them are produced by the ranking code under test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config.mjs';
import { token, digest } from '../server/secrets.mjs';
import { meetsThreshold, moreAccurate, rank } from '../server/rankings.mjs';
import grading from '../js/quiz.js';

const origin = 'https://rank.test';
const activation = token();
const form = {password: 'Q7' + token().slice(0, 16), school: '北京大学', department: '法学院', major: '法学', grade: '2026级'};
export function sampleBank(code, title) {
  return {schema: 'quiz-ledger/bank@1', id: 'rank-' + code.toLowerCase(),
    course: {code, title, institution: '北京大学', term: '2026-spring'},
    units: [{id: 'u1', title: '第一章'}],
    questions: [
      {id: 'q1', type: 'true_false', unit: 'u1', question: '判断：' + title, answer: false},
      {id: 'q2', type: 'single_choice', unit: 'u1', question: '单选：' + title, answer: 'B',
        options: [{label: 'A', text: '甲'}, {label: 'B', text: '乙'}, {label: 'C', text: '丙'}]},
      {id: 'q3', type: 'multiple_choice', unit: 'u1', question: '多选：' + title, answer: ['A', 'C'],
        options: [{label: 'A', text: '一'}, {label: 'B', text: '二'}, {label: 'C', text: '三'}]},
      {id: 'q4', type: 'fill_blank', unit: 'u1', question: '填空：一半等于 ____', answer: ['1/2']},
      {id: 'q5', type: 'fill_blank', unit: 'u1', question: '填空：用一句话解释 ____', answer: ['马尔可夫性']}
    ]};
}

export function setup(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ql-rank-'));
  const file = join(dir, 'ledger.sqlite');
  let clock = Date.now();
  const config = {...readConfig({DATA_KEY: token(), APP_ORIGIN: origin, OWNER_SETUP_HASH: digest(activation)}),
    privacyJournal: join(dir, 'privacy.jsonl'), clock: () => clock, ...extra};
  let app = createApp(file, config);
  t.after(() => { app.close(); rmSync(dir, {recursive: true, force: true}); });
  function client() {
    let cookie = '';
    const send = async (path, data, status = 200, headers = {}) => {
      const res = await app.fetch(new Request(origin + '/api/' + path, {
        method: data === undefined ? 'GET' : 'POST', headers: {origin, cookie, 'Content-Type': 'application/json', ...headers},
        body: data === undefined ? undefined : JSON.stringify(data)}));
      const value = await res.json();
      assert.equal(res.status, status, path + ' ' + JSON.stringify(value).slice(0, 200));
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
      send.headers = res.headers;
      return value;
    };
    send.cookie = () => cookie;
    return send;
  }
  const s = {
    file, dir, config, client,
    get app() { return app; },
    tick(ms) { clock += ms; },
    restart() { app.close(); app = createApp(file, config); },
    async owner() { const o = client(); await o('activate', {...form, username: '站长', activation}); return o; },
    async member(username, ack = true) {
      const send = client();
      await send('register', {...form, username});
      if (ack) await send('rankings/settings', {ack: true});
      return send;
    },
    async publish(owner, author, bank) {
      const {id} = await author('banks', bank, 201);
      const preview = (await author('banks')).find(b => b.id === id);
      await author('banks/' + id + '/submit', {school: bank.course.institution, signed: false, version: preview.version});
      const queue = await owner('owner/queue');
      const item = queue.find(q => q.id === id);
      await owner('owner/review/' + id, {decision: 'approved', submitted: item.submitted, version: item.version});
      const list = await client()('public');
      return {privateId: id, publicId: list.find(p => p.title === bank.course.title).id};
    }
  };
  return s;
}

let counter = 0;
const nonce = () => 'n' + (++counter).toString(36).padStart(8, '0') + token().slice(0, 8);
const right = {q1: false, q2: 'B', q3: ['C', 'A'], q4: ['0.5']};
const wrong = {q1: true, q2: 'A', q3: ['A'], q4: ['0.4']};
/** Answer `correct` + `incorrect` questions, each in a fresh round, as the spec allows repeats in new rounds. */
async function play(send, bank, correct, incorrect, questions = 4) {
  const plan = [...Array(correct).fill(true), ...Array(incorrect).fill(false)];
  for (const [i, ok] of plan.entries()) {
    const q = 'q' + (i % questions + 1), key = bank + ':' + q;
    const round = await send('rankings/rounds', {nonce: nonce(), items: [key]});
    assert.ok(round.round, JSON.stringify(round));
    const result = await send('rankings/answers', {round: round.round, key, response: (ok ? right : wrong)[q]});
    assert.equal(result.status, 'counted', JSON.stringify(result));
    assert.equal(result.correct, ok);
  }
}
const board = rows => rows.map(r => [r.rank, r.username, r.correct, r.attempts]);
const percent = r => (Math.round(r.correct / r.attempts * 10000) / 100).toFixed(2);

async function fixedSample(t) {
  const s = setup(t);
  const owner = await s.owner();
  const author = await s.member('出题人', false);
  const A = (await s.publish(owner, author, sampleBank('A', '题库 A'))).publicId;
  const B = (await s.publish(owner, author, sampleBank('B', '题库 B'))).publicId;
  const users = {};
  for (const name of ['学员甲', '学员乙', '学员丙', '学员丁', '学员戊', '学员己']) users[name] = await s.member(name);
  await play(users.学员甲, A, 1, 0); await play(users.学员甲, B, 6, 3);
  await play(users.学员乙, A, 4, 1); await play(users.学员乙, B, 5, 2);
  await play(users.学员丙, A, 6, 4);
  await play(users.学员丁, A, 8, 2); await play(users.学员丁, B, 2, 0);
  await play(users.学员戊, A, 10, 0);
  const settings = await users.学员戊('rankings/settings');
  await users.学员戊('rankings/settings', {enabled: false, version: settings.version});
  return {s, owner, author, A, B, users};
}

test('fixed sample: accuracy boards for A and B and the site-wide volume board', async t => {
  const {A, B, users} = await fixedSample(t);
  const viewer = users.学员己;
  const a = await viewer('rankings/accuracy?bankId=' + A);
  assert.deepEqual(board(a.rows), [[1, '学员甲', 1, 1], [2, '学员乙', 4, 5], [2, '学员丁', 8, 10], [4, '学员丙', 6, 10]]);
  assert.deepEqual(a.rows.map(percent), ['100.00', '80.00', '80.00', '60.00']);
  assert.equal(a.total, 4);
  const b = await viewer('rankings/accuracy?bankId=' + B);
  assert.deepEqual(board(b.rows), [[1, '学员丁', 2, 2], [2, '学员乙', 5, 7], [3, '学员甲', 6, 9]]);
  assert.deepEqual(b.rows.map(percent), ['100.00', '71.43', '66.67']);
  const v = await viewer('rankings/volume');
  assert.deepEqual(board(v.rows), [[1, '学员乙', 9, 12], [1, '学员丁', 10, 12], [3, '学员甲', 7, 10]]);
  assert.deepEqual(v.rows.map(percent), ['75.00', '83.33', '70.00']);
  assert.equal(v.total, 3);
  // Print the actual boards for the hand-off record.
  for (const [name, reply] of [['A', a], ['B', b], ['volume', v]]) t.diagnostic(name + ' ' + JSON.stringify(reply.rows.map(r => [r.rank, r.username, r.correct, r.attempts, percent(r) + '%'])));
  // Only the account username and the necessary scores are returned.
  for (const row of [...a.rows, ...b.rows, ...v.rows]) assert.deepEqual(Object.keys(row).sort(), ['attempts', 'correct', 'rank', 'self', 'username']);
  assert.doesNotMatch(JSON.stringify([a, b, v]), /北京大学|法学|000000|uid|email/);
  // Personal positions and reasons.
  assert.deepEqual((await users.学员丙('rankings/volume')).me, {correct: 6, attempts: 10, rank: null, status: 'below_threshold'});
  assert.deepEqual((await users.学员戊('rankings/volume')).me, {correct: 10, attempts: 10, rank: null, status: 'disabled'});
  assert.deepEqual(v.me, {correct: 0, attempts: 0, rank: null, status: 'no_records'});
  assert.equal((await users.学员甲('rankings/volume')).me.rank, 3);
  assert.equal((await users.学员丙('rankings/accuracy?bankId=' + A)).me.rank, 4);
  // A user who left the rankings can still read them.
  assert.equal((await users.学员戊('rankings/accuracy?bankId=' + A)).total, 4);
  for (const reply of [a, b, v]) assert.doesNotMatch(JSON.stringify(reply), /NaN|Infinity|学员戊|学员己/);
});

test('R01 default participation, migrated accounts and explicit opt-out survive restart and re-login', async t => {
  const s = setup(t);
  const fresh = await s.member('新学生', false);
  const settings = await fresh('rankings/settings');
  assert.equal(settings.enabled, true);
  assert.equal(settings.noticed, false);
  assert.match(settings.notice.zh, /默认参与排行榜，其他登录用户可以看到你的账号用户名和榜单成绩，可随时在个人设置关闭/);
  // Changed after independent acceptance (blocker 26): the task book says taking part needs no
  // acknowledgement ("无需用户先主动勾选才能上榜"). The old assertion here required one and so
  // lost the first answers of every new account. Now a round registers at once and the reply
  // carries the notice until it is acknowledged, so the page keeps showing it with the opt-out.
  const mao = JSON.parse(readFileSync('banks/sizheng/mao.json', 'utf8')).questions.find(q => q.type === 'single_choice');
  const first = await fresh('rankings/rounds', {nonce: nonce(), items: ['mao:' + mao.id]});
  assert.ok(first.round, 'scoring starts without an acknowledgement');
  assert.match(first.notice.zh, /默认参与排行榜/);
  const scored = await fresh('rankings/answers', {round: first.round, key: 'mao:' + mao.id, response: mao.answer});
  assert.equal(scored.status, 'counted');
  assert.equal((await fresh('rankings/accuracy?bankId=mao')).me.attempts, 1);
  await fresh('rankings/settings', {ack: true});
  assert.equal((await fresh('rankings/rounds', {nonce: nonce(), items: ['mao:' + mao.id]})).notice, undefined);
  const quitter = await s.member('退出者');
  const before = await quitter('rankings/settings');
  await quitter('rankings/settings', {enabled: false, version: before.version});
  // A stale page cannot overwrite the newer choice.
  const stale = await quitter('rankings/settings', {enabled: true, version: before.version}, 409);
  assert.equal(stale.settings.enabled, false);
  // An account from before the rankings existed: no preference row at all.
  const db = new DatabaseSync(s.file);
  db.prepare('DELETE FROM ranking_prefs WHERE uid=(SELECT max(uid) FROM users)').run();
  db.close();
  s.restart();
  const again = s.client();
  await again('login', {username: '退出者', password: form.password});
  assert.equal((await again('rankings/settings')).enabled, true, 'legacy account without a saved choice defaults to on');
  await again('rankings/settings', {enabled: false, version: (await again('rankings/settings')).version});
  s.restart();
  await again('logout', {});
  const relog = s.client();
  await relog('login', {username: '退出者', password: form.password});
  assert.equal((await relog('rankings/settings')).enabled, false);
});

test('R02 guests, the public API host and static assets never expose rankings', async t => {
  const {s, A} = await fixedSample(t);
  const guest = s.client();
  for (const path of ['rankings/volume', 'rankings/accuracy?bankId=' + A, 'rankings/settings', 'rankings/banks']) await guest(path, undefined, 401);
  await guest('rankings/rounds', {nonce: nonce(), items: [A + ':q1']}, 401);
  const publicList = JSON.stringify(await guest('public'));
  assert.doesNotMatch(publicList, /学员/);
  const builtin = readFileSync('banks/bundle.js', 'utf8') + readFileSync('banks/catalog.json', 'utf8');
  assert.doesNotMatch(builtin, /学员|rankings\//);
  // Cross-origin reads with a valid cookie are refused.
  const member = await s.member('跨站检查');
  await member('rankings/volume', undefined, 403, {origin: 'https://evil.test'});
});

test('R03 the same question id in two banks is scored separately in one mixed round', async t => {
  const s = setup(t);
  const owner = await s.owner(), author = await s.member('出题人', false);
  const A = (await s.publish(owner, author, sampleBank('A', '题库 A'))).publicId;
  const B = (await s.publish(owner, author, sampleBank('B', '题库 B'))).publicId;
  const user = await s.member('混合轮');
  const round = await user('rankings/rounds', {nonce: nonce(), items: [A + ':q2', B + ':q2']});
  assert.equal((await user('rankings/answers', {round: round.round, key: A + ':q2', response: 'B'})).correct, true);
  assert.equal((await user('rankings/answers', {round: round.round, key: B + ':q2', response: 'C'})).correct, false);
  assert.deepEqual(board((await user('rankings/accuracy?bankId=' + A)).rows), [[1, '混合轮', 1, 1]]);
  assert.deepEqual(board((await user('rankings/accuracy?bankId=' + B)).rows), [[1, '混合轮', 0, 1]]);
  const v = await user('rankings/volume');
  assert.equal(v.total, 0);
  assert.deepEqual(v.me, {correct: 1, attempts: 2, rank: null, status: 'below_threshold'});
});

test('R04 concurrent duplicates, lost responses and different request IDs count once', async t => {
  const s = setup(t);
  const user = await s.member('重试者');
  const round = await user('rankings/rounds', {nonce: nonce(), items: ['mao:' + (await firstId('mao'))]});
  const key = 'mao:' + (await firstId('mao'));
  const answer = await correctAnswer('mao', key.split(':')[1]);
  const results = await Promise.all([1, 2, 3].map(() => user('rankings/answers', {round: round.round, key, response: answer})));
  assert.deepEqual(results.map(r => r.status).sort(), ['counted', 'duplicate', 'duplicate']);
  const other = s.client();
  await other('login', {username: '重试者', password: form.password});
  const different = await other('rankings/answers', {round: round.round, key, response: wrongAnswer(answer)});
  assert.equal(different.status, 'conflict');
  assert.equal(different.correct, true, 'a different second answer never replaces the first');
  const mine = await user('rankings/accuracy?bankId=mao');
  assert.deepEqual(mine.me, {correct: 1, attempts: 1, rank: 1, status: 'ranked'});
});

const banks = JSON.parse(readFileSync('banks/catalog.json')).semesters.flatMap(s => s.courses);
const raw = id => JSON.parse(readFileSync('banks/' + banks.find(c => c.id === id).bank));
async function firstId(bank) { return raw(bank).questions.find(q => q.type === 'single_choice').id; }
async function correctAnswer(bank, id) { return raw(bank).questions.find(q => q.id === id).answer; }
const wrongAnswer = label => label === 'A' ? 'B' : 'A';

test('R04b one server round per client nonce, shared across devices and retries', async t => {
  const s = setup(t);
  const user = await s.member('续练者');
  const id = await firstId('mao'), key = 'mao:' + id, n = nonce();
  const first = await user('rankings/rounds', {nonce: n, items: [key]});
  const other = s.client();
  await other('login', {username: '续练者', password: form.password});
  const second = await other('rankings/rounds', {nonce: n, items: [key]});
  assert.equal(second.round, first.round);
  assert.equal(second.stale, false);
  await other('rankings/answers', {round: first.round, key, response: await correctAnswer('mao', id)});
  assert.equal((await user('rankings/answers', {round: first.round, key, response: await correctAnswer('mao', id)})).status, 'duplicate');
  assert.equal((await user('rankings/accuracy?bankId=mao')).me.attempts, 1);
});

test('R05 redoing the same question in new rounds counts each time and moves the threshold', async t => {
  const {A, users} = await fixedSample(t);
  const jia = users.学员甲;
  const total = async () => (await jia('rankings/volume')).me;
  const redo = async ok => {
    const r = await jia('rankings/rounds', {nonce: nonce(), items: [A + ':q1']});
    await jia('rankings/answers', {round: r.round, key: A + ':q1', response: ok ? false : true});
  };
  await redo(false);
  assert.deepEqual(await total(), {correct: 7, attempts: 11, rank: null, status: 'below_threshold'});
  await redo(true);
  assert.deepEqual(await total(), {correct: 8, attempts: 12, rank: null, status: 'below_threshold'});
  await redo(true); await redo(true);
  const me = await total();
  assert.deepEqual([me.correct, me.attempts, me.status], [10, 14, 'ranked']);
  const a = (await jia('rankings/accuracy?bankId=' + A)).me;
  assert.deepEqual([a.correct, a.attempts], [4, 5]);
});

test('R06 threshold boundaries use exact arithmetic', () => {
  const ok = (correct, attempts) => meetsThreshold({correct, attempts});
  assert.equal(ok(0, 0), false);
  assert.equal(ok(0, 1), false);
  assert.equal(ok(69, 100), false);
  assert.equal(ok(7, 10), true);
  assert.equal(ok(71, 100), true);
  assert.equal(ok(69999, 100000), false);
  assert.equal((69999 / 100000 * 100).toFixed(2), '70.00', 'display rounding alone would hide the gap');
  assert.equal(ok(Number.MAX_SAFE_INTEGER - 2, Number.MAX_SAFE_INTEGER), true);
  assert.equal(ok(7 * 2 ** 49, 10 * 2 ** 49), true);
  assert.equal(ok(7 * 2 ** 49 - 1, 10 * 2 ** 49), false);
  assert.equal(moreAccurate({correct: 2 ** 52, attempts: 2 ** 52 + 1}, {correct: 2 ** 52 - 1, attempts: 2 ** 52}), -1);
});

test('R07 overall accuracy is weighted by attempts, not an average of bank percentages', async t => {
  const s = setup(t);
  const owner = await s.owner(), author = await s.member('出题人', false);
  const A = (await s.publish(owner, author, sampleBank('A', '题库 A'))).publicId;
  const B = (await s.publish(owner, author, sampleBank('B', '题库 B'))).publicId;
  const first = await s.member('加权一'), second = await s.member('加权二');
  await play(first, A, 1, 0); await play(first, B, 6, 3);
  await play(second, A, 1, 0); await play(second, B, 5, 4);
  const v = await first('rankings/volume');
  assert.deepEqual(board(v.rows), [[1, '加权一', 7, 10]]);
  assert.deepEqual((await second('rankings/volume')).me, {correct: 6, attempts: 10, rank: null, status: 'below_threshold'});
});

test('R08 ties share a rank across pages and the next rank is skipped', async t => {
  const s = setup(t);
  const owner = await s.owner(), author = await s.member('出题人', false);
  const A = (await s.publish(owner, author, sampleBank('A', '题库 A'))).publicId;
  const one = await s.member('并列一'), two = await s.member('并列二'), three = await s.member('第三名');
  await play(one, A, 1, 1); await play(two, A, 2, 2); await play(three, A, 1, 3);
  const pages = [];
  for (let p = 0; p < 3; p++) pages.push(...(await one('rankings/accuracy?bankId=' + A + '&size=1&page=' + p)).rows);
  assert.deepEqual(pages.map(r => [r.rank, r.username]), [[1, '并列一'], [1, '并列二'], [3, '第三名']]);
  assert.equal((await two('rankings/accuracy?bankId=' + A)).me.rank, 1);
  // Volume: equal attempts tie even with different accuracy.
  const B = (await s.publish(owner, author, sampleBank('B', '题库 B'))).publicId;
  const x = await s.member('同量甲'), y = await s.member('同量乙');
  await play(x, B, 8, 2); await play(y, B, 10, 0);
  const vol = [];
  for (let p = 0; p < 4; p++) vol.push(...(await x('rankings/volume?size=1&page=' + p)).rows);
  assert.deepEqual(vol.map(r => [r.rank, r.username, r.attempts]), [[1, '同量甲', 10], [1, '同量乙', 10]]);
  assert.equal((await x('rankings/volume?size=1&page=0')).total, 2);
});

test('R09 server grading: false, unordered and partial multiple choice, fractions, self-assessment, skips', async t => {
  const s = setup(t);
  const owner = await s.owner(), author = await s.member('出题人', false);
  const A = (await s.publish(owner, author, sampleBank('A', '题库 A'))).publicId;
  const user = await s.member('判题');
  const cases = [
    ['q1', false, 'counted', true], ['q1', true, 'counted', false],
    ['q3', ['C', 'A'], 'counted', true], ['q3', ['A'], 'counted', false], ['q3', ['A', 'A'], 'not_counted', 'invalid'],
    ['q3', ['A', 'Z'], 'not_counted', 'invalid'], ['q3', [], 'not_counted', 'empty'],
    ['q2', 'B', 'counted', true], ['q2', 'Z', 'not_counted', 'invalid'], ['q2', '', 'not_counted', 'empty'],
    ['q4', ['\\frac{1}{2}'], 'counted', true], ['q4', ['0.5'], 'counted', true], ['q4', ['0.75'], 'counted', false],
    ['q4', [''], 'not_counted', 'empty'], ['q4', ['1/2', 'extra'], 'not_counted', 'invalid'],
    ['q5', ['一个解释'], 'not_counted', 'self_assessed'], ['q5', ['马尔可夫性'], 'counted', true],
    ['q1', 'yes', 'not_counted', 'invalid']
  ];
  for (const [q, response, status, detail] of cases) {
    const round = await user('rankings/rounds', {nonce: nonce(), items: [A + ':' + q]});
    const result = await user('rankings/answers', {round: round.round, key: A + ':' + q, response});
    assert.equal(result.status, status, q + ' ' + JSON.stringify(response));
    if (status === 'counted') assert.equal(result.correct, detail, q + ' ' + JSON.stringify(response));
    else assert.equal(result.reason, detail, q + ' ' + JSON.stringify(response));
  }
  // The same pure functions grade in the browser; personal self-assessment stays available there.
  const q5 = {type: 'fill_blank', answer: ['马尔可夫性']};
  assert.equal(grading.grade(q5, ['一个解释']).ok, null);
  const me = (await user('rankings/accuracy?bankId=' + A)).me;
  assert.deepEqual([me.correct, me.attempts], [6, 9]);
});

test('R10 leaving the rankings hides results at once; late and absent-period answers never count', async t => {
  const {s, A, users} = await fixedSample(t);
  const ding = users.学员丁;
  const other = s.client();
  await other('login', {username: '学员丁', password: form.password});
  const pending = await ding('rankings/rounds', {nonce: nonce(), items: [A + ':q2']});
  const before = await users.学员甲('rankings/volume');
  assert.equal(before.total, 3);
  const settings = await other('rankings/settings');
  await other('rankings/settings', {enabled: false, version: settings.version});
  const after = await users.学员甲('rankings/volume?generation=' + before.generation);
  assert.equal(after.total, 2);
  assert.equal(after.reset, true, 'cursors from before the change restart at page one');
  assert.deepEqual(board(after.rows), [[1, '学员乙', 9, 12], [2, '学员甲', 7, 10]]);
  assert.deepEqual(board((await users.学员甲('rankings/accuracy?bankId=' + A)).rows).map(r => r[1]), ['学员甲', '学员乙', '学员丙']);
  // A late submission from the first device.
  assert.deepEqual(await ding('rankings/answers', {round: pending.round, key: A + ':q2', response: 'B'}),
    {status: 'not_counted', counted: false, reason: 'ranking_disabled'});
  // Practice while away: no round is registered.
  assert.deepEqual(await ding('rankings/rounds', {nonce: nonce(), items: [A + ':q2']}), {enabled: false});
  // The away user can still read the boards.
  assert.equal((await ding('rankings/accuracy?bankId=' + A)).total, 3);
  const off = await ding('rankings/settings');
  await ding('rankings/settings', {enabled: true, version: off.version});
  // The old round stays closed for scoring after re-joining.
  assert.equal((await ding('rankings/answers', {round: pending.round, key: A + ':q2', response: 'B'})).reason, 'participation_changed');
  const v = await ding('rankings/volume');
  assert.deepEqual(board(v.rows).find(r => r[1] === '学员丁'), [1, '学员丁', 10, 12], 'only the earlier results return');
});

test('R11 personal statistics, clearing, backups, legacy snapshots and the 5,000 cap leave rankings untouched', async t => {
  const {A, users} = await fixedSample(t);
  const jia = users.学员甲;
  const snapshot = async () => JSON.stringify([(await jia('rankings/volume')).rows, (await jia('rankings/accuracy?bankId=' + A)).rows]);
  const before = await snapshot();
  const key = A + ':q1';
  const history = Array.from({length: 5000}, (_, i) => ({t: i, k: key, c: A, id: 'q1', ty: 'true_false', ua: 'F', ca: 'F', ok: true}));
  const data = {stats: {[key]: {a: 999, c: 999, oc: {}}}, history, notes: {}, daily: {'2026-01-01': {[A]: {true_false: [999, 999]}}}, round: null};
  const {revision} = await jia('practice');
  const uid = (await jia('me')).user.uid;
  const saved = await jia('practice', {uid, revision, data});
  await jia('practice', {uid, revision: saved.revision, data: {stats: {}, history: [], notes: {}, daily: {}, round: null}});
  assert.equal(await snapshot(), before);
});

test('R12 only built-in and approved public banks count; versions and takedowns are respected', async t => {
  const s = setup(t);
  const owner = await s.owner(), author = await s.member('出题人', false);
  const {publicId: A, privateId} = await s.publish(owner, author, sampleBank('A', '题库 A'));
  const {id: pendingId} = await author('banks', sampleBank('P', '待审'), 201);
  await author('banks/' + pendingId + '/submit', {school: '北京大学', signed: false, version: 1});
  const user = await s.member('混合资格');
  const builtinKey = 'mao:' + (await firstId('mao'));
  const items = [builtinKey, A + ':q2', privateId + ':q2', pendingId + ':q2', 'unknown-bank:q2', A + ':missing'];
  const round = await user('rankings/rounds', {nonce: nonce(), items});
  assert.deepEqual(round.ineligible, {[privateId + ':q2']: 'not_public', [pendingId + ':q2']: 'not_public',
    'unknown-bank:q2': 'unknown_bank', [A + ':missing']: 'missing_question'});
  assert.equal((await user('rankings/answers', {round: round.round, key: privateId + ':q2', response: 'B'})).reason, 'not_public');
  assert.equal((await user('rankings/answers', {round: round.round, key: builtinKey, response: await correctAnswer('mao', builtinKey.split(':')[1])})).correct, true);
  // The author publishes a new version that changes q2's answer to C.
  const next = sampleBank('A', '题库 A');
  next.questions[1].answer = 'C';
  await author('banks/' + privateId + '/versions', {bank: next, note: '修正第二题', base: 1}, 201);
  await author('banks/' + privateId + '/submit', {school: '北京大学', signed: false, version: 2});
  const item = (await owner('owner/queue')).find(q => q.id === privateId);
  await owner('owner/review/' + privateId, {decision: 'approved', submitted: item.submitted, version: item.version});
  // The open round is graded against the version pinned when it started.
  assert.equal((await user('rankings/answers', {round: round.round, key: A + ':q2', response: 'B'})).correct, true);
  const fresh = await user('rankings/rounds', {nonce: nonce(), items: [A + ':q2']});
  assert.equal((await user('rankings/answers', {round: fresh.round, key: A + ':q2', response: 'C'})).correct, true);
  assert.equal((await user('rankings/accuracy?bankId=' + A)).me.attempts, 2);
  // Takedown: the bank disappears from the boards, the totals and the public catalogue.
  await play(user, A, 5, 0, 1);
  assert.equal((await user('rankings/volume')).me.attempts, 8);
  await owner('owner/public/' + A + '/takedown', {reason: '版权投诉'});
  await user('rankings/accuracy?bankId=' + A, undefined, 404);
  assert.deepEqual((await user('rankings/volume')).me, {correct: 1, attempts: 1, rank: 1, status: 'ranked'});
  assert.equal((await s.client()('public')).some(p => p.id === A), false);
  const late = await user('rankings/rounds', {nonce: nonce(), items: [A + ':q1']});
  assert.equal(late.ineligible[A + ':q1'], 'bank_unavailable');
  await owner('owner/public/' + A + '/restore', {});
  assert.equal((await user('rankings/volume')).me.attempts, 8, 'restoring neither loses nor duplicates results');
});

// Acceptance rework (blocker 16/27/28): v1 answer A, round registered, v2 changes it to B. A page
// that shows v2 sends v2's fingerprint; the server graded v1 before, so "B" was recorded as wrong
// while the page said correct. Now a page showing another version is told the answer does not count.
test('a page showing a newer version than the registered one never records a result', async t => {
  const s = setup(t);
  const owner = await s.owner(), author = await s.member('换版作者', false);
  const v1 = sampleBank('V', '换版题库');
  v1.questions[1].answer = 'A';
  const {publicId: V, privateId} = await s.publish(owner, author, v1);
  const user = await s.member('换版用户');
  const round = await user('rankings/rounds', {nonce: nonce(), items: [V + ':q2']});
  const v2 = sampleBank('V', '换版题库');
  v2.questions[1].answer = 'B';
  await author('banks/' + privateId + '/versions', {bank: v2, note: '改答案', base: 1}, 201);
  await author('banks/' + privateId + '/submit', {school: '北京大学', signed: false, version: 2});
  const item = (await owner('owner/queue')).find(q => q.id === privateId);
  await owner('owner/review/' + privateId, {decision: 'approved', submitted: item.submitted, version: item.version});
  const shown = {...v2.questions[1], options: v2.questions[1].options};
  const reply = await user('rankings/answers', {round: round.round, key: V + ':q2', response: 'B', fingerprint: grading.fingerprint(shown)});
  assert.deepEqual([reply.counted, reply.reason], [false, 'version_changed']);
  assert.equal((await user('rankings/accuracy?bankId=' + V)).me.attempts, 0, 'nothing recorded against v1');
  // The page that still shows v1 (matching fingerprint) is graded as before.
  const again = await user('rankings/rounds', {nonce: nonce(), items: [V + ':q2']});
  const shownV2 = await user('rankings/answers', {round: again.round, key: V + ':q2', response: 'B', fingerprint: grading.fingerprint(shown)});
  assert.equal(shownV2.correct, true, 'a round registered after v2 grades v2');
});

test('R13 restart, switching accounts, expired sessions and account deletion', async t => {
  const {s, A, users} = await fixedSample(t);
  s.restart();
  const v = await users.学员甲('rankings/volume');
  assert.equal(v.total, 3);
  // The X-Quiz-Uid guard stops a page that still shows another account.
  const yi = (await users.学员乙('me')).user.uid;
  await users.学员甲('rankings/volume', undefined, 401, {'X-Quiz-Uid': yi});
  // Expired sessions cannot read.
  const expire = new DatabaseSync(s.file);
  expire.prepare("UPDATE sessions SET expires=0 WHERE uid=(SELECT uid FROM users WHERE uid>1 ORDER BY uid LIMIT 1 OFFSET 1)").run();
  expire.close();
  await users.学员甲('rankings/volume', undefined, 401);
  const jia = s.client();
  await jia('login', {username: '学员甲', password: form.password});
  // Deleting an account with a rank removes it from every board and total.
  const ding = s.client();
  await ding('login', {username: '学员丁', password: form.password});
  await ding('account/delete', {confirm: 'DELETE', password: form.password});
  const after = await jia('rankings/volume');
  assert.deepEqual(board(after.rows), [[1, '学员乙', 9, 12], [2, '学员甲', 7, 10]]);
  assert.equal((await jia('rankings/accuracy?bankId=' + A)).rows.some(r => r.username === '学员丁'), false);
  const db = new DatabaseSync(s.file, {readOnly: true});
  assert.equal(db.prepare("SELECT count(*) AS n FROM ranking_facts f WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.uid=f.uid)").get().n, 0);
  db.close();
  assert.match(readFileSync(s.config.privacyJournal, 'utf8'), /account-deleted/);
});

test('R14 pauses, rollbacks and rate limits are reported separately and never double count', async t => {
  const s = setup(t);
  const user = await s.member('暂停');
  const id = await firstId('mao'), key = 'mao:' + id, answer = await correctAnswer('mao', id);
  const round = await user('rankings/rounds', {nonce: nonce(), items: [key]});
  s.config.rankingsPaused = true;
  const paused = await user('rankings/answers', {round: round.round, key, response: answer}, 503);
  assert.match(paused.error, /暂停/);
  // Practice keeps working while scoring is paused.
  const {revision} = await user('practice');
  const uid = (await user('me')).user.uid;
  await user('practice', {uid, revision, data: {stats: {}, history: [], notes: {}, daily: {}, round: null}});
  s.config.rankingsPaused = false;
  // A write that fails inside the transaction leaves nothing behind.
  const db = new DatabaseSync(s.file);
  db.exec("CREATE TRIGGER fail_totals BEFORE INSERT ON ranking_totals BEGIN SELECT RAISE(ABORT,'disk full'); END");
  await user('rankings/answers', {round: round.round, key, response: answer}, 500);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ranking_facts').get().n, 0);
  db.exec('DROP TRIGGER fail_totals');
  db.close();
  assert.equal((await user('rankings/answers', {round: round.round, key, response: answer})).status, 'counted');
  assert.equal((await user('rankings/answers', {round: round.round, key, response: answer})).status, 'duplicate');
  assert.equal((await user('rankings/accuracy?bankId=mao')).me.attempts, 1);
  // Closed rounds refuse new scoring but still confirm earlier results.
  await user('rankings/rounds/' + round.round + '/finish', {});
  assert.equal((await user('rankings/answers', {round: round.round, key, response: answer})).status, 'duplicate');
  const r2 = await user('rankings/rounds', {nonce: nonce(), items: [key, 'mao:' + raw('mao').questions[1].id]});
  await user('rankings/rounds/' + r2.round + '/finish', {});
  assert.equal((await user('rankings/answers', {round: r2.round, key, response: answer})).reason, 'round_closed');
});

test('R15 rebuilding totals from facts is exact; legacy history never grants results', async t => {
  const {s, owner, users, A} = await fixedSample(t);
  const db = new DatabaseSync(s.file);
  db.exec('UPDATE ranking_totals SET attempts=attempts+5, correct=correct+5');
  db.close();
  assert.equal((await owner('owner/rankings/verify')).consistent, false);
  const rebuilt = await owner('owner/rankings/rebuild', {});
  assert.equal(rebuilt.consistent, true);
  const v = await users.学员甲('rankings/volume');
  assert.deepEqual(board(v.rows), [[1, '学员乙', 9, 12], [1, '学员丁', 10, 12], [3, '学员甲', 7, 10]]);
  await users.学员甲('owner/rankings/verify', undefined, 403);
  // Importing an old practice backup gives nobody a ranking.
  const newcomer = await s.member('导入旧备份');
  const uid = (await newcomer('me')).user.uid;
  const history = [{t: 1, k: A + ':q1', c: A, id: 'q1', ty: 'true_false', ua: 'F', ca: 'F', ok: true}];
  await newcomer('practice', {uid, revision: 0, data: {stats: {[A + ':q1']: {a: 1, c: 1, oc: {}}}, history, notes: {}, daily: {}, round: null}});
  assert.equal((await newcomer('rankings/volume')).me.status, 'no_records');
});

// Acceptance 30: with one row per page, A was shown on page one, B then scored twice and
// page two (same cursor) showed A again while B was never seen; the cursor stayed 0.
test('paging restarts when a new result changes the order, and keeps going when it does not', async t => {
  const s = setup(t);
  const q = JSON.parse(readFileSync('banks/sizheng/mao.json')).questions.find(x => x.type === 'single_choice');
  const key = 'mao:' + q.id;
  const score = async who => {
    const {round} = await who('rankings/rounds', {nonce: nonce(), items: [key]});
    assert.equal((await who('rankings/answers', {round, key, response: q.answer})).status, 'counted');
  };
  const a = await s.member('翻页甲'), b = await s.member('翻页乙'), c = await s.member('翻页丙');
  await score(a); await score(a); await score(a); await score(b); await score(c);
  const first = await a('rankings/volume?size=1&page=0');
  assert.deepEqual(board(first.rows), [[1, '翻页甲', 3, 3]]);
  // B overtakes A between the two page requests.
  await score(b); await score(b); await score(b);
  const stale = await a('rankings/volume?size=1&page=1&generation=' + first.generation);
  assert.equal(stale.reset, true, 'a cursor from the old order is not reused');
  assert.equal(stale.page, 0);
  assert.deepEqual(board(stale.rows), [[1, '翻页乙', 4, 4]]);
  // Paging through the new order shows everyone exactly once.
  const seen = [...stale.rows];
  for (let page = 1; page < stale.total; page++) {
    const next = await a('rankings/volume?size=1&page=' + page + '&generation=' + stale.generation);
    assert.equal(next.reset, false);
    seen.push(...next.rows);
  }
  assert.deepEqual(board(seen), [[1, '翻页乙', 4, 4], [2, '翻页甲', 3, 3], [3, '翻页丙', 1, 1]]);
  // A result that moves nobody keeps the cursor valid: B extends the lead.
  await score(b);
  const steady = await a('rankings/volume?size=1&page=1&generation=' + stale.generation);
  assert.equal(steady.reset, false);
  assert.deepEqual(board(steady.rows), [[2, '翻页甲', 3, 3]]);
  // A tie changes the shared rank, which is an order change too.
  await score(c); await score(c);
  const tied = await a('rankings/volume?size=1&page=2&generation=' + steady.generation);
  assert.equal(tied.reset, true);
  const all = await a('rankings/volume?size=10');
  assert.deepEqual(board(all.rows), [[1, '翻页乙', 5, 5], [2, '翻页甲', 3, 3], [2, '翻页丙', 3, 3]]);
  // The cursor belongs to one board: the accuracy board never accepts the volume cursor.
  const acc = await a('rankings/accuracy?bankId=mao&size=1&page=1&generation=' + all.generation);
  assert.equal(acc.reset, true);
});

// Acceptance 28: a malformed ordering or matching response used to be graded as wrong.
test('ordering and matching: malformed or unfinished responses are not scored, valid ones are graded', () => {
  const opts = [{label: 'A', text: '2'}, {label: 'B', text: '1'}, {label: 'C', text: '3'}];
  const ordering = {type: 'ordering', question: '从小到大排序', options: opts, answer: ['B', 'A', 'C']};
  const matching = {type: 'matching', question: '配对', prompts: ['1+2', '1+1'], options: opts, answer: ['C', 'A']};
  const g = grading.strictGrade;
  assert.deepEqual(g(ordering, ['B', 'A', 'C']), {ok: true, reason: ''});
  assert.deepEqual(g(ordering, ['A', 'B', 'C']), {ok: false, reason: ''});
  for (const bad of [['A', 'A', 'C'], ['B', 'A', 'Z'], ['B', 'A'], 'BAC', [1, 2, 3], null]) assert.equal(g(ordering, bad).ok, null, JSON.stringify(bad));
  assert.deepEqual(g(ordering, ['B', '', 'C']), {ok: null, reason: 'empty'});
  assert.deepEqual(g(matching, ['C', 'A']), {ok: true, reason: ''});
  assert.deepEqual(g(matching, ['A', 'A']), {ok: false, reason: ''}, 'matching may reuse an option');
  for (const bad of [['C'], ['C', 'Q'], ['C', 7], {0: 'C', 1: 'A'}]) assert.equal(g(matching, bad).ok, null, JSON.stringify(bad));
  assert.equal(g(matching, ['C', '']).reason, 'empty');
});
