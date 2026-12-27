// Page flows for the fourth independent acceptance (Quiz-PR6-R4.md), in the simulated pages of
// tests/ranking-site.mjs. Each block failed on 95ee814 (fe8f523 merged with 923b714) and passes
// after the fix. node tests/acceptance4-ui.mjs after installing linkedom.
import assert from 'node:assert/strict';
import { app, api, register, page, until, wait, window_online, board, answerNow, password } from './ranking-site.mjs';

const ready = async site => { await until(() => site.QL.rankings.state.settings, 'settings'); return site; };
const start = (site, n = 3) => site.QL.quiz.start({courses: ['mao'], types: ['single_choice'], limit: n});
const goto = (site, hash) => { site.location.hash = hash; site.QL.render(); };
const answer = site => { const q = answerNow(site); site.QL.quiz.next(); return q; };
const end = async site => {
  if (!site.QL.quiz.round || site.QL.quiz.summary) return;
  goto(site, '#quiz'); site.click('[data-act=end]'); await wait(30);
  if (site.$('confirmSheet').open) site.$('confirmYes').onclick();
  await until(() => !site.QL.quiz.round || site.QL.quiz.summary, 'round ended');
};
const synced = site => until(() => site.QL.community.syncStatus() === '已同步', 'synced', 600);
const change = async (cookie, enabled) => {
  const {version} = (await api('rankings/settings', cookie)).value;
  assert.equal((await api('rankings/settings', cookie, {enabled, version})).value.enabled, enabled);
};
// Each block runs in order and stops the file on the first failure. ACC4_ALL=1 runs every block and
// reports each (used to record which blocks fail on the commit before the fix).
const failures = [];
async function block(name, fn) {
  if (!process.env.ACC4_ALL) return fn();
  try { await fn(); console.log('PASS', name); } catch (e) { failures.push(name); console.log('FAIL', name, '-', e.message.split('\n')[0]); }
}
const fail = (site, paths) => { site.fail = (path, method) => paths.some(p => p === '*' || path === p || (p.endsWith('/') && path.startsWith(p))) && (method !== 'GET' || paths.includes('*')); };

// R10 (pack: delayed.log). The setting and the registration are both late. Another device leaves
// and rejoins while this page answers. The setting read afterwards must not vouch for the
// answers: before the fix the page filled it into the round and the answer counted (0/0 → 1/1).
await block('delayed', async () => {
  const cookie = await register('设置迟到页');
  const {cookie: other} = await api('login', '', {username: '设置迟到页', password});
  let releaseSettings; const settingsHeld = new Promise(r => { releaseSettings = r; });
  let failRounds = true;
  const s = await page('#home', cookie, 'host', {
    gate: (path, phase) => path === '/api/rankings/settings' && phase === 'before' ? settingsHeld : null,
    fail: path => failRounds && path === '/api/rankings/rounds'});
  await change(other, false);
  const r = start(s, 1); goto(s, '#quiz');
  answerNow(s);
  await wait(200);
  await change(other, true);
  releaseSettings();
  await until(() => s.QL.rankings.state.settings?.version === 2, 'setting read late');
  assert.notEqual(r.rk?.pv, 2, 'the late setting is not written into the round');
  failRounds = false;
  window_online(s);
  await wait(1300);
  assert.equal((await board(cookie)).attempts, 0, 'still 0/0');
});

// R05 (pack: cached.log). This page stays on the home page with the setting it read first.
// Another device leaves and joins again. Rounds this page starts afterwards count straight
// away (before the fix: 0/0 until the account page was visited), and the page learns the new
// setting from the registration reply.
await block('cached', async () => {
  const cookie = await register('缓存设置页');
  const {cookie: other} = await api('login', '', {username: '缓存设置页', password});
  const s = await ready(await page('#home', cookie));
  const known = s.QL.rankings.state.settings.version;
  await change(other, false); await change(other, true);
  await wait(20);
  for (let k = 0; k < 2; k++) {
    const r = start(s); goto(s, '#quiz');
    await until(() => r.rk?.id || r.rk?.closed, 'registered');
    answer(s); answer(s); answer(s);
    await end(s);
  }
  await until(async () => (await board(cookie)).attempts === 6, 'two rounds counted', 400);
  assert.equal((await board(cookie)).correct, 6);
  assert.notEqual(s.QL.rankings.state.settings.version, known, 'the page refreshed its setting');
});

// R14 (pack: shared-round.log). Two devices continue one round while scoring is down and answer
// different questions, then both close. A later page delivers both answers: 2/2, not 1/1.
await block('shared-round', async () => {
  const cookie = await register('同轮分题页');
  const {cookie: other} = await api('login', '', {username: '同轮分题页', password});
  const a = await ready(await page('#quiz', cookie));
  fail(a, ['/api/rankings/answers']);
  const r = start(a); goto(a, '#quiz');
  await until(() => r.rk?.id, 'A registered');
  await synced(a);
  const b = await ready(await page('#quiz', other));
  fail(b, ['/api/rankings/answers']);
  await until(() => b.QL.quiz.round?.rk?.id === r.rk.id, 'B resumed the same round');
  b.QL.quiz.next();
  const qa = answerNow(a), qb = answerNow(b);
  assert.notEqual(qa.key, qb.key);
  await end(a); await end(b);
  await synced(a); await synced(b);
  await wait(300); await synced(a); await synced(b);
  fail(a, ['*']); fail(b, ['*']);                      // both pages closed
  const c = await ready(await page('#home', cookie));
  await until(async () => (await board(cookie)).attempts === 2, 'both answers delivered', 600);
  assert.equal((await board(cookie)).correct, 2);
  void c;
});

// R14 (pack: round-limit.log). 21 one-question rounds while scoring is down; the page closes. A
// later page delivers all 21 (before the fix the account copy kept 20 and the 21st was lost
// while the summary said it was saved).
await block('round-limit', async () => {
  const cookie = await register('二十一轮页');
  const s = await ready(await page('#quiz', cookie));
  fail(s, ['/api/rankings/answers']);
  for (let k = 0; k < 21; k++) {
    window_online(s);                                  // cut the scoring backoff short (as a reconnect does)
    const r = start(s, 1); goto(s, '#quiz');
    await until(() => r.rk?.id, 'registered ' + k);
    answerNow(s);
    await end(s);
    await synced(s);
  }
  assert.equal(((await api('practice', cookie)).value.data.rankPending || []).length, 21, 'all 21 kept with the account');
  fail(s, ['*']);
  const later = await ready(await page('#home', cookie));
  await until(async () => (await board(cookie)).attempts === 21, '21 delivered', 1500);
  void later;
});

// R14: past what the account copy can hold, the summary warns instead of saying "you may leave".
await block('capacity', async () => {
  const cookie = await register('代存超额页');
  const {value: {user}} = await api('login', '', {username: '代存超额页', password});
  // Registered rounds whose answers this page cannot deliver either (scoring is down).
  const entry = i => ({n: 'full-' + String(i).padStart(4, '0') + 'abcdef', id: 'rr-' + crypto.randomUUID(), pv: 0, s: Date.now() + i, closed: true, q: {['mao:q' + i]: 'A'}, fp: {}, res: {}});
  await api('practice/ops', cookie, {uid: user.uid, revision: 0, ops: [{id: 'fill-000001', t: Date.now(), type: 'rank-pending', list: Array.from({length: 100}, (_, i) => entry(i))}]});
  const s = await ready(await page('#quiz', cookie, 'host', {fail: (path, method) => method !== 'GET' && (path === '/api/rankings/answers' || path.startsWith('/api/rankings/rounds/'))}));
  assert.equal(s.QL.rankings.pendingList().length, 100, 'the page holds the account\'s unconfirmed rounds');
  const r = start(s, 1); goto(s, '#quiz');
  await until(() => r.rk?.id, 'registered');
  answerNow(s);
  await end(s);
  await until(() => s.QL.rankings.cloudFull(), 'the account copy reports it is full', 600);
  s.QL.render(true);
  assert.doesNotMatch(s.text(), /可以离开本页/);
  assert.match(s.text(), /请勿关闭本页/);
});

// R11 (pack: legacy-guest.log, legacy-off.log). An older page imported a backup and saved its
// round without the import mark. This page resumes it and hands it in: personal practice only.
await block('legacy-import', async () => {
  const cookie = await register('旧版导入页');
  const {value: {user}} = await api('login', '', {username: '旧版导入页', password});
  const s = await ready(await page('#home', cookie));
  const r = start(s); s.QL.quiz.round = null;              // a round the account never held
  const old = JSON.parse(JSON.stringify(r));
  old.rk = {n: 'legacy' + Date.now().toString(36), q: {}, res: {}};   // what an older page left in it
  const {value: {revision}} = await api('practice', cookie);
  await api('practice', cookie, {uid: user.uid, revision, data: {stats: {}, history: [], notes: {}, daily: {}, round: old}});
  const again = await ready(await page('#quiz', cookie));
  assert.equal(again.QL.quiz.round.rk.imported, true);
  goto(again, '#quiz'); answer(again); answer(again); answer(again);
  await end(again); await wait(300);
  assert.equal(again.calls.filter(p => p === '/api/rankings/rounds').length, 0, 'never registered');
  assert.equal((await board(cookie)).attempts, 0, 'stays 0/0');
});

// 16 (pack: version-single.log, version-longnote.log). An old draft handed in alone shows why it is
// not graded and where it is kept, with no self-assessment buttons; the note is untouched.
await block('version-single', async () => {
  const site = await page('#home');
  const r = start(site, 1), k = r.items[0], q = site.QL.catalog.question(k), was = q.answer;
  site.QL.store.setNote(k, 'a'.repeat(19995));
  site.QL.quiz.setDraft(k, [was]);
  q.answer = q.options.map(o => o.label ?? o).find(l => l !== was);
  site.QL.quiz.restore(); goto(site, '#quiz');
  site.click('[data-act=submit]');
  await wait(50);
  assert.equal(site.document.querySelectorAll('[data-act=judge]').length, 0, 'no self-assessment');
  assert.match(site.text(), /未判分/);
  assert.match(site.text(), /旧版作答/);
  assert.equal(site.QL.store.note(k).length, 19995, 'the long note is untouched');
  assert.equal(site.QL.store.unscored(k).length, 1);
  assert.ok(site.document.getElementById('oldAnswers'), 'the kept answer is shown with the question');
});

if (failures.length) { console.log('Failed blocks:', failures.join(', ')); app.close(); process.exit(1); }
console.log('Acceptance 4 DOM flows passed: late setting, cached setting, shared round, 21 rounds, capacity warning, legacy import, old draft alone.');
app.close();
