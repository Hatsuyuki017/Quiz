// Page flows for the sixth independent acceptance (Quiz-PR6-R6.md), in the simulated pages of
// tests/ranking-site.mjs. Every block reproduces a failure on 7f9bc40 and passes after the fix.
// Run: node tests/acceptance6-ui.mjs (after installing linkedom). Pass ACC6_ALL=1 to run every block.
import assert from 'node:assert/strict';
import { app, api, register, page, until, wait, window_online, board, answerNow, password } from './ranking-site.mjs';

const ready = async site => { await until(() => site.QL.rankings.state.settings, 'settings'); return site; };
const start = (site, n = 3) => site.QL.quiz.start({courses: ['mao'], types: ['single_choice'], limit: n});
const goto = (site, hash) => { site.location.hash = hash; site.QL.render(); };
const end = async site => {
  if (!site.QL.quiz.round || site.QL.quiz.summary) return;
  goto(site, '#quiz'); site.click('[data-act=end]'); await wait(30);
  if (site.$('confirmSheet').open) site.$('confirmYes').onclick();
  await until(() => !site.QL.quiz.round || site.QL.quiz.summary, 'round ended');
};
const synced = site => until(() => site.QL.community.syncStatus() === '已同步', 'synced', 700);
const change = async (cookie, enabled) => {
  const {version} = (await api('rankings/settings', cookie)).value;
  assert.equal((await api('rankings/settings', cookie, {enabled, version})).value.enabled, enabled);
};
const fail = (site, paths) => { site.fail = (path, method) => paths.some(p => p === '*' || path === p || (p.endsWith('/') && path.startsWith(p))) && (method !== 'GET' || paths.includes('*')); };
const failures = [];
async function block(name, fn) {
  if (!process.env.ACC6_ALL) return fn();
  try { await fn(); console.log('PASS', name); } catch (e) { failures.push(name); console.log('FAIL', name, '-', e.message.split('\n')[0]); }
}

// 14/15/R04/R14 (tworounds/trace-2.log). Deterministic ordering: Device A starts round A and syncs
// (rev 1); Device B starts round B (distinct ID) and syncs (rev 2, cloud now holds round B).
// Device A answers with scoring 503, triggers merged sync and reads round B from GET /api/practice.
// Routine sync must NOT switch A from round A to round B; nor may A finishing round A wipe B mid-round.
await block('tworounds-deterministic', async () => {
  const cookie = await register('确定双轮页');
  const {cookie: other} = await api('login', '', {username: '确定双轮页', password});
  const a = await ready(await page('#home', cookie));
  const b = await ready(await page('#home', other));
  fail(a, ['/api/rankings/answers']);
  fail(b, ['/api/rankings/answers']);

  const rA = start(a, 3); goto(a, '#quiz');
  await until(() => rA.rk?.id, 'A registered');
  await synced(a);
  const rB = start(b, 3); goto(b, '#quiz');
  await until(() => rB.rk?.id, 'B registered');
  await synced(b);
  assert.notEqual(rA.rk.id, rB.rk.id, 'two independent ranking rounds must start with distinct IDs');
  const idA = rA.rk.id, idB = rB.rk.id;
  assert.equal((await api('practice', other)).value.data.round.rk.id, idB, 'cloud holds B round before A answers');

  // Deterministic trace-2.log ordering: hold A's draft ops (older op.t) until B syncs a newer
  // draft (newer at > A's op.t), so the server rejects A's round op as stale while keeping cloud
  // round = idB. A then fetches GET /api/practice, reads idB, and MUST keep its own idA.
  let aAdopted = false, releaseA, heldA = null, opsHeld = false;
  const origAdoptA = a.QL.app.syncAdopted;
  a.QL.app.syncAdopted = async () => { await origAdoptA(); aAdopted = true; };
  heldA = new Promise(res => { releaseA = res; });
  a.gate = (path, phase) => path === '/api/practice/ops' && phase === 'before' && heldA ? (opsHeld = true, heldA) : null;
  const qa1 = a.QL.quiz.current(); a.QL.quiz.setDraft(qa1.key, [qa1.answer]); a.QL.quiz.next();
  const qa2 = a.QL.quiz.current(); a.QL.quiz.setDraft(qa2.key, [qa2.answer]); a.QL.quiz.next();
  await until(() => opsHeld, 'A draft ops queued and held', 500);
  await wait(30);
  // B writes a newer draft on idB so cloud data.round stays idB with at > A's op.t.
  const qb1 = b.QL.quiz.current(); b.QL.quiz.setDraft(qb1.key, [qb1.answer]); b.QL.quiz.next();
  await synced(b);
  assert.equal((await api('practice', other)).value.data.round.rk.id, idB, 'cloud still holds B round with newer timestamp');
  heldA = null; releaseA();
  await until(() => aAdopted, 'A ran adopt while cloud held B round', 500);
  assert.equal(a.QL.quiz.round.rk.id, idA, 'routine sync must not switch A to B round mid-practice');
  assert.equal(Object.keys(a.QL.quiz.round.drafts).length, 2, 'A keeps its 2 drafts');

  // A answers Q3 and finishes (cloud round becomes null) while B is still mid-round on idB.
  const qa3 = a.QL.quiz.current(); a.QL.quiz.setDraft(qa3.key, [qa3.answer]);
  await end(a);
  await synced(a);
  assert.equal((await api('practice', other)).value.data.round, null, 'cloud round cleared after A finished');

  // B now edits Q2 mid-round, triggers merged adopt while cloud round is null, and must keep idB.
  let bAdopted = false;
  const origAdoptB = b.QL.app.syncAdopted;
  b.QL.app.syncAdopted = async () => { await origAdoptB(); bAdopted = true; };
  const qb2 = b.QL.quiz.current(); b.QL.quiz.setDraft(qb2.key, [qb2.answer]); b.QL.quiz.next();
  await until(() => bAdopted, 'B ran adopt while cloud round was null', 500);
  assert.equal(b.QL.quiz.round?.rk?.id, idB, 'B keeps its own active round after A finished');
  const qb3 = b.QL.quiz.current(); b.QL.quiz.setDraft(qb3.key, [qb3.answer]);
  await end(b);
  await synced(b);

  const cloud = (await api('practice', other)).value.data;
  assert.equal(cloud.history.length, 6, 'personal history has all 6 answers');
  assert.equal(cloud.rankPending.length, 2, 'cloud holds both independent pending rounds');
  assert.equal(cloud.rankPending.reduce((n, x) => n + Object.keys(x.q).length, 0), 6);

  // Third device recovers with scoring available -> 6/6, and duplicate re-submission does not double count.
  const c = await ready(await page('#home', other));
  await until(async () => (await board(cookie)).attempts === 6, 'both rounds scored 6/6', 600);
  assert.equal((await board(cookie)).correct, 6);
  const dup = await api('rankings/answers', cookie, {round: idA, key: qa1.key, response: qa1.answer});
  assert.equal(dup.value.status, 'duplicate');
  assert.equal((await board(cookie)).attempts, 6);
  void c;
});

// R14 (offline-A.log, offline-B.log). Registration fails with 503; two devices answer different
// questions and finish. Both A-first and B-first recovery register the original fixed item list
// and score 2/2, without not_in_round, while post-finish answers stay rejected.
await block('offline-start-A-and-B', async () => {
  for (const side of ['A', 'B']) {
    const cookie = await register('未登记恢复_' + side);
    const {cookie: other} = await api('login', '', {username: '未登记恢复_' + side, password});
    const noScoring = (path, method) => (path === '/api/rankings/rounds' || path === '/api/rankings/answers') && method !== 'GET';
    const a = await ready(await page('#home', cookie, 'host', {fail: noScoring}));
    const r = start(a, 3); goto(a, '#quiz');
    await wait(80);
    await synced(a);
    assert.equal(r.rk.id, null, 'round stays unregistered while rounds endpoint returns 503');
    const b = await ready(await page('#quiz', other, 'host', {fail: noScoring}));
    await until(() => b.QL.quiz.round?.rk?.n === r.rk.n, 'B loaded same unregistered round');
    assert.equal(b.QL.quiz.round.rk.id, null, 'B also sees unregistered round');
    const q1 = a.QL.quiz.current();
    a.QL.quiz.setDraft(q1.key, [q1.answer]);
    b.QL.quiz.next();
    const q2 = b.QL.quiz.current();
    assert.notEqual(q1.key, q2.key);
    b.QL.quiz.setDraft(q2.key, [q2.answer]);
    const q3Key = r.items.find(k => k !== q1.key && k !== q2.key);
    await end(a); await synced(a);
    await end(b); await synced(b);
    await until(async () => ((await api('practice', other)).value.data?.rankPending || []).reduce((n, x) => n + Object.keys(x.q).length, 0) === 2, '2 pending answers saved');

    const first = side === 'A' ? a : b;
    const second = side === 'A' ? b : a;
    first.fail = null;
    window_online(first);
    await until(async () => (await board(cookie)).attempts === 2, side + '-first recovers 2/2', 600);
    await synced(first);
    assert.equal((await board(cookie)).correct, 2);

    // Second device reconnecting afterwards must not double count, and Q3 stays round_closed.
    second.fail = null;
    window_online(second);
    await wait(300);
    await synced(second);
    assert.equal((await board(cookie)).attempts, 2);
    const closedCheck = await api('rankings/rounds', cookie, {nonce: r.rk.n, items: r.items});
    assert.equal(closedCheck.value.stale, true);
    const lateQ3 = await api('rankings/answers', cookie, {round: closedCheck.value.round, key: q3Key, response: 'A'});
    assert.equal(lateQ3.value.reason, 'round_closed');
  }
});

// 14/15/R14 (active.log). Mid-round before hand-in, two pages on the same registered round each
// submit one answer while scoring is 503, then close. A third device recovers both answers and scores 2/2.
await block('active-parallel-and-healthy', async () => {
  for (const mode of ['parallel', 'healthy']) {
    const cookie = await register('未交卷双端_' + mode);
    const {cookie: other} = await api('login', '', {username: '未交卷双端_' + mode, password});
    const a = await ready(await page('#home', cookie));
    if (mode === 'parallel') fail(a, ['/api/rankings/answers']);
    const r = start(a, 3); goto(a, '#quiz');
    await until(() => r.rk?.id, 'round registered');
    await synced(a);
    const b = await ready(await page('#quiz', other));
    if (mode === 'parallel') fail(b, ['/api/rankings/answers']);
    await until(() => b.QL.quiz.round?.rk?.id === r.rk.id, 'B opened same round');
    b.QL.quiz.next();
    await synced(b);

    const qa = answerNow(a); await synced(a);
    const qb = answerNow(b); await synced(b);
    assert.notEqual(qa.key, qb.key);
    const beforeC = (await api('practice', other)).value.data;
    assert.deepEqual(Object.keys(beforeC.round.answers).sort(), [qa.key, qb.key].sort(), mode + ': both answers preserved in active round');
    if (mode === 'parallel') {
      assert.deepEqual(Object.keys(beforeC.round.rk.q).sort(), [qa.key, qb.key].sort(), 'both pending answers preserved in active round');
    }

    const c = await ready(await page('#quiz', other));
    await until(async () => (await board(cookie)).attempts === 2, mode + ': C recovers 2/2', 600);
    await end(c);
    await synced(c);
    assert.deepEqual([ (await board(cookie)).correct, (await board(cookie)).attempts ], [2, 2]);
  }
});

// R05/R10 (slow-pref.log). Remote rejoined before new round start; settings fetch is slow (~300ms).
// Picking options (drafts only) before settings return and submitting after must count 3/3 for both
// cached-off and cached-on, while showing the checking banner. Submitting before settings return
// stays personal-only (0/0), and rounds begun before rejoin stay 0/0.
await block('slow-pref-off-and-on', async () => {
  for (const cachedOn of [false, true]) {
    const cookie = await register('慢设置点选_' + (cachedOn ? 'on' : 'off'));
    const {cookie: other} = await api('login', '', {username: '慢设置点选_' + (cachedOn ? 'on' : 'off'), password});
    let s;
    if (!cachedOn) {
      await change(other, false);
      s = await ready(await page('#home', cookie));
      assert.equal(s.QL.rankings.state.settings.enabled, false);
      await change(other, true);
    } else {
      s = await ready(await page('#home', cookie));
      assert.equal(s.QL.rankings.state.settings.enabled, true);
      await change(other, false);
      await change(other, true);
    }
    let release; const held = new Promise(res => { release = res; });
    s.gate = (path, phase) => path === '/api/rankings/settings' && phase === 'before' ? held : null;
    const r = start(s, 3); goto(s, '#quiz');
    await wait(60);
    const q1 = s.QL.quiz.current();
    s.QL.quiz.setDraft(q1.key, [q1.answer]);
    assert.ok(s.document.querySelector('.ranking-checking'), 'checking banner visible while verifying setting');
    s.gate = null; release();
    await until(() => r.rk?.id, 'round registered after settings returned', 500);
    s.QL.quiz.answer(q1.answer); s.QL.quiz.next();
    answerNow(s); s.QL.quiz.next();
    answerNow(s);
    await end(s);
    await until(async () => (await board(cookie)).attempts === 3, 'all 3 answers counted', 500);
    assert.equal((await board(cookie)).correct, 3);
  }
  // Control: submitting BEFORE slow settings return keeps personal practice only (no retroactive backfill).
  const cookie2 = await register('慢设置先提交');
  const {cookie: other2} = await api('login', '', {username: '慢设置先提交', password});
  await change(other2, false);
  const s2 = await ready(await page('#home', cookie2));
  await change(other2, true);
  let release2; const held2 = new Promise(res => { release2 = res; });
  s2.gate = (path, phase) => path === '/api/rankings/settings' && phase === 'before' ? held2 : null;
  start(s2, 3); goto(s2, '#quiz');
  await wait(40);
  answerNow(s2); // Submitted BEFORE settings returned!
  s2.gate = null; release2();
  await wait(250);
  await end(s2);
  await wait(200);
  assert.equal(s2.QL.store.history().length, 1);
  assert.equal((await board(cookie2)).attempts, 0, 'submitting before verification does not backfill');
});

// 13-15 (adopt-clear/import slow and 503). From stale op until adopt completes, clicking Next must
// never resurrect old drafts; pending-restore status is shown on 503; real new note edits survive.
await block('adopt-delay-slow-and-503', async () => {
  for (const action of ['clear', 'import']) {
    for (const mode of ['slow', '503']) {
      const cookie = await register('延迟采纳_' + action + '_' + mode);
      const {cookie: other} = await api('login', '', {username: '延迟采纳_' + action + '_' + mode, password});
      let releaseOps, heldOps = null, releaseGet, heldGet = null, getStarted = false, failGetOnce = mode === '503';
      const a = await ready(await page('#home', cookie));
      const r = start(a, 5); goto(a, '#quiz');
      await synced(a);
      const snap = JSON.parse(JSON.stringify(a.QL.store.exportAll()));
      const b = await ready(await page('#home', other));
      await until(() => b.QL.quiz.round, 'B loaded round');

      a.gate = (path, phase) => {
        if (path === '/api/practice/ops' && phase === 'before' && heldOps) return heldOps;
        if (path === '/api/practice' && phase === 'before') {
          getStarted = true;
          if (heldGet) return heldGet;
        }
        return null;
      };
      heldOps = new Promise(res => { releaseOps = res; });
      const q1 = a.QL.quiz.current(); a.QL.quiz.setDraft(q1.key, [q1.answer]); a.QL.quiz.next();
      const q2 = a.QL.quiz.current(); a.QL.quiz.setDraft(q2.key, [q2.answer]);
      if (action === 'clear') { b.QL.store.clearAll(); b.QL.quiz.round = null; }
      else { b.QL.store.importAll(snap); }
      await synced(b);

      if (mode === 'slow') heldGet = new Promise(res => { releaseGet = res; });
      if (mode === '503') a.fail = (path, method) => {
        if (path === '/api/practice' && method === 'GET' && failGetOnce) { failGetOnce = false; return true; }
        return false;
      };
      heldOps = null; releaseOps();
      await until(() => getStarted, 'A started GET /api/practice', 500);
      if (mode === 'slow') {
        a.QL.quiz.next();
        heldGet = null; releaseGet();
      } else {
        await wait(120);
        assert.notEqual(a.QL.community.syncStatus(), '已同步', '503 adopt failure must not show synced');
        assert.match(a.QL.community.syncStatus(), /待恢复|同步冲突/);
        a.QL.quiz.next();
      }
      await synced(a);
      if (action === 'import' && a.QL.quiz.round) { a.QL.quiz.next(); await wait(1700); await synced(a); }
      const cloud = (await api('practice', other)).value.data;
      if (action === 'clear') assert.equal(cloud.round, null, action + '/' + mode + ': round stays cleared');
      else {
        assert.equal(cloud.round?.rk?.imported, true, action + '/' + mode + ': round stays imported');
        assert.equal(Object.keys(cloud.round?.drafts || {}).length, 0, action + '/' + mode + ': 0 drafts');
      }
    }
  }
});

// 13-14 (preflight-failure.log, second-retry.log, second-practice.log).
// 1. After initial GET /api/practice fails and ensureLoaded recovers it, preflight diff recomputes accurately.
// 2. After refused combined import with failed practice or template read-back, a second import blocks while
//    503 persists and once recovered restores both halves so safety backup & combined write stay complete.
await block('preflight-retry-and-template-second', async () => {
  const tpl = {schema: 'quiz-ledger/template@1', name: '测试模板', required: ['tags'], defaults: {id: 'Q1', unit: 'U1', type: 'true_false', question: '示例题干', answer: true}};
  const qKey = 'mao:judge-mao-9';

  // Part A: preflight-failure
  {
    const cookie = await register('补读预检页');
    const {value: {user}} = await api('login', '', {username: '补读预检页', password});
    await api('practice', cookie, {uid: user.uid, revision: 0, data: {stats: {}, history: [], notes: {[qKey]: 'old note'}, daily: {}, round: null}, templates: {revision: 0, data: [tpl]}});
    let failFirst = true;
    const s = await page('#home', cookie, 'host', {fail: (path, method) => path === '/api/practice' && method === 'GET' && failFirst ? (failFirst = false, true) : false});
    assert.match(s.QL.community.syncStatus(), /尚未读完/);
    const incoming = JSON.stringify({app: 'quiz-ledger', version: 1, data: {stats: {}, history: [], daily: {}, notes: {}, round: null, prefs: {questionTemplates: []}}});
    s.click('[data-act=open-settings]');
    s.$('backupText').value = incoming;
    s.click('[data-act=import-paste]');
    await until(() => s.$('confirmSheet').open, 'confirm dialog opens after ensureLoaded');
    assert.match(s.$('confirmText').textContent, /1 条现有笔记将被移除/, 'preflight recomputed against recovered cloud notes');
  }

  // Part B: second-retry (template read-back 503) & second-practice (practice read-back 503)
  for (const mode of ['retry', 'practice']) {
    const cookie = await register('二次导入_' + mode);
    const {value: {user}} = await api('login', '', {username: '二次导入_' + mode, password});
    await api('practice', cookie, {uid: user.uid, revision: 0, data: {stats: {}, history: [], notes: {[qKey]: 'old note'}, daily: {}, round: null}, templates: {revision: 0, data: [tpl]}});
    const s = await ready(await page('#home', cookie));
    let failReadBack = true;
    s.respond = (path, method) => {
      if (path === '/api/practice' && method === 'POST') return new Response(JSON.stringify({error: '容量不足'}), {status: 413});
      if (mode === 'retry' && path === '/api/question-templates' && method === 'GET' && failReadBack) return new Response(JSON.stringify({error: '模板读失败'}), {status: 503});
      if (mode === 'practice' && path === '/api/practice' && method === 'GET' && failReadBack) return new Response(JSON.stringify({error: '练习读失败'}), {status: 503});
      return null;
    };
    const firstBackup = JSON.stringify({app: 'quiz-ledger', version: 1, data: {stats: {}, history: [], daily: {}, notes: {[qKey]: 'proposed note'}, round: null, prefs: {questionTemplates: []}}});
    s.click('[data-act=open-settings]');
    s.$('backupText').value = firstBackup;
    s.click('[data-act=import-paste]');
    await s.confirm();
    // saveFile falls back in linkedom without Blob; accept the no-safety confirmation so import proceeds to 413.
    await wait(30);
    if (s.$('confirmSheet').open) s.$('confirmYes').onclick();
    await until(() => /未恢复/.test(s.QL.community.syncStatus()), 'unrestored status shown', 500);

    // While 503 still active, a second import must be explicitly blocked (no confirm dialog).
    const secondBackup = JSON.stringify({app: 'quiz-ledger', version: 1, data: {stats: {}, history: [], daily: {}, notes: {[qKey]: 'second note'}, round: null, prefs: {questionTemplates: [{...tpl, name: 'second template'}]}}});
    s.click('[data-act=open-settings]');
    s.$('backupText').value = secondBackup;
    s.click('[data-act=import-paste]');
    await wait(120);
    assert.ok(!s.$('confirmSheet').open, mode + ': second import blocked while cloud read-back still fails');

    // Network recovers: second import restores cloud originals before confirming, and saves both halves together.
    failReadBack = false;
    s.respond = null;
    s.click('[data-act=import-paste]');
    await until(() => s.$('confirmSheet').open, mode + ': confirm opens after cloud recovery', 500);
    // Before user clicks Confirm, QL.store.exportAll() (used for safety download) must hold real cloud originals!
    const preConfirm = s.QL.store.exportAll();
    assert.equal(preConfirm.data.notes[qKey], 'old note', mode + ': safety copy holds cloud original note');
    assert.deepEqual([...preConfirm.data.prefs.questionTemplates.map(x => x.name)], ['测试模板'], mode + ': safety copy holds cloud original template');
    s.$('confirmYes').onclick();
    await wait(30);
    if (s.$('confirmSheet').open) s.$('confirmYes').onclick();
    await until(() => !s.$('sheet').open, mode + ': import started and closed settings sheet', 300);
    await synced(s);
    assert.equal((await api('practice', cookie)).value.data.notes[qKey], 'second note');
    assert.deepEqual((await api('question-templates', cookie)).value.data.map(x => x.name), ['second template']);
  }
});

if (failures.length) { console.log('Failed blocks:', failures.join(', ')); app.close(); process.exit(1); }
console.log('Acceptance 6 DOM flows passed: tworounds-deterministic, offline-start-A/B, active-parallel/healthy, slow-pref-off/on, adopt-delay-slow/503, preflight-retry/template-second.');
app.close();
