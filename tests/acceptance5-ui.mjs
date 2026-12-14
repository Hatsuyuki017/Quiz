// Page flows for the fifth independent acceptance (Quiz-PR6-R5.md), in the simulated pages of
// tests/ranking-site.mjs. Each block reproduces a failure on fbfec0b and passes after the fix.
// Run: node tests/acceptance5-ui.mjs (after installing linkedom).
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
const failures = [];
async function block(name, fn) {
  if (!process.env.ACC5_ALL) return fn();
  try { await fn(); console.log('PASS', name); } catch (e) { failures.push(name); console.log('FAIL', name, '-', e.message.split('\n')[0]); }
}
const fail = (site, paths) => { site.fail = (path, method) => paths.some(p => p === '*' || path === p || (p.endsWith('/') && path.startsWith(p))) && (method !== 'GET' || paths.includes('*')); };

// R10 (pack: latency-control.log, in-flight.log). A registration sent while opted out is held
// in transit until after another device rejoins. The answer given while away stays 0/0.
await block('latency-control', async () => {
  const cookie = await register('在途延迟页');
  const {cookie: other} = await api('login', '', {username: '在途延迟页', password});
  let release; const held = new Promise(r => { release = r; });
  let sent = false;
  const s = await ready(await page('#home', cookie, 'host', {
    gate: (path, phase) => path === '/api/rankings/rounds' && phase === 'before' && !sent ? (sent = true, held) : null}));
  await change(other, false);
  start(s, 3); goto(s, '#quiz');
  await until(() => sent, 'registration sent');
  answerNow(s);
  await wait(80);
  await change(other, true);
  await wait(80);
  release();
  await wait(350);
  assert.equal((await board(cookie)).attempts, 0, 'delayed registration from opt-out period stays 0/0');
});

// R05 (pack: cached-off.log). This page cached enabled:false while opted out. Another device
// rejoins; rounds started directly from home refresh settings and count 6/6 without visiting #account.
await block('cached-off', async () => {
  const cookie = await register('缓存关闭页');
  const {cookie: other} = await api('login', '', {username: '缓存关闭页', password});
  await change(other, false);
  const s = await ready(await page('#home', cookie));
  assert.equal(s.QL.rankings.state.settings.enabled, false);
  await change(other, true);
  for (let k = 0; k < 2; k++) {
    const r = start(s); goto(s, '#quiz');
    await until(() => r.rk?.id, 'refreshed and registered round ' + (k + 1));
    answer(s); answer(s); answer(s);
    await end(s);
  }
  await until(async () => (await board(cookie)).attempts === 6, 'both rounds counted', 500);
  assert.equal((await board(cookie)).correct, 6);
});

// R14 (pack: first-A.log). Two devices share a round while scoring is 503 and answer different
// questions; both save to the account copy. Device A reconnects first with only 1 local item and
// must deliver both answers (2/2) instead of closing the round after its own 1 item.
await block('first-back-A', async () => {
  const cookie = await register('甲先恢复页');
  const {cookie: other} = await api('login', '', {username: '甲先恢复页', password});
  const a = await ready(await page('#quiz', cookie));
  fail(a, ['/api/rankings/answers']);
  const r = start(a); goto(a, '#quiz');
  await until(() => r.rk?.id, 'A registered');
  await synced(a);
  const b = await ready(await page('#quiz', other));
  fail(b, ['/api/rankings/answers']);
  await until(() => b.QL.quiz.round?.rk?.id === r.rk.id, 'B resumed same round');
  b.QL.quiz.next();
  const qa = answerNow(a), qb = answerNow(b);
  assert.notEqual(qa.key, qb.key);
  await end(a); await synced(a);
  await end(b); await synced(b);
  await until(async () => {
    const rp = (await api('practice', other)).value.data?.rankPending || [];
    return rp.reduce((n, x) => n + Object.keys(x.q).length, 0) === 2;
  }, 'account holds both pending answers');
  // Device A recovers first while B is still offline.
  a.fail = null;
  window_online(a);
  await until(async () => (await board(cookie)).attempts === 2, 'A delivers both answers before closing', 600);
  await synced(a);
  assert.equal((await board(cookie)).correct, 2);
  assert.equal(((await api('practice', other)).value.data?.rankPending || []).length, 0);
});

// 13-15 (pack: next-clear.log, next-import.log). Tab A has held draft edits while Tab B clears
// or imports. Once Tab A adopts the cloud copy, its active round updates so Next never resurrects old drafts.
await block('late-next-clear-and-import', async () => {
  for (const mode of ['clear', 'import']) {
    const cookie = await register('翻页复活_' + mode);
    const {cookie: other} = await api('login', '', {username: '翻页复活_' + mode, password});
    let release; let held = null;
    const a = await ready(await page('#home', cookie, 'host', {
      gate: (path, phase) => path === '/api/practice/ops' && phase === 'before' && held ? held : null}));
    const r = start(a, 5); goto(a, '#quiz');
    await synced(a);
    const snap = JSON.parse(JSON.stringify(a.QL.store.exportAll()));
    const b = await ready(await page('#home', other));
    await until(() => b.QL.quiz.round, 'B loaded round');
    // Hold A's draft sync while A makes two draft edits.
    held = new Promise(res => { release = res; });
    const q1 = a.QL.quiz.current();
    a.QL.quiz.setDraft(q1.key, [q1.answer]);
    a.QL.quiz.next();
    const q2 = a.QL.quiz.current();
    a.QL.quiz.setDraft(q2.key, [q2.answer]);
    assert.equal(Object.keys(a.QL.quiz.round.drafts).length, 2);
    // B performs clear or import and syncs.
    if (mode === 'clear') { b.QL.store.clearAll(); b.QL.quiz.round = null; }
    else { b.QL.store.importAll(snap); }
    await synced(b);
    // Release A's earlier edits; A adopts cloud state.
    held = null; release();
    await wait(1700);
    await synced(a);
    if (mode === 'clear') {
      assert.equal(a.QL.quiz.round, null, 'A cleared active round after adopting clear');
      assert.equal(a.QL.quiz.next(), false, 'next is a no-op with no round');
    } else {
      assert.equal(a.QL.quiz.round.rk.imported, true, 'A adopted imported round');
      assert.equal(Object.keys(a.QL.quiz.round.drafts).length, 0, 'A dropped stale drafts');
      a.QL.quiz.next();
      await wait(1700);
      await synced(a);
    }
    const cloud = (await api('practice', other)).value.data;
    if (mode === 'clear') assert.equal(cloud.round, null, 'cloud round stays cleared');
    else {
      assert.equal(cloud.round.rk.imported, true, 'cloud round stays imported');
      assert.equal(Object.keys(cloud.round.drafts || {}).length, 0, 'no resurrected drafts in cloud');
    }
  }
});

// 13 (pack: initial-failure.log). When initial GET /api/question-templates fails with 503,
// importing a backup with templates must abort cleanly without confirming or sending practice alone.
await block('initial-failure', async () => {
  const cookie = await register('模板首读失败页');
  const {value: {user}} = await api('login', '', {username: '模板首读失败页', password});
  const tpl = {schema: 'quiz-ledger/template@1', name: '测试模板', required: ['tags'], defaults: {id: 'Q1', unit: 'U1', type: 'true_false', question: '示例题干', answer: true}};
  await api('practice', cookie, {uid: user.uid, revision: 0, data: {stats: {}, history: [], notes: {'mao:judge-mao-9': 'old note'}, daily: {}, round: null}});
  await api('question-templates', cookie, {uid: user.uid, revision: 0, data: [tpl]});
  const s = await page('#home', cookie, 'host', {fail: (path, method) => path === '/api/question-templates' && method === 'GET'});
  assert.match(s.QL.community.syncStatus(), /尚未读完/);
  const incoming = JSON.stringify({app: 'quiz-ledger', version: 1, data: {stats: {}, history: [], daily: {}, notes: {'mao:judge-mao-9': 'proposed note'}, round: null, prefs: {questionTemplates: []}}});
  s.click('[data-act=open-settings]');
  s.$('backupText').value = incoming;
  s.click('[data-act=import-paste]');
  await wait(120);
  assert.ok(!s.$('confirmSheet').open, 'confirmation does not open when cloud data is not fully loaded');
  assert.equal((await api('practice', cookie)).value.data.notes['mao:judge-mao-9'], 'old note');
  assert.deepEqual((await api('question-templates', cookie)).value.data.map(x => x.name), ['测试模板']);
});

if (failures.length) { console.log('Failed blocks:', failures.join(', ')); app.close(); process.exit(1); }
console.log('Acceptance 5 DOM flows passed: latency-control, cached-off, first-back-A, late-next clear/import, initial-failure.');
app.close();
