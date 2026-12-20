// Server-scored rankings: one accuracy board per eligible bank and a site-wide
// volume board. Only facts graded here count. Personal history, statistics,
// self-assessment and backups never change a ranking.
import { randomUUID, createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import grading from '../js/quiz.js';

export const NOTICE = {
  zh: '默认参与排行榜，其他登录用户可以看到你的账号用户名和榜单成绩，可随时在个人设置关闭。',
  en: 'You take part in the rankings by default. Other signed-in users can see your account username and ranking results. You can turn this off at any time in My account.'
};
const ROUND_DAYS = 30;
const MAX_ITEMS = 5000;
const PAGE_MAX = 50;
const keyPattern = /^([a-z0-9-]+):([A-Za-z0-9][A-Za-z0-9._-]{0,99})$/;
const noncePattern = /^[A-Za-z0-9_-]{8,64}$/;
const roundPattern = /^rr-[a-f0-9-]{36}$/;

// Exact comparisons. Totals stay far below 2^53, but products may not, so use BigInt.
export const moreAccurate = (a, b) => {
  const left = BigInt(a.correct) * BigInt(b.attempts), right = BigInt(b.correct) * BigInt(a.attempts);
  return left === right ? 0 : left > right ? -1 : 1;
};
export const meetsThreshold = ({correct, attempts}) => attempts > 0 && 10n * BigInt(correct) >= 7n * BigInt(attempts);

/** Sort by the primary metric, then by a stable key, and assign competition ranks (1, 2, 2, 4). */
export function rank(rows, compare) {
  const sorted = rows.slice().sort((a, b) => compare(a, b) || a.uid - b.uid);
  let previous = null;
  sorted.forEach((row, i) => {
    row.rank = previous && compare(previous, row) === 0 ? previous.rank : i + 1;
    previous = row;
  });
  return sorted;
}

export function normalise(q) {
  if (!q || typeof q !== 'object') return null;
  let options = q.options;
  if (options && !Array.isArray(options) && typeof options === 'object') options = Object.keys(options).map(label => ({label, text: options[label]}));
  const answer = q.type === 'multiple_choice' && Array.isArray(q.answer) ? q.answer.slice().sort() : q.answer;
  return {id: q.id, type: q.type, question: q.question, options: options || null, answer, accept: q.accept || null,
    prompts: q.prompts, tolerance: q.tolerance, partialCredit: q.partialCredit};
}

export function rankingsService({sql, box, transaction, reject, missing, config, practice}, builtins) {
  const builtin = new Map();
  for (const {id, bank} of builtins) {
    const raw = JSON.parse(readFileSync(new URL('../banks/' + bank, import.meta.url)));
    const questions = new Map();
    for (const q of raw.questions || []) {
      const item = normalise(q);
      if (item) questions.set(item.id, {...item, fingerprint: grading.fingerprint(item)});
    }
    builtin.set(id, {title: raw.course?.title || id, questions});
  }
  const published = new Map(); // `${id}@${number}` -> parsed and fingerprinted questions
  const now = () => (config.clock ? config.clock() : Date.now());
  const responseDigest = value => createHash('sha256').update('ranking-response-v1\0' + JSON.stringify(value)).digest('hex').slice(0, 32);

  function journal(entry) {
    // Opt-outs and deletions after a backup point are replayed by tools/backup.mjs restore.
    // Called inside the transaction that makes the change: every line carries the next
    // sequence number and the database keeps the latest one (metadata privacy_seq), so a
    // backup knows where its replay must start and a restore can prove the journal reaches
    // at least that far without gaps. If the append fails, the change is rolled back.
    if (!config.privacyJournal) return;
    sql("INSERT INTO metadata VALUES('privacy_seq','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1").run();
    const seq = Number(sql("SELECT value FROM metadata WHERE key='privacy_seq'").get().value);
    appendFileSync(config.privacyJournal, JSON.stringify({seq, ...entry, at: now()}) + '\n', {mode: 0o600});
  }
  const generation = () => Number(sql("SELECT value FROM metadata WHERE key='ranking_generation'").get()?.value || 0);
  function bump() {
    sql("INSERT INTO metadata VALUES('ranking_generation','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1").run();
  }
  function available() {
    if (config.rankingsPaused) reject(503, '排行榜暂停维护，练习和个人进度不受影响');
    if (sql("SELECT value FROM metadata WHERE key='rankings_open'").get()?.value === '0') reject(503, '排行榜正在核验恢复的数据，稍后开放');
  }

  function prefs(uid) {
    const row = sql('SELECT enabled,version,noticed,updated FROM ranking_prefs WHERE uid=?').get(uid);
    // Accounts without a saved choice take part by default; a saved false always wins.
    return row ? {enabled: row.enabled === 1, version: row.version, noticed: !!row.noticed, changed: row.version > 0 ? row.updated : 0}
      : {enabled: true, version: 0, noticed: false, changed: 0};
  }
  function settings(uid) {
    const {changed, ...pref} = prefs(uid);
    return {...pref, notice: NOTICE};
  }
  function updateSettings(uid, body) {
    const result = transaction(() => {
      const current = prefs(uid), stamp = now();
      if (body.ack === true && body.enabled === undefined) {
        sql('INSERT INTO ranking_prefs VALUES(?,?,?,?,?) ON CONFLICT(uid) DO UPDATE SET noticed=coalesce(noticed,excluded.noticed)')
          .run(uid, current.enabled ? 1 : 0, current.version, stamp, stamp);
        const {changed, ...acked} = prefs(uid);
        return acked;
      }
      if (typeof body.enabled !== 'boolean' || !Number.isSafeInteger(body.version)) reject(400, '请确认参榜设置');
      if (body.version !== current.version) throw new Response(JSON.stringify({error: '设置已在其他页面更改，请确认最新状态', settings: {enabled: current.enabled, version: current.version, noticed: current.noticed}}),
        {status: 409, headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'}});
      if (body.enabled === current.enabled) { const {changed, ...same} = current; return same; }
      sql(`INSERT INTO ranking_prefs VALUES(?,?,?,?,?) ON CONFLICT(uid) DO UPDATE SET
        enabled=excluded.enabled, version=excluded.version, noticed=coalesce(noticed,excluded.noticed), updated=excluded.updated`)
        .run(uid, body.enabled ? 1 : 0, current.version + 1, stamp, stamp);
      bump();
      journal({uid, action: body.enabled ? 'rankings-on' : 'rankings-off', version: current.version + 1});
      const {changed, ...next} = prefs(uid);
      return next;
    });
    return {...result, notice: NOTICE};
  }

  const takenDown = id => !!sql('SELECT 1 FROM takedowns WHERE public_id=?').get(id);
  function publicVersion(id) {
    const row = sql('SELECT max(number) AS n FROM public_versions WHERE public_id=?').get(id);
    return row?.n || 1;
  }
  function publicQuestions(id, number) {
    const cacheKey = id + '@' + number;
    if (published.has(cacheKey)) return published.get(cacheKey);
    const row = sql('SELECT payload FROM public_versions WHERE public_id=? AND number=?').get(id, number) ||
      (number === 1 || number === publicVersion(id) ? sql('SELECT payload FROM published WHERE id=?').get(id) : null);
    if (!row) return null;
    const questions = new Map();
    for (const q of JSON.parse(row.payload).questions || []) {
      const item = normalise(q);
      if (item) questions.set(item.id, {...item, fingerprint: grading.fingerprint(item)});
    }
    if (published.size > 200) published.clear();
    published.set(cacheKey, questions);
    return questions;
  }
  /** Where a question stands for scoring right now: its pinned version, or why it cannot count. */
  function locate(bankId, questionId) {
    if (builtin.has(bankId)) {
      const q = builtin.get(bankId).questions.get(questionId);
      return q ? {version: 0, fingerprint: q.fingerprint} : {reason: 'missing_question'};
    }
    if (/^public-[a-f0-9-]{36}$/.test(bankId)) {
      if (!sql('SELECT 1 FROM published WHERE id=?').get(bankId)) return {reason: 'unknown_bank'};
      if (takenDown(bankId)) return {reason: 'bank_unavailable'};
      const version = publicVersion(bankId);
      const q = publicQuestions(bankId, version)?.get(questionId);
      return q ? {version, fingerprint: q.fingerprint} : {reason: 'missing_question'};
    }
    if (/^private-/.test(bankId)) return {reason: 'not_public'};
    return {reason: 'unknown_bank'};
  }
  function eligibleBanks() {
    const list = [...builtin.keys()];
    for (const r of sql('SELECT id FROM published WHERE id NOT IN (SELECT public_id FROM takedowns)').all()) list.push(r.id);
    return list;
  }
  function authoritative(bankId, version, questionId) {
    if (builtin.has(bankId)) return builtin.get(bankId).questions.get(questionId) || null;
    return publicQuestions(bankId, version)?.get(questionId) || null;
  }

  function purge() {
    const cutoff = now() - 7 * 86400000;
    // The scored facts and totals stay; only the round's working rows go. Its nonce is kept
    // (ranking_spent), and its practice link stays (ranking_practice), so a page that registers
    // the same round again after the clean-up is told it is closed instead of getting a fresh
    // round that would count the same answers twice (fourth acceptance round, R04).
    sql('INSERT OR IGNORE INTO ranking_spent SELECT uid, nonce FROM ranking_rounds WHERE expires<?').run(cutoff);
    sql('DELETE FROM ranking_rounds WHERE expires<?').run(cutoff);
  }
  function describeRound(row, items) {
    const ineligible = {};
    for (const item of items) if (!item.eligible) ineligible[item.bank_id + ':' + item.question_id] = item.reason;
    return {round: row.id, expires: row.expires, items: items.length, ineligible};
  }
  function registerRound(uid, body) {
    available();
    const {nonce, items} = body;
    if (typeof nonce !== 'string' || !noncePattern.test(nonce)) reject(400, '轮次标识无效');
    // started: when the learner began this practice round (the page's own clock). Optional for
    // older pages; when given, it is the round's identity across devices, reloads and backups.
    const started = body.started;
    if (started !== undefined && !(Number.isSafeInteger(started) && started > 0)) reject(400, '轮次开始时间无效');
    // practice: the practice round's own identity, so two rounds begun in the same millisecond on
    // two devices stay apart. Rounds from pages without one share '' and are told apart by time.
    const practice = body.practice === undefined ? '' : body.practice;
    if (practice !== '' && (started === undefined || typeof practice !== 'string' || !noncePattern.test(practice))) reject(400, '轮次标识无效');
    if (body.prefVersion !== undefined && !(Number.isSafeInteger(body.prefVersion) && body.prefVersion >= 0)) reject(400, '参榜版本无效');
    // age: how long ago the round began, measured by the page's own clock at both ends, so a
    // device clock that is off by a fixed amount still gives the right age. The server turns it
    // into its own time (fourth acceptance round, R10); started alone is the page's clock.
    const age = body.age;
    if (age !== undefined && !(Number.isSafeInteger(age) && age >= 0 && age <= 400 * 86400000)) reject(400, '轮次开始时间无效');
    if (!Array.isArray(items) || !items.length || items.length > MAX_ITEMS || new Set(items).size !== items.length ||
        !items.every(k => typeof k === 'string' && keyPattern.test(k))) reject(400, '题目列表无效');
    const pref = prefs(uid);
    if (!pref.enabled) return {enabled: false};
    // Taking part is the default and does not wait for an acknowledgement (task book 26). The
    // reply carries the notice until it has been acknowledged, so the page keeps showing it.
    const extra = pref.noticed ? {} : {notice: NOTICE};
    return {...transaction(() => {
      const old = sql('SELECT * FROM ranking_rounds WHERE uid=? AND nonce=?').get(uid, nonce);
      if (old) {
        const rows = sql('SELECT * FROM ranking_round_items WHERE round_id=?').all(old.id);
        // A round registered before leaving the rankings never counts again; the client starts a fresh one.
        return {...describeRound(old, rows), stale: old.pref_version !== pref.version || !!old.finished || old.expires <= now()};
      }
      // Registered once and cleaned up since: it stays closed.
      if (sql('SELECT 1 FROM ranking_spent WHERE uid=? AND nonce=?').get(uid, nonce)) return {stale: true, reason: 'round_closed'};
      // The same practice round registered before under another nonce (a page that lost its
      // nonce, a toggle, an import, another device): it keeps that ranking round, so a question
      // it already answered never counts twice. Only a round the learner starts gets a new one.
      if (started !== undefined) {
        const link = sql('SELECT round_id FROM ranking_practice WHERE uid=? AND started=? AND practice=?').get(uid, started, practice);
        const linked = link && sql('SELECT * FROM ranking_rounds WHERE id=?').get(link.round_id);
        if (link && !linked) return {stale: true, reason: 'round_closed'};     // its ranking round was cleaned up
        if (linked) {
          const rows = sql('SELECT * FROM ranking_round_items WHERE round_id=?').all(linked.id);
          return {...describeRound(linked, rows), stale: linked.pref_version !== pref.version || !!linked.finished || linked.expires <= now(),
            reason: linked.pref_version !== pref.version ? 'participation_changed' : 'round_closed'};
        }
      }
      // Which participation setting governed this round (fifth acceptance round, R05, R10).
      // Once an account has ever changed participation (pref.version > 0), only a request carrying
      // the current prefVersion proves the page saw that setting before registering: `age` omits
      // network transit delay and cannot rescue an expired or missing version across a leave/rejoin
      // cycle. When pref.version === 0 (never changed), a slow initial load without prefVersion
      // still counts immediately (R01). Even when prefVersion matches, a measured age placing the
      // round before the current version took effect is refused (backfilled version).
      const begun = age !== undefined ? now() - age : started;
      // Legacy pre-PR#6 pages (e.g. 923b714) send only {nonce, items} without prefVersion, started
      // or age, and auto-retry indefinitely on `{stale: true}` (sixth acceptance round, rollover).
      // For accounts with pref.version > 0, return 426 Upgrade Required so an open old page stops
      // after one attempt, preserves personal practice, and asks to reload without relaxing opt-out checks.
      if (pref.version > 0 && body.prefVersion === undefined && started === undefined && age === undefined) {
        reject(426, '页面版本较旧，请刷新页面后再参与排行榜计分；当前个人练习不受影响', {}, {reason: 'client_refresh_required', refreshRequired: true});
      }
      if ((pref.version > 0 && body.prefVersion !== pref.version) ||
          (body.prefVersion !== undefined && body.prefVersion !== pref.version)) {
        return {stale: true, reason: 'participation_changed', prefVersion: pref.version};
      }
      if (age !== undefined && pref.changed && begun < pref.changed) {
        return {stale: true, reason: 'participation_changed', prefVersion: pref.version};
      }
      if (Math.random() < 0.05) purge();
      const id = 'rr-' + randomUUID(), created = now(), expires = created + ROUND_DAYS * 86400000;
      sql('INSERT INTO ranking_rounds VALUES(?,?,?,?,?,?,NULL)').run(id, uid, nonce, pref.version, created, expires);
      if (started !== undefined) sql('INSERT INTO ranking_practice VALUES(?,?,?,?) ON CONFLICT DO NOTHING').run(uid, started, practice, id);
      const insert = sql('INSERT INTO ranking_round_items VALUES(?,?,?,?,?,?,?)');
      const rows = items.map(key => {
        const [, bankId, questionId] = key.match(keyPattern);
        const spot = locate(bankId, questionId);
        const row = {bank_id: bankId, question_id: questionId, eligible: spot.reason ? 0 : 1, reason: spot.reason || ''};
        insert.run(id, bankId, questionId, spot.version ?? 0, spot.fingerprint || '', row.eligible, row.reason);
        return row;
      });
      return {...describeRound({id, expires}, rows), stale: false, prefVersion: pref.version};
    }), ...extra};
  }

  function answer(uid, body) {
    available();
    const {round, key, response} = body;
    if (typeof round !== 'string' || !roundPattern.test(round) || typeof key !== 'string' || !keyPattern.test(key)) reject(400, '作答定位无效');
    if (JSON.stringify(response ?? null).length > 4096) reject(413, '答案过长');
    const [, bankId, questionId] = key.match(keyPattern);
    const fingerprint = responseDigest(response ?? null);
    return transaction(() => {
      // A confirmed result is always returned again, even after the round closes.
      const fact = sql('SELECT correct,response FROM ranking_facts WHERE uid=? AND round_id=? AND bank_id=? AND question_id=?')
        .get(uid, round, bankId, questionId);
      if (fact) return {status: fact.response === fingerprint ? 'duplicate' : 'conflict', counted: true, correct: fact.correct === 1};
      const skip = reason => ({status: 'not_counted', counted: false, reason});
      const row = sql('SELECT * FROM ranking_rounds WHERE id=? AND uid=?').get(round, uid);
      if (!row) return skip('unknown_round');
      if (row.finished || row.expires <= now()) return skip('round_closed');
      const item = sql('SELECT * FROM ranking_round_items WHERE round_id=? AND bank_id=? AND question_id=?').get(round, bankId, questionId);
      if (!item) return skip('not_in_round');
      if (!item.eligible) return skip(item.reason);
      // The page says which version it showed. If that is not the version registered for the
      // round, the learner answered a different question from the one the server would grade.
      if (typeof body.fingerprint === 'string' && body.fingerprint !== item.fingerprint) return skip('version_changed');
      const pref = prefs(uid);
      if (!pref.enabled) return skip('ranking_disabled');
      if (pref.version !== row.pref_version) return skip('participation_changed');
      if (!builtin.has(bankId) && (takenDown(bankId) || !sql('SELECT 1 FROM published WHERE id=?').get(bankId))) return skip('bank_unavailable');
      const q = authoritative(bankId, item.version, questionId);
      // Builtin banks only keep their current text: a changed question counts for private practice only.
      if (!q || q.fingerprint !== item.fingerprint) return skip('version_changed');
      const result = grading.strictGrade(q, response);
      if (result.ok === null) return skip(result.reason);
      const correct = result.ok ? 1 : 0;
      sql('INSERT INTO ranking_facts VALUES(?,?,?,?,?,?,?,?,?)')
        .run(uid, round, bankId, questionId, correct, fingerprint, grading.RULES, item.version, now());
      sql(`INSERT INTO ranking_totals VALUES(?,?,1,?) ON CONFLICT(bank_id,uid)
        DO UPDATE SET attempts=attempts+1, correct=correct+excluded.correct`).run(uid, bankId, correct);
      return {status: 'counted', counted: true, correct: correct === 1};
    });
  }

  function finish(uid, round) {
    if (typeof round !== 'string' || !roundPattern.test(round)) reject(400, '轮次无效');
    return transaction(() => {
      const row = sql('SELECT id, nonce, finished FROM ranking_rounds WHERE id=? AND uid=?').get(round, uid);
      if (!row) missing();
      if (row.finished) return {ok: true};
      // Check whether the account copy already holds confirmed pending answers for this round
      // that have not been scored yet (another device answered other questions while scoring was
      // down; fifth acceptance round, first-back). Do not close the round until they are delivered.
      if (practice) {
        const stored = practice.read(uid).data?.rankPending;
        if (Array.isArray(stored) && stored.length) {
          const links = sql('SELECT started, practice FROM ranking_practice WHERE uid=? AND round_id=?').all(uid, round);
          const samePractice = x => links.some(l => l.started === x.s && (l.practice === '' || l.practice === (x.r || '')));
          const matching = stored.filter(x => x && typeof x === 'object' && x.q && typeof x.q === 'object' &&
            (x.id === round || x.n === row.nonce || samePractice(x)));
          const remaining = [];
          for (const entry of matching) {
            const q = {}, fp = {};
            for (const [k, val] of Object.entries(entry.q)) {
              const res = entry.res && entry.res[k];
              if (res && typeof res === 'object' && res.s !== 'pending') continue;
              const m = k.match(keyPattern);
              if (!m) continue;
              if (sql('SELECT 1 FROM ranking_facts WHERE uid=? AND round_id=? AND bank_id=? AND question_id=?').get(uid, round, m[1], m[2])) continue;
              q[k] = val;
              if (entry.fp && entry.fp[k]) fp[k] = entry.fp[k];
            }
            if (Object.keys(q).length) remaining.push({...entry, id: round, q, fp});
          }
          if (remaining.length) return {ok: false, pending: remaining};
        }
      }
      sql('UPDATE ranking_rounds SET finished=coalesce(finished,?) WHERE id=? AND uid=?').run(now(), round, uid);
      return {ok: true};
    });
  }

  // Aggregates are built only from server-accepted facts of participating, existing accounts.
  function participants(where, args) {
    return sql(`SELECT t.uid, sum(t.correct) AS correct, sum(t.attempts) AS attempts
      FROM ranking_totals t JOIN users u ON u.uid=t.uid AND u.login IS NOT NULL
      LEFT JOIN ranking_prefs p ON p.uid=t.uid
      WHERE coalesce(p.enabled,1)=1 AND t.attempts>0 AND ${where}
      GROUP BY t.uid`).all(...args);
  }
  function username(uid) {
    const row = sql('SELECT login,profile FROM users WHERE uid=?').get(uid);
    return row ? box.open('user:' + row.login, row.profile).username : '';
  }
  function page(uid, rows, query, kind) {
    const size = Math.min(PAGE_MAX, Math.max(1, Number.parseInt(query.get('size'), 10) || 20));
    let index = Math.max(0, Number.parseInt(query.get('page'), 10) || 0);
    // The cursor names the exact ordering the first page was cut from: the global generation
    // (opt-outs, deletions, takedowns, restores) plus every participant's position. A new result
    // that moves anybody changes it, so a later page from the old order would repeat or skip
    // people; the client is told to start again from page one (acceptance 30). Results that leave
    // the order alone keep the cursor, so busy boards can still be paged.
    const order = rows.map(r => r.uid + ':' + r.rank).join(',');
    const gen = generation() + '.' + createHash('sha256').update(kind + '\0' + (query.get('bankId') || '') + '\0' + order).digest('hex').slice(0, 16);
    const asked = query.get('generation');
    const reset = asked !== null && asked !== '' && asked !== gen;
    if (reset) index = 0;
    const slice = rows.slice(index * size, index * size + size);
    return {kind, generation: gen, reset, page: index, size, total: rows.length,
      rows: slice.map(r => ({rank: r.rank, username: username(r.uid), correct: r.correct, attempts: r.attempts, self: r.uid === uid}))};
  }
  function mine(uid, rows, totals, eligible) {
    const pref = prefs(uid);
    const own = rows.find(r => r.uid === uid);
    const base = {correct: totals?.correct || 0, attempts: totals?.attempts || 0};
    if (!pref.enabled) return {...base, rank: null, status: 'disabled'};
    if (!base.attempts) return {...base, rank: null, status: 'no_records'};
    if (own) return {...base, rank: own.rank, status: 'ranked'};
    return {...base, rank: null, status: eligible ? 'ranked' : 'below_threshold'};
  }
  function accuracy(uid, query) {
    available();
    const bankId = query.get('bankId') || '';
    if (!eligibleBanks().includes(bankId)) reject(404, '该题库暂无排行榜');
    const rows = rank(participants('t.bank_id=?', [bankId]), moreAccurate);
    const own = sql('SELECT correct,attempts FROM ranking_totals WHERE uid=? AND bank_id=?').get(uid, bankId);
    return {...page(uid, rows, query, 'accuracy'), bankId, me: mine(uid, rows, own, true)};
  }
  function volume(uid, query) {
    available();
    const banks = JSON.stringify(eligibleBanks());
    const all = participants('t.bank_id IN (SELECT value FROM json_each(?))', [banks]);
    const rows = rank(all.filter(meetsThreshold), (a, b) => b.attempts - a.attempts);
    const own = sql(`SELECT coalesce(sum(correct),0) AS correct, coalesce(sum(attempts),0) AS attempts FROM ranking_totals
      WHERE uid=? AND bank_id IN (SELECT value FROM json_each(?))`).get(uid, banks);
    return {...page(uid, rows, query, 'volume'), me: mine(uid, rows, own, meetsThreshold(own))};
  }
  function boards() {
    available();
    const list = [...builtin].map(([id, b]) => ({id, title: b.title}));
    for (const r of sql('SELECT id,summary FROM published WHERE id NOT IN (SELECT public_id FROM takedowns) ORDER BY created DESC').all()) {
      list.push({id: r.id, title: JSON.parse(r.summary).title});
    }
    return {banks: list};
  }

  // Maintenance: totals can always be rebuilt from facts and compared.
  function rebuild() {
    return transaction(() => {
      sql('DELETE FROM ranking_totals').run();
      sql(`INSERT INTO ranking_totals SELECT uid,bank_id,count(*),sum(correct) FROM ranking_facts GROUP BY uid,bank_id`).run();
      return sql('SELECT count(*) AS n FROM ranking_totals').get().n;
    });
  }
  function verify() {
    const differences = sql(`SELECT coalesce(t.uid,f.uid) AS uid, coalesce(t.bank_id,f.bank_id) AS bank FROM ranking_totals t
      FULL OUTER JOIN (SELECT uid,bank_id,count(*) AS attempts,sum(correct) AS correct FROM ranking_facts GROUP BY uid,bank_id) f
      ON f.uid=t.uid AND f.bank_id=t.bank_id
      WHERE t.attempts IS NOT f.attempts OR t.correct IS NOT f.correct`).all();
    return {consistent: differences.length === 0, differences: differences.length};
  }
  function takedown(publicId, reason, restore = false) {
    if (!sql('SELECT 1 FROM published WHERE id=?').get(publicId)) missing();
    transaction(() => {
      if (restore) sql('DELETE FROM takedowns WHERE public_id=?').run(publicId);
      else sql('INSERT OR REPLACE INTO takedowns VALUES(?,?,?)').run(publicId, reason, now());
      bump();
    });
  }
  function forget(uid) {
    // Called inside the account deletion transaction. Foreign keys remove the rows; the generation resets cursors.
    bump();
    journal({uid, action: 'account-deleted'});
  }

  return {settings, updateSettings, registerRound, answer, finish, accuracy, volume, boards, rebuild, verify, takedown, forget,
    generation, bump, NOTICE};
}
