// Page flows for the third independent acceptance (Quiz-PR6-Acceptance.md), in the simulated
// pages of tests/ranking-site.mjs. Each block failed on b5c2684 and passes after the fix.
// node tests/acceptance3-ui.mjs after installing linkedom.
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
const toggle = async site => { goto(site, '#account'); await until(() => site.document.querySelector('.ranking-switch [data-act=rank-toggle]'), 'switch'); site.click('.ranking-switch [data-act=rank-toggle]'); await site.confirm(); };

// Group 2 (R04): device B resumes the round A is answering. A's answer counts; B leaves the
// rankings and joins again, then answers the same question. The round keeps its identity and
// nothing counts twice: 1/1. Only a round the learner starts counts again.
{
  const cookie = await register('切换同轮');
  const a = await ready(await page('#quiz', cookie));
  const r = start(a); goto(a, '#quiz');
  await until(() => r.rk?.id, 'A registered');
  await synced(a);
  const {cookie: other} = await api('login', '', {username: '切换同轮', password});
  const b = await ready(await page('#quiz', other));
  await until(() => b.QL.quiz.round?.rk?.id, 'B resumed');
  const before = {n: b.QL.quiz.round.rk.n, id: b.QL.quiz.round.rk.id};
  answerNow(a);
  await until(async () => (await board(cookie)).attempts === 1, 'A counted');
  for (let i = 0; i < 2; i++) { await toggle(b); await wait(100); }
  assert.equal(b.QL.rankings.state.settings.enabled, true);
  goto(b, '#quiz');
  const rk = b.QL.quiz.round.rk;
  assert.deepEqual({n: rk.n, id: rk.id}, before, 'leaving and joining again keeps the round');
  answerNow(b);
  await wait(400);
  assert.deepEqual([(await board(cookie)).attempts, (await board(cookie)).correct], [1, 1], 'still 1/1');
  const fresh = start(b, 1); goto(b, '#quiz');
  await until(() => fresh.rk?.id, 'new round');
  answerNow(b);
  await until(async () => (await board(cookie)).attempts === 2, 'a new round counts');
}

// Group 3 (R14), found by the pack's two-rounds case under load: two devices each start their
// own round in the same millisecond. They stay two ranking rounds; the page sends the round's
// own identity with its start time.
{
  const cookie = await register('同毫秒两轮');
  const {cookie: other} = await api('login', '', {username: '同毫秒两轮', password});
  const a = await ready(await page('#home', cookie)), b = await ready(await page('#home', other));
  // Pin each page's clock (its own Date in its own context) to the same instant while starting.
  const pin = (site, t) => site.QL.quiz.start.constructor('t', 'var real = Date.now; Date.now = function () { return t; }; return function () { Date.now = real; };')(t);
  const t0 = Date.now(), undoA = pin(a, t0), undoB = pin(b, t0);
  const ra = start(a, 1), rb = start(b, 1);
  undoA(); undoB();
  assert.equal(ra.started, rb.started, 'same start time');
  goto(a, '#quiz'); goto(b, '#quiz');
  await until(() => ra.rk?.id && rb.rk?.id, 'both registered');
  assert.notEqual(ra.rk.id, rb.rk.id, 'two practice rounds are two ranking rounds');
  assert.equal(typeof ra.rid, 'string');
  assert.equal(ra.rk.r, ra.rid);
}

// Group 4 (16): the quiz page no longer promises grading by the new version for a draft written
// before the answer changed, since handing it in unchanged keeps it ungraded (pack: single.log).
{
  const site = await page('#home');
  const r = start(site, 1), k = r.items[0], q = site.QL.catalog.question(k), was = q.answer;
  site.QL.quiz.setDraft(k, [was]);
  q.answer = q.options.map(o => o.label ?? o).find(l => l !== was);
  site.QL.quiz.restore(); goto(site, '#quiz');
  assert.match(site.text(), /草稿写于此题改答案之前/, 'banner for the old draft');
  assert.doesNotMatch(site.text(), /将按新版判分；不想做/);
  site.QL.quiz.setDraft(k, [q.answer]);                     // chosen again on the new version
  goto(site, '#quiz');
  assert.match(site.text(), /将按新版判分/);
}

// Group 2 (R11): an imported round keeps its "imported" mark through leaving and joining again.
{
  const cookie = await register('导入后切换');
  const s = await ready(await page('#quiz', cookie));
  const r = start(s); goto(s, '#quiz');
  await until(() => r.rk?.id, 'registered');
  const exported = JSON.parse(JSON.stringify(s.QL.store.exportAll()));
  s.QL.store.importAll(s.QL.store.preflight(exported).normalized); await synced(s);
  const again = await ready(await page('#quiz', cookie));
  assert.equal(again.QL.quiz.round.rk.imported, true);
  for (let i = 0; i < 2; i++) { await toggle(again); await wait(100); }
  assert.equal(again.QL.quiz.round.rk.imported, true, 'the mark survives the toggle');
  goto(again, '#quiz'); answer(again); answer(again); answer(again);
  await end(again); await wait(300);
  assert.equal(again.calls.filter(p => p === '/api/rankings/rounds').length, 0);
  assert.equal((await board(cookie)).attempts, 0);
}

// Group 3 (R14): two rounds end while scoring is down. After reconnecting, the first round's
// finish reply is slow and the second round's answers still fail; a second reconnect arrives in
// between. The second round must stay queued (locally and with the account) and count later: 6/6.
{
  const cookie = await register('同页两轮');
  const s = await ready(await page('#quiz', cookie));
  s.force503 = true;
  const ids = [];
  for (let k = 0; k < 2; k++) {
    const r = start(s); goto(s, '#quiz');
    await until(() => r.rk?.id, 'registered');
    ids.push(r.rk.id);
    answer(s); answer(s); answer(s);
    await end(s);
  }
  await synced(s);
  let finishing = 0, holdSecond = true;
  s.force503 = false;
  s.respond = (path, method) => holdSecond && path === '/api/rankings/answers' && method === 'POST' && s.lastBody?.round === ids[1]
    ? new Response(JSON.stringify({error: 'test outage'}), {status: 503}) : null;
  s.gate = (path, phase) => /\/finish$/.test(path) && phase === 'before' ? (finishing++, wait(490)) : null;
  window_online(s);
  await until(() => finishing > 0, 'first round finishing');
  window_online(s);
  await wait(1100);
  assert.equal((await board(cookie)).attempts, 3, 'the first round is in');
  assert.equal(s.QL.rankings.pendingList().length, 1, 'the second round is still queued');
  await synced(s);
  assert.equal(((await api('practice', cookie)).value.data.rankPending || []).length, 1, 'and kept with the account');
  holdSecond = false; s.gate = null;
  window_online(s);
  await until(async () => (await board(cookie)).attempts === 6, 'both rounds delivered', 800);
}

// Group 3 (R14): the first read of the practice record fails and scoring is down. The summary
// must not say the answers are saved or that the page may be left.
{
  const cookie = await register('首读失败');
  const s = await page('#quiz', cookie, 'host', {fail: (path, method) => (path === '/api/practice' && method === 'GET') || path === '/api/rankings/answers'});
  await ready(s);
  assert.match(s.QL.community.syncStatus(), /尚未读完/);
  const r = start(s); goto(s, '#quiz');
  await until(() => r.rk?.id, 'registered');
  answer(s); answer(s); answer(s);
  await end(s);
  s.QL.render(true);
  assert.doesNotMatch(s.text(), /可以离开本页/);
  assert.match(s.text(), /请勿关闭本页/);
}

// Remaining edge: registration answered 429 with Retry-After 5 s. No registration is sent again
// before it expires, whether from the timer, the end of the round or a reload of the tab.
{
  const cookie = await register('登记限流');
  const s = await ready(await page('#quiz', cookie));
  const sent = [];
  s.respond = path => path === '/api/rankings/rounds' && sent.push(Date.now()) && s.limitRounds
    ? new Response(JSON.stringify({error: '请求过多', retryAfter: 5}), {status: 429, headers: {'Retry-After': '5'}}) : null;
  s.limitRounds = true;
  const r = start(s); goto(s, '#quiz');
  await until(() => sent.length === 1, 'first registration');
  answer(s); answer(s); answer(s);
  await end(s);
  const again = await page('#quiz', cookie, 'host', {session: s.session});
  again.respond = s.respond;
  await wait(1500);
  assert.equal(sent.length, 1, 'no registration before Retry-After (' + sent.map(t => t - sent[0]) + ')');
  void r;
}

// Remaining edge (R10): after leaving on another device, the board and the account page show
// the switch as "not taking part".
{
  const cookie = await register('远端退出');
  const s = await ready(await page('#home', cookie));
  const v = (await api('rankings/settings', cookie)).value.version;
  await api('rankings/settings', cookie, {enabled: false, version: v});
  goto(s, '#rankings');
  await until(() => s.document.querySelector('.ranking-switch'), 'board switch');
  await until(() => s.text().includes('当前：已退出排行榜'), 'board switch follows the other device');
  goto(s, '#home');
  const back = (await api('rankings/settings', cookie)).value.version;
  await api('rankings/settings', cookie, {enabled: true, version: back});
  goto(s, '#account');
  await until(() => s.text().includes('当前：参与排行榜'), 'account switch follows too');
}

console.log('Acceptance 3 DOM flows passed: toggle keeps the round, same-millisecond rounds stay apart, old-draft banner, import mark survives, two rounds after reconnects, first-read failure, registration Retry-After and remote opt-out.');
app.close();
