// Regression flows for the second independent recheck (Quiz-Recheck.md, groups 1–5), in the same
// simulated pages as tests/rankings-ui.mjs. Each block failed on c823ad9 and passes after the fix.
// node tests/recheck-ui.mjs after installing linkedom.
import assert from 'node:assert/strict';
import { app, api, register, page, until, wait, window_online, board, answerNow, password, singles } from './ranking-site.mjs';

const gate = () => { let open; const p = new Promise(r => { open = r; }); return {p, open}; };
const ready = async site => { await until(() => site.QL.rankings.state.settings, 'settings'); return site; };
const start = (site, n = 3) => site.QL.quiz.start({courses: ['mao'], types: ['single_choice'], limit: n});
const draft = site => { const q = site.QL.quiz.current(); assert.ok(site.QL.quiz.setDraft(q.key, [q.answer])); site.QL.quiz.next(); return q; };
const answer = site => { const q = answerNow(site); site.QL.quiz.next(); return q; };
const end = async site => { if (!site.QL.quiz.round || site.QL.quiz.summary) return; goto(site, '#quiz'); site.click('[data-act=end]'); await wait(30); if (site.$('confirmSheet').open) site.$('confirmYes').onclick(); await until(() => !site.QL.quiz.round || site.QL.quiz.summary, 'round ended'); };
const synced = site => until(() => site.QL.community.syncStatus() === '已同步', 'synced', 600);
const goto = (site, hash) => { site.location.hash = hash; site.QL.render(); };
const registrations = site => site.calls.filter(p => p === '/api/rankings/rounds').length;

// Group 1 (R04, 27, 29): device A's registration is held; device B resumes the same synced round,
// both answer the same question and B finishes. When A's held registration finally lands, the
// client never asks for a new round id: the same round stays 1/1. Only a round the user starts
// counts again.
{
  const cookie = await register('续练同轮');
  const a = await ready(await page('#quiz', cookie));
  const held = gate();
  a.gate = (path, phase) => path === '/api/rankings/rounds' && phase === 'before' ? (a.gate = null, held.p) : null;
  const r = start(a); a.QL.render();
  await synced(a);
  assert.equal((await api('practice', cookie)).value.data.round.rk.n, r.rk.n, 'the synced round carries its nonce');
  const {cookie: other} = await api('login', '', {username: '续练同轮', password});
  const b = await page('#quiz', other);
  await until(() => b.QL.quiz.round?.rk?.id, 'B registered the resumed round');
  assert.equal(b.QL.quiz.round.rk.n, r.rk.n);
  const qa = answer(a), qb = answer(b);
  assert.equal(qa.key, qb.key);
  await until(() => b.QL.quiz.round.rk.res[qb.key]?.s === 'counted', 'B counted');
  await end(b);
  await until(() => b.calls.some(p => p.endsWith('/finish')), 'B finished');
  held.open();
  await wait(600);
  assert.equal(r.rk.n, b.QL.quiz.round?.rk?.n ?? r.rk.n, 'A kept the nonce');
  const sentA = a.calls.filter(p => p === '/api/rankings/rounds').length;
  assert.ok(sentA <= 1, 'A never registers a fresh round for the same exercise (' + sentA + ')');
  assert.deepEqual([(await board(cookie)).attempts, (await board(cookie)).correct], [1, 1]);
  // A new round started by the user counts again.
  const fresh = start(b, 1); goto(b, '#quiz');
  await until(() => fresh.rk?.id, 'new round registered');
  assert.notEqual(fresh.rk.n, r.rk.n);
  answer(b);
  await until(async () => (await board(cookie)).attempts === 2, 'user-started round counts');
}

// Group 2a (R10, R11, 26–29): two answers are picked (kept as drafts), a backup is exported, the
// round is handed in and scores 2/2. The backup is imported again and handed in once more with no
// new input: the imported round is personal only, never registered, and the board stays 2/2.
{
  const cookie = await register('导入旧草稿');
  const s = await ready(await page('#quiz', cookie));
  const r = start(s, 2); goto(s, '#quiz');
  await until(() => r.rk?.id, 'registered');
  draft(s); draft(s);
  const exported = JSON.parse(JSON.stringify(s.QL.store.exportAll()));
  assert.equal(Object.keys(exported.data.round.drafts || {}).length, 2, 'the backup keeps the two drafts');
  await end(s);
  await until(async () => (await board(cookie)).attempts === 2, 'first hand-in scores');
  await synced(s);
  s.QL.quiz.round = null; s.QL.store.clearAll(); await synced(s);
  s.QL.store.importAll(s.QL.store.preflight(exported).normalized); await synced(s);
  const again = await page('#quiz', cookie);
  await wait(200);
  const marked = again.QL.quiz.round?.rk?.imported;
  await end(again);
  await wait(400);
  assert.deepEqual([(await board(cookie)).attempts, (await board(cookie)).correct], [2, 2], 'still 2/2');
  assert.equal(marked, true, 'the resumed round was marked as imported');
  assert.equal(registrations(again), 0, 'an imported round is never registered');
  assert.equal(again.calls.includes('/api/rankings/answers'), false);
  assert.deepEqual([(await board(cookie)).attempts, (await board(cookie)).correct], [2, 2], 'still 2/2');
}

// Group 2b: device A holds old settings while device B turns participation off. A's registration
// fails for a while, A finishes three answers; B turns participation back on; A reconnects. The
// registration carries the participation version the answers were given under, so nothing counts.
{
  const cookie = await register('跨设备关闭');
  const a = await ready(await page('#quiz', cookie));
  a.fail = path => path === '/api/rankings/rounds';
  const r = start(a); goto(a, '#quiz');
  await until(() => a.calls.includes('/api/rankings/rounds'), 'registration tried');
  const v1 = (await api('rankings/settings', cookie)).value.version;
  const off = (await api('rankings/settings', cookie, {enabled: false, version: v1})).value;
  answer(a); answer(a); answer(a);
  await end(a);
  await api('rankings/settings', cookie, {enabled: true, version: off.version});
  a.fail = null; window_online(a);
  await until(() => Object.values(r.rk.res).length === 3 && Object.values(r.rk.res).every(x => x.s === 'not_counted'), 'answers settled', 600);
  assert.ok(Object.values(r.rk.res).every(x => x.r === 'participation_changed'));
  assert.equal((await board(cookie)).attempts, 0, 'stays 0/0');
}

// Group 3 (R10, 30, 31): a board reply that arrives after the user left and came back is dropped;
// the page reads again and never shows a member who opted out in the meantime.
{
  const member = await register('迟到退出甲');
  const key = 'mao:' + singles[0].id;
  const {value: rr} = await api('rankings/rounds', member, {nonce: 'late' + Date.now(), items: [key]});
  await api('rankings/answers', member, {round: rr.round, key, response: singles[0].answer});
  const b = await page('#rankings', await register('迟到查看乙'));
  await until(() => b.text().includes('迟到退出甲'), 'member visible');
  goto(b, '#home');
  const held = gate(); let reached = false;
  b.gate = (path, phase) => path.startsWith('/api/rankings/accuracy') && phase === 'after' ? (b.gate = null, reached = true, held.p) : null;
  goto(b, '#rankings');
  await until(() => reached, 'old read answered by the server');
  goto(b, '#home');
  const prefs = (await api('rankings/settings', member)).value;
  await api('rankings/settings', member, {enabled: false, version: prefs.version});
  const reads = b.calls.filter(p => p.startsWith('/api/rankings/accuracy')).length;
  goto(b, '#rankings');
  await until(() => b.calls.filter(p => p.startsWith('/api/rankings/accuracy')).length > reads, 'read again on re-entry');
  held.open();
  await wait(300);
  assert.doesNotMatch(b.text(), /迟到退出甲/, 'the late reply is ignored');
}

// Group 3b: a bank switch starts a new generation (no "order changed" notice) and a late
// accuracy reply never replaces the volume board the user switched to.
{
  const b = await page('#rankings', await register('换库查看'));
  await until(() => b.document.querySelector('#rankBank'), 'bank picker');
  const pick = id => { const el = b.document.querySelector('#rankBank'); for (const o of el.querySelectorAll('option')) o.toggleAttribute('selected', o.value === id); assert.equal(el.value, id); el.dispatchEvent(new b.Event('change', {bubbles: true})); };
  pick('xi');
  await until(() => b.QL.rankings.state.data?.bankId === 'xi', 'xi board');
  assert.equal(b.document.querySelector('.rank-reset'), null, 'switching bank is not an order change');
  const held = gate(); let reached = false;
  b.gate = (path, phase) => path.startsWith('/api/rankings/accuracy') && phase === 'after' ? (b.gate = null, reached = true, held.p) : null;
  pick('mao');
  await until(() => reached, 'mao read answered');
  b.click('[data-act=rank-tab][data-arg=volume]');
  await until(() => b.QL.rankings.state.data?.kind === 'volume', 'volume board');
  held.open();
  await wait(300);
  assert.equal(b.QL.rankings.state.tab, 'volume');
  assert.equal(b.QL.rankings.state.data.kind, 'volume', 'the late accuracy reply is dropped');
}

// Group 5a (R01): participation settings arrive slowly. The notice shows before the first
// question and the first correct answer still counts, without pressing "知道了".
{
  const cookie = await register('慢网首答', false);
  const held = gate();
  const s = await page('#home', cookie, 'host', {gate: (path, phase) => path === '/api/rankings/settings' && phase === 'before' ? held.p : null});
  assert.equal(s.QL.rankings.state.settings, null, 'settings still loading');
  const r = start(s, 1); goto(s, '#quiz');
  assert.match(s.text(), /默认参与排行榜/, 'notice before the first question');
  answerNow(s);
  setTimeout(() => { s.gate = null; held.open(); }, 400);
  await until(async () => (await board(cookie)).attempts === 1, 'first answer counted', 600);
  assert.ok(r.rk.id);
}

// Group 5b (R14): scoring is down when the round ends and the tab is closed. The pending answers
// were saved with the account, so a new tab sends them; the summary does not say "you may leave"
// until the personal copy is saved.
{
  const cookie = await register('关闭标签');
  const s = await ready(await page('#quiz', cookie));
  s.force503 = true;
  const r = start(s); goto(s, '#quiz');
  await until(() => r.rk?.id, 'registered');
  answer(s); answer(s); answer(s);
  await end(s);
  await synced(s);
  s.QL.render(true);
  assert.match(s.text(), /3 题的排名待确认：个人记录与待交答案已保存到账号/);
  assert.equal((await api('practice', cookie)).value.data.rankPending.length, 1, 'the account copy keeps the pending answers');
  s.force503 = true; s.gate = () => new Promise(() => {});   // the tab is gone
  const next = await page('#home', cookie);
  await until(async () => (await board(cookie)).attempts === 3, 'sent from a new tab', 600);
  assert.equal((await board(cookie)).correct, 3);
  await until(async () => ((await api('practice', cookie)).value.data.rankPending || []).length === 0, 'cleared once sent', 600);
  void next;
}

// Group 5c (R14, 31): a reload of the same tab honours the scoring Retry-After; logging out
// removes the pending answers from this tab's session storage.
{
  const cookie = await register('刷新等待');
  const s = await ready(await page('#quiz', cookie));
  const r = start(s); goto(s, '#quiz');
  await until(() => r.rk?.id, 'registered');
  s.limit429 = 5;
  answer(s);
  await until(() => (s.limited || []).length === 1, '429');
  await synced(s);
  s.gate = () => new Promise(() => {});   // the old page is reloaded away
  const again = await page('#quiz', cookie, 'host', {session: s.session});
  await wait(1200);
  assert.equal(again.calls.filter(p => p === '/api/rankings/answers').length, 0, 'no scoring request before Retry-After after a reload');
  again.limit429 = 5;
  assert.ok(again.QL.rankings.pendingList().length || Object.keys(again.QL.quiz.round.rk.q).length, 'the answer is still owed');
  await end(again);
  await until(() => again.session.keys().some(k => k.startsWith('quiz-ledger.rank-outbox.')), 'queued in this tab');
  goto(again, '#account');
  again.click('[data-act="logout"]');
  await until(() => again.reload, 'reload after logout');
  // The answers themselves leave the tab; only the server's wait time stays, so signing in again
  // does not cut a Retry-After short. It holds no answer content.
  assert.deepEqual(again.session.keys().filter(k => k.startsWith('quiz-ledger.rank-outbox.')), [], 'nothing pending is kept for the next person on this tab');
  assert.ok(again.session.keys().filter(k => k.startsWith('quiz-ledger.rank-')).every(k => /^quiz-ledger\.rank-wait\.\d+$/.test(k) && /^\d+$/.test(again.session.getItem(k))));
}

console.log('Recheck DOM flows passed: same round on two devices, imported rounds, participation version, late board replies, bank switch, slow settings, closed tab, Retry-After on reload and logout.');
app.close();
