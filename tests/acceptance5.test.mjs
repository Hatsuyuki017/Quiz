// Regression tests for the fifth independent acceptance (Quiz-PR6-R5.md) and additional edge cases
// caught during source audit. Each scenario reproduces a failure on fbfec0b and passes after the fix.
// Page flows: tests/acceptance5-ui.mjs. Synthetic accounts and temporary databases only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createContext, runInContext } from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config.mjs';
import { token, digest, vault } from '../server/secrets.mjs';
import { createBackup, restoreBackup, verifyRestore } from '../tools/backup.mjs';

const origin = 'https://acceptance5.test';
const password = 'acceptance five ' + token().slice(0, 8);
function setup(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ql-acc5-'));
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
const singles = JSON.parse(readFileSync('banks/sizheng/mao.json', 'utf8')).questions.filter(q => q.type === 'single_choice');
const nonce = () => 'n' + token().slice(0, 14);
const practiceId = () => 'p' + token().slice(0, 14);

/* ---- section 1: restore verification high-water mark, error locking, and UID non-reuse ---- */

async function recoverySite(t) {
  const root = mkdtempSync(join(tmpdir(), 'ql-acc5-restore-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const data = join(root, 'data');
  mkdirSync(data);
  const env = {DATA_KEY: token(), BACKUP_KEY: token()};
  const activation = token();
  const config = {...readConfig({DATA_KEY: env.DATA_KEY, OWNER_SETUP_HASH: digest(activation), APP_ORIGIN: origin}), privacyJournal: join(data, 'privacy.jsonl')};
  const app = createApp(join(data, 'ledger.sqlite'), config);
  const call = async (target, path, cookie = '', body) => {
    const res = await target.fetch(new Request(origin + '/api/' + path, {method: body === undefined ? 'GET' : 'POST',
      headers: {origin, cookie, 'Content-Type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)}));
    return {status: res.status, value: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] || cookie};
  };
  const q = singles[0], key = 'mao:' + q.id, cookies = {};
  for (const name of ['正常者', '已退出者', '已注销者']) {
    cookies[name] = (await call(app, 'register', '', {username: name, password})).cookie;
    const r = (await call(app, 'rankings/rounds', cookies[name], {nonce: nonce(), items: [key]})).value;
    assert.equal((await call(app, 'rankings/answers', cookies[name], {round: r.round, key, response: q.answer})).value.correct, true);
  }
  const optOut = async name => {
    const {version} = (await call(app, 'rankings/settings', cookies[name])).value;
    assert.equal((await call(app, 'rankings/settings', cookies[name], {enabled: false, version})).status, 200);
  };
  const remove = async name => assert.equal((await call(app, 'account/delete', cookies[name], {confirm: 'DELETE', password})).status, 200);
  const backup = await createBackup({data, out: join(root, 'copies'), env});
  const open = to => createApp(join(to, 'ledger.sqlite'), {...config, privacyJournal: join(to, 'privacy.jsonl')});
  const look = async to => {
    const copy = open(to);
    try {
      const normal = await call(copy, 'login', '', {username: '正常者', password});
      const deleted = await call(copy, 'login', '', {username: '已注销者', password});
      const board = normal.status === 200 ? await call(copy, 'rankings/volume', normal.cookie) : null;
      return {login: normal.status, deletedLogin: deleted.status, visible: board?.value.rows?.map(r => r.username) ?? null};
    } finally { copy.close(); }
  };
  return {root, data, env, config, activation, app, call, cookies, optOut, remove, backup, open, look, liveDb: join(data, 'ledger.sqlite')};
}

test('verify persists the highest observed trusted sequence and never downgrades on repeat verify (repeat-verify)', async t => {
  const site = await recoverySite(t);
  await site.optOut('已退出者');
  await site.remove('已注销者');
  site.app.close();
  const stale = join(site.root, 'stale');
  // Restored offline using an older monitor sample 0.
  restoreBackup({input: site.backup.file, to: stale, journal: join(site.root, 'no-events'), expectSeq: 0, env: site.env});
  // Verify with the final stopped sequence 2 fails and records 2 as the high-water target.
  const first = verifyRestore({data: stale, expectSeq: 2, env: site.env});
  assert.equal(first.ok, false);
  assert.equal(first.latestSeq, 2);
  assert.equal((await site.look(stale)).login, 503);
  // Repeating default verify (no args) or passing a lower --expect-seq 0 must NOT downgrade or reopen.
  const repeated = verifyRestore({data: stale, env: site.env});
  assert.equal(repeated.ok, false);
  assert.equal(repeated.latestSeq, 2);
  assert.equal((await site.look(stale)).login, 503);
  const downgraded = verifyRestore({data: stale, expectSeq: 0, env: site.env});
  assert.equal(downgraded.ok, false);
  assert.equal(downgraded.latestSeq, 2);
  assert.equal((await site.look(stale)).login, 503);
});

test('verify re-locks an already-verified copy when reading liveDb, key or ciphertext throws (verify-io)', async t => {
  const site = await recoverySite(t);
  const to = join(site.root, 'cutover');
  restoreBackup({input: site.backup.file, to, journal: site.config.privacyJournal, liveDb: site.liveDb, env: site.env});
  assert.equal(verifyRestore({data: to, env: site.env}).ok, true);
  assert.equal((await site.look(to)).login, 200);
  await site.optOut('已退出者');
  await site.remove('已注销者');
  site.app.close();
  renameSync(site.liveDb, site.liveDb + '.offline');
  // Explicit unreadable --live-db throws, and the candidate copy must be locked again.
  assert.throws(() => verifyRestore({data: to, liveDb: site.liveDb, env: site.env}));
  assert.equal((await site.look(to)).login, 503, 'unreadable explicit liveDb re-locks the copy');
  // Re-open on a fresh complete restore, then test invalid DATA_KEY throw and damaged ciphertext.
  const good = join(site.root, 'good');
  renameSync(site.liveDb + '.offline', site.liveDb);
  restoreBackup({input: site.backup.file, to: good, journal: site.config.privacyJournal, liveDb: site.liveDb, env: site.env});
  assert.equal(verifyRestore({data: good, env: site.env}).ok, true);
  assert.equal((await site.look(good)).login, 200);
  assert.throws(() => verifyRestore({data: good, env: {DATA_KEY: 'not-valid'}}));
  assert.equal((await site.look(good)).login, 503, 'invalid DATA_KEY throw re-locks the copy');
  // Re-verify cleanly, corrupt a sample profile ciphertext, and confirm verify fails cleanly and locks.
  assert.equal(verifyRestore({data: good, env: site.env}).ok, true);
  const raw = new DatabaseSync(join(good, 'ledger.sqlite'));
  raw.prepare("UPDATE users SET profile='corrupt' WHERE uid=(SELECT min(uid) FROM users WHERE login IS NOT NULL)").run();
  raw.close();
  const broken = verifyRestore({data: good, env: site.env});
  assert.equal(broken.ok, false);
  assert.equal(broken.decrypted, false);
  assert.equal((await site.look(good)).login, 503, 'corrupt profile ciphertext re-locks the copy');
});

test('restore advances sqlite_sequence past all known issued UIDs and marks replayed deletions for research cleanup (issued-users)', async t => {
  const site = await recoverySite(t);
  const later = (await site.call(site.app, 'register', '', {username: '快照后甲', password}));
  const {version} = (await site.call(site.app, 'rankings/settings', later.cookie)).value;
  await site.call(site.app, 'rankings/settings', later.cookie, {enabled: false, version});
  const after = (await site.call(site.app, 'register', '', {username: '快照后乙', password}));
  await site.call(site.app, 'account/delete', after.cookie, {confirm: 'DELETE', password});
  // A third user created after the backup who never touched privacy settings (known only via liveDb / metrics).
  const silent = (await site.call(site.app, 'register', '', {username: '快照后丙', password}));
  const owner = (await site.call(site.app, 'activate', '', {username: '站长', password, activation: site.activation})).cookie;
  const metrics = (await site.call(site.app, 'owner/metrics', owner)).value;
  assert.equal(metrics.issuedUid, Number(silent.value.user.uid));
  site.app.close();

  const to = join(site.root, 'restored');
  const report = restoreBackup({input: site.backup.file, to, journal: site.config.privacyJournal, liveDb: site.liveDb, env: site.env});
  assert.equal(report.replayed.absent, 2);
  assert.equal(verifyRestore({data: to, env: site.env}).ok, true);
  // Check research-retire metadata was recorded for the replayed deletion.
  const db = new DatabaseSync(join(to, 'ledger.sqlite'), {readOnly: true});
  assert.equal(db.prepare('SELECT value FROM metadata WHERE key=?').get('research-retire:' + after.value.user.uid)?.value, after.value.user.uid);
  db.close();
  const copy = site.open(to);
  try {
    const one = (await site.call(copy, 'register', '', {username: '恢复后甲', password})).value.user;
    const two = (await site.call(copy, 'register', '', {username: '恢复后乙', password})).value.user;
    assert.ok(Number(one.uid) > Number(silent.value.user.uid), 'new UIDs start strictly above liveDb high water');
    assert.ok(Number(two.uid) > Number(one.uid));
  } finally { copy.close(); }

  // Offline restore with explicit --expect-uid also advances past unjournaled registrations.
  const offline = join(site.root, 'offline');
  restoreBackup({input: site.backup.file, to: offline, journal: site.config.privacyJournal, expectSeq: report.replay.to, expectUid: metrics.issuedUid, env: site.env});
  assert.equal(verifyRestore({data: offline, env: site.env}).ok, true);
  const offCopy = site.open(offline);
  try {
    const next = (await site.call(offCopy, 'register', '', {username: '离线恢复甲', password})).value.user;
    assert.ok(Number(next.uid) > metrics.issuedUid);
  } finally { offCopy.close(); }
});

/* ---- section 2: in-flight registration latency and finish with cloud-held pending answers ---- */

test('an in-flight registration carrying an old prefVersion is refused after leave and rejoin even with age 1 (latency-control)', async t => {
  const api = setup(t)();
  await api('register', {username: '在途延迟', password});
  const q = singles[0], key = 'mao:' + q.id;
  const v0 = (await api('rankings/settings')).version;
  const off = await api('rankings/settings', {enabled: false, version: v0});
  const on = await api('rankings/settings', {enabled: true, version: off.version});
  // Request sent while opted out (pv: 0, age: 1) arrives 3 seconds later after rejoin (v2).
  const delayed = await api('rankings/rounds', {nonce: nonce(), items: [key], started: Date.now() - 3150, practice: practiceId(), prefVersion: v0, age: 1});
  assert.equal(delayed.stale, true);
  assert.equal(delayed.reason, 'participation_changed');
  assert.equal(delayed.round ?? null, null);
  assert.equal(delayed.prefVersion, on.version);
  // Missing prefVersion after any toggle is likewise refused.
  const missingPv = await api('rankings/rounds', {nonce: nonce(), items: [key], started: Date.now(), practice: practiceId(), age: 0});
  assert.equal(missingPv.stale, true);
  assert.equal(missingPv.reason, 'participation_changed');
  assert.equal((await api('rankings/volume')).me.attempts, 0);
});

test('finish refuses to close a round while the account copy still holds unscored pending answers (first-back)', async t => {
  const api = setup(t)();
  const {user} = await api('register', {username: '代存结轮', password});
  const q1 = singles[0], q2 = singles[1], k1 = 'mao:' + q1.id, k2 = 'mao:' + q2.id;
  const n = nonce();
  const r = await api('rankings/rounds', {nonce: n, items: [k1, k2], started: Date.now(), practice: practiceId(), prefVersion: 0});
  // Account copy holds both Q1 and Q2 pending from two devices.
  const entry = {n, id: r.round, pv: 0, s: Date.now(), closed: true, q: {[k1]: q1.answer, [k2]: q2.answer}, fp: {}, res: {}};
  await api('practice/ops', {uid: user.uid, revision: 0, ops: [{id: 'pend-00001', t: Date.now(), type: 'rank-pending', list: [entry]}]});
  // Device A delivers only Q1, then tries to finish the round.
  assert.equal((await api('rankings/answers', {round: r.round, key: k1, response: q1.answer})).status, 'counted');
  const held = await api('rankings/rounds/' + r.round + '/finish', {});
  assert.equal(held.ok, false, 'round stays open while Q2 is still pending in the account copy');
  assert.deepEqual(Object.keys(held.pending[0].q), [k2]);
  // Q2 is still accepted and counted!
  assert.equal((await api('rankings/answers', {round: r.round, key: k2, response: q2.answer})).status, 'counted');
  // Now finish closes the round, and a brand-new third question afterwards is refused as round_closed.
  assert.deepEqual(await api('rankings/rounds/' + r.round + '/finish', {}), {ok: true});
  assert.equal((await api('rankings/answers', {round: r.round, key: 'mao:' + singles[2].id, response: singles[2].answer})).reason, 'round_closed');
  assert.equal((await api('rankings/volume')).me.attempts, 2);
});

/* ---- section 3: real legacy database upgrade with pre-existing guest drafts vs active account round ---- */

test('upgrading a legacy database marks unverified rounds personal-only while keeping registered rounds active (guest-rollout, user-rollout)', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ql-acc5-legacy-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const dbPath = join(dir, 'ledger.sqlite');
  const dataKey = token();
  const cfg = readConfig({DATA_KEY: dataKey, APP_ORIGIN: origin});
  const app1 = createApp(dbPath, cfg);
  const call = async (app, path, cookie = '', body) => {
    const res = await app.fetch(new Request(origin + '/api/' + path, {method: body === undefined ? 'GET' : 'POST',
      headers: {origin, cookie, 'Content-Type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)}));
    return {status: res.status, value: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] || cookie};
  };
  const guestUser = await call(app1, 'register', '', {username: '旧库游客稿', password});
  const activeUser = await call(app1, 'register', '', {username: '旧库续练号', password});
  const q1 = singles[0], q2 = singles[1], k1 = 'mao:' + q1.id, k2 = 'mao:' + q2.id;
  // Active user registers a real round and scores 1 question.
  const activeNonce = nonce();
  const activeRound = (await call(app1, 'rankings/rounds', activeUser.cookie, {nonce: activeNonce, items: [k1, k2]})).value;
  assert.equal((await call(app1, 'rankings/answers', activeUser.cookie, {round: activeRound.round, key: k1, response: q1.answer})).value.correct, true);
  app1.close();

  // Write raw pre-R5 practice rows directly (no roundChecked, matching what 923b714 stored) and clear metadata check.
  const raw = new DatabaseSync(dbPath);
  const box = vault(dataKey);
  const now = Date.now();
  const baseRound = extra => ({v: 1, started: now - 5000, items: [k1, k2], courses: ['mao'], index: 0, answers: {}, drafts: {[k1]: [q1.answer], [k2]: [q2.answer]},
    ranges: {single_choice: [0, 2]}, pos: {}, tab: 'single_choice', ...extra});
  const gUid = Number(guestUser.value.user.uid), aUid = Number(activeUser.value.user.uid);
  raw.prepare('INSERT OR REPLACE INTO practice VALUES(?,?,?,?)').run(gUid, 1,
    box.seal('practice:' + gUid + ':1', {stats: {}, history: [], notes: {}, daily: {}, round: baseRound({})}), now);
  raw.prepare('INSERT OR REPLACE INTO practice VALUES(?,?,?,?)').run(aUid, 1,
    box.seal('practice:' + aUid + ':1', {stats: {}, history: [], notes: {}, daily: {}, round: baseRound({drafts: {}, rk: {n: activeNonce, id: activeRound.round, res: {}, q: {}}})}), now);
  raw.prepare("DELETE FROM metadata WHERE key='legacy_rounds_checked'").run();
  raw.close();

  // Reopen with candidate code: checkLegacy runs automatically on startup.
  const app2 = createApp(dbPath, cfg);
  t.after(() => app2.close());
  const gDoc = (await call(app2, 'practice', guestUser.cookie)).value.data;
  assert.equal(gDoc.round.rk?.off, true);
  assert.equal(gDoc.round.rk?.imported, true, 'pre-upgrade unregistered round is marked personal-only');
  assert.equal(Object.keys(gDoc.round.drafts).length, 2, 'learner drafts are preserved');
  assert.equal('roundChecked' in gDoc, false, 'internal flag is stripped from API reads');

  const aDoc = (await call(app2, 'practice', activeUser.cookie)).value.data;
  assert.equal(aDoc.round.rk?.id, activeRound.round);
  assert.equal(aDoc.round.rk?.imported, undefined, 'pre-upgrade registered round stays active');
  assert.equal((await call(app2, 'rankings/answers', activeUser.cookie, {round: activeRound.round, key: k2, response: q2.answer})).value.status, 'counted');
  assert.equal((await call(app2, 'rankings/volume', activeUser.cookie)).value.me.attempts, 2);
});

/* ---- section 4: initial template failure, unscored preflight/rendering, agg & ungraded counts ---- */

const memory = () => { const m = new Map(); return {getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k)}; };
function pageEnv(extra = {}, files = ['js/types.js', 'js/validation.js', 'js/store.js', 'js/sync.js']) {
  const env = createContext({setTimeout, clearTimeout, TextEncoder, document: {getElementById: () => null}, addEventListener() {}, location: {protocol: 'file:'}, console, ...extra});
  env.window = env;
  for (const path of files) runInContext(readFileSync(path, 'utf8'), env, {filename: path});
  return env.QL;
}
const backup = data => ({app: 'quiz-ledger', version: 1, data: {stats: {}, history: [], notes: {}, daily: {}, round: null, ...data}});
const template = name => ({schema: 'quiz-ledger/template@1', name, defaults: {id: 'Q1', unit: 'U1', type: 'true_false', question: '模板题干', answer: false}, required: []});

test('sync refuses to strip templates during an import when initial template fetch failed (initial-failure)', async t => {
  const api = setup(t)();
  const {user} = await api('register', {username: '初始模板失败', password});
  await api('practice', {uid: user.uid, revision: 0, data: {stats: {}, history: [], notes: {'mao:q1': 'old note'}, daily: {}, round: null}});
  await api('question-templates', {uid: user.uid, revision: 0, data: [template('测试模板')]});
  const QL = pageEnv();
  let failTemplates = true;
  const practiceWrites = [];
  const sync = QL.cloudPractice(async (path, body) => {
    if (!body && path === 'question-templates' && failTemplates) throw Object.assign(Error('模拟初始读取模板失败'), {status: 503});
    if (body && path === 'practice') practiceWrites.push(body);
    return api(path, body);
  }, user.uid, () => {}, zh => zh);
  await assert.rejects(() => sync.start());
  assert.equal(sync.ready(), false);
  // Even if importAll is triggered directly while templates are unloaded, drain must refuse instead of sending practice alone.
  QL.store.importAll(backup({notes: {'mao:q1': 'proposed note'}, prefs: {questionTemplates: []}}));
  await sync.flush();
  assert.equal(sync.blocked(), true);
  assert.equal(practiceWrites.length, 0, 'no practice-only write was sent');
  assert.equal((await api('practice')).data.notes['mao:q1'], 'old note');
  assert.deepEqual((await api('question-templates')).data.map(x => x.name), ['测试模板']);
  assert.equal(await sync.ensureLoaded(), false);
  sync.stop();
});

test('unscored records missing t are rejected by preflight and importAll, and oldAnswers never throws on damaged storage (proof-missing)', () => {
  const QL = pageEnv({localStorage: memory()}, ['js/types.js', 'js/validation.js', 'js/store.js', 'js/i18n.js', 'js/md.js', 'js/views.js']);
  const damaged = backup({unscored: [{k: 'mao:judge-mao-9', ua: 'old answer'}]});
  const pf = QL.store.preflight(damaged);
  assert.deepEqual([...pf.errors], ['invalid']);
  assert.equal(pf.problem, 'unscored');
  assert.equal(QL.store.importAll(damaged), false, 'importAll refuses malformed unscored too');
  const valid = backup({unscored: [{k: 'mao:judge-mao-9', t: 1797206400000, ua: 'old answer'}]});
  assert.deepEqual([...QL.store.preflight(valid).errors], []);
  // Even if damaged storage already exists (bypassing preflight), rendering oldAnswers never throws RangeError.
  const storage = memory();
  storage.setItem('quiz-ledger.unscored.v1', JSON.stringify([{k: 'mao:judge-mao-9', ua: 'no time'}, {k: 'mao:judge-mao-9', t: NaN, ua: 'bad time'}, null]));
  const QL2 = pageEnv({localStorage: storage}, ['js/types.js', 'js/validation.js', 'js/store.js', 'js/i18n.js', 'js/tex.js', 'js/md.js', 'js/response.js', 'js/views.js']);
  QL2.catalog = {courses: {mao: {id: 'mao', code: '毛概', slot: 1}}, banks: {mao: {unitMap: {u1: {title: 'U1'}}}}, semesters: [], semester: () => null, question: () => ({key: 'mao:judge-mao-9', bank: 'mao', id: 'judge-mao-9', unit: 'u1', type: 'true_false', question: 'Q', answer: true})};
  QL2.quiz = {round: null, summary: null, answerText: () => '正确'};
  QL2.community = {courseLabel: () => '毛概', reportLink: () => ''};
  QL2.ui.detail = {key: 'mao:judge-mao-9', from: 'home'};
  const view = QL2.views.detail();
  assert.match(view.body, /no time/);
  assert.match(view.body, /bad time/);
});

test('agg includes stored stats from unloaded lazy courses and counts separates ungraded old drafts from graded', async () => {
  const catalog = JSON.parse(readFileSync('banks/catalog.json', 'utf8'));
  const courses = catalog.semesters.flatMap(s => s.courses);
  const bundle = {'catalog.json': catalog};
  for (const {bank} of courses) bundle[bank] = JSON.parse(readFileSync('banks/' + bank, 'utf8'));
  const QL = pageEnv({QL_BUNDLE: bundle, localStorage: memory()}, ['js/types.js', 'js/validation.js', 'js/store.js', 'js/bank.js', 'js/quiz.js', 'js/i18n.js', 'js/md.js', 'js/views.js']);
  await QL.catalog.init();
  // Load only mao, leave other courses unloaded (lazy), and seed stats for xi as well.
  await QL.catalog.loadMany(['mao']);
  QL.catalog.courses.xi.lazy = true;
  delete QL.catalog.banks.xi;
  const xiQ = bundle[QL.catalog.courses.xi.bank].questions[0];
  QL.store.record({key: 'xi:' + xiQ.id, bank: 'xi', id: xiQ.id, type: xiQ.type}, 'A', 'A', true, ['A']);
  const a = QL.agg(['mao', 'xi']);
  assert.equal(a.attempted, 1, 'unloaded lazy course stats are included');
  assert.equal(a.attempts, 1);
  assert.equal(a.correct, 1);

  // Handing in an unchanged stale draft sets ungraded: 1 and graded: 0.
  const r = QL.quiz.start({courses: ['mao'], order: 'seq', limit: 1, types: ['single_choice']});
  const k0 = r.items[0], q0 = QL.catalog.question(k0), was = q0.answer;
  QL.quiz.setDraft(k0, [was]);
  q0.answer = q0.options.map(o => o.label ?? o).find(l => l !== was);
  QL.quiz.restore();
  QL.quiz.answer(QL.quiz.response(q0, [was]));
  assert.equal(QL.quiz.counts().graded, 0);
  assert.equal(QL.quiz.counts().ungraded, 1);
  assert.equal(QL.quiz.counts().pending, 0);
  assert.equal(QL.quiz.counts().answered, 1);
});
