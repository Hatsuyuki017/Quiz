/* rankings.js — the account site's rankings page, the participation switch and
 * the link between practice rounds and server-side scoring.
 *
 * Only the account site, after the server has confirmed the session, reads or
 * writes ranking data. Pages and offline previews show a sign-in hint and
 * never request, bundle or cache any board. Practice never waits on scoring:
 * every answer is saved privately first, and its ranking status is shown
 * separately as "pending", "counted" or "not counted".
 */
(function (root) {
  'use strict';
  var QL = root.QL, h = QL.esc;
  var tr = function (zh, en) { return QL.lang === 'zh' ? zh : en; };
  var $ = function (id) { return root.document.getElementById(id); };
  var REASONS = {
    not_public: ['私有或待审题库不计排名', 'Private or pending banks do not count'],
    unknown_bank: ['该题库不参与排名', 'This bank is not ranked'],
    missing_question: ['题目已删除', 'The question was removed'],
    bank_unavailable: ['题库已下架', 'The bank was taken down'],
    version_changed: ['题目已更新，本题仅计个人练习', 'The question changed; it counts for practice only'],
    ranking_disabled: ['你已关闭参榜', 'You left the rankings'],
    participation_changed: ['参榜设置已变化，本题不计', 'Ranking setting changed; not counted'],
    round_closed: ['本轮已结束', 'This round has ended'],
    unknown_round: ['轮次无效', 'Unknown round'],
    not_in_round: ['不在本轮题单中', 'Not part of this round'],
    self_assessed: ['需要自评的题目不计排名', 'Self-assessed answers do not count'],
    empty: ['空答案不计', 'Empty answers do not count'],
    invalid: ['答案格式无效', 'Invalid answer'],
    unavailable: ['排行榜暂时不可用', 'Rankings are temporarily unavailable']
  };
  var reason = function (code) { var r = REASONS[code]; return r ? tr(r[0], r[1]) : tr('本题不计排名', 'Not counted'); };
  var state = { tab: 'accuracy', bank: '', page: 0, size: 20, data: null, error: '', loading: false, banks: null, settings: null, generation: null, busy: false };
  // registering holds round nonces with a request in flight on this page. It is never saved with the
  // round, so a round resumed on another device (or after a reload) registers again under the same nonce.
  var sending = new WeakMap(), finished = new WeakSet(), tried = new WeakSet(), checking = new WeakSet(), retried = new WeakSet(), registering = new Set();
  // No submitted answers yet (local option picks / drafts have not been handed in). Used to
  // decide whether a brand-new round whose cached setting was stale may refresh eligibility
  // against the server's clock before the first submission (sixth round, slow-pref).
  function unsubmitted(round, rk) {
    return !!round && !Object.keys(round.answers || {}).length &&
      (!rk || (!rk.id && !Object.keys(rk.q || {}).length));
  }

  function service() { return QL.community && QL.community.rankingApi ? QL.community.rankingApi() : null; }
  function signedIn() { var s = service(); return !!(s && s.user()); }
  function nonce() {
    var bytes = new Uint8Array(16);
    (root.crypto || {}).getRandomValues ? root.crypto.getRandomValues(bytes) : bytes.forEach(function (_, i) { bytes[i] = Math.random() * 256; });
    return Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  function percent(c, n) {
    // Exact comparisons happen on the server; only the display is rounded.
    return n > 0 ? (Math.round(c / n * 10000) / 100).toFixed(2) + '%' : '—';
  }
  function rerender() { if (QL.app && QL.app.isReady() && ['rankings', 'quiz', 'account'].indexOf(location.hash.replace('#', '') || 'home') >= 0) QL.render(true); }
  // Badges and the summary note live on the quiz page only. Re-rendering another page for them
  // would also wipe one-time notices other modules put there.
  function rerenderQuiz() { if (location.hash === '#quiz') rerender(); }

  /* ---------- participation ---------- */

  async function loadSettings(force) {
    var s = service();
    if (!s || !s.user()) return null;
    if (state.settings && !force) return state.settings;
    try { state.settings = await s.request('rankings/settings'); state.settingsFailed = false; }
    catch (e) { state.settings = null; state.error = e.message; state.settingsFailed = true; }
    return state.settings;
  }
  async function setEnabled(enabled) {
    var s = service(), current = await loadSettings();
    if (!s || !current) return;
    if (!enabled && !await s.ask(tr('关闭后你将立即从所有排行榜移除，仍可看榜和正常练习。关闭期间的练习不会补记。确定关闭？',
      'You will disappear from every board at once. You can still view boards and practise. Practice while away is never added later. Leave the rankings?'))) return;
    if (enabled && !await s.ask(tr('重新加入后将恢复你先前参榜期间的成绩，退出期间的作答不会补录。确定加入？',
      'Re-joining restores results from your earlier participation. Answers from while you were away are not added. Join again?'))) return;
    try {
      state.settings = await s.request('rankings/settings', { enabled: enabled, version: current.version });
      s.toast(enabled ? tr('已加入排行榜', 'You joined the rankings') : tr('已退出排行榜', 'You left the rankings'));
    } catch (e) {
      // Show the server's current state instead of the optimistic choice.
      s.toast(tr('参榜设置保存失败：', 'Could not save the ranking setting: ') + e.message, true);
      await loadSettings(true);
    }
    state.data = null;
    // The current round keeps its identity: leaving and joining again never turns it into a new
    // scoring round (third acceptance round, R04/R11). Rejoining counts from the next round the
    // learner starts; this one stays as it was when participation changed.
    if (QL.quiz.round) { attach(QL.quiz.round); QL.quiz.save(); }
    refresh();
    rerender();
  }
  async function acknowledge() {
    var s = service();
    if (!s) return;
    try { state.settings = await s.request('rankings/settings', { ack: true }); } catch (e) { s.toast(e.message, true); }
    if (QL.quiz.round) { attach(QL.quiz.round); }
    rerender();
  }
  // Shown before the first answer even while the setting is still loading, so taking part by
  // default is never silent.
  var NOTICE = { zh: '默认参与排行榜，其他登录用户可以看到你的账号用户名和榜单成绩，可随时在个人设置关闭。',
    en: 'You take part in the rankings by default. Other signed-in users can see your account username and ranking results. You can turn this off at any time in My account.' };
  function noticeBanner() {
    var st = state.settings;
    if (!signedIn() || (st && st.noticed)) return '';
    var notice = st && st.notice || NOTICE;
    return '<div class="banner ranking-notice" role="note"><p>' + h(notice[QL.lang] || notice.zh) + '</p>' +
      '<button type="button" class="btn btn--solid" data-act="rank-ack">' + tr('知道了', 'Got it') + '</button>' +
      '<button type="button" class="btn btn--ghost" data-act="rank-toggle" data-arg="0">' + tr('关闭参榜', 'Leave the rankings') + '</button></div>';
  }
  function toggle() {
    var st = state.settings;
    if (!st) return '<p class="account-note">' + tr('参榜设置暂时无法读取。', 'Ranking setting unavailable.') + '</p>';
    return '<div class="row ranking-switch"><span>' + (st.enabled ? tr('当前：参与排行榜', 'Status: taking part') : tr('当前：已退出排行榜', 'Status: not taking part')) + '</span>' +
      '<button type="button" class="btn" role="switch" aria-checked="' + st.enabled + '" data-act="rank-toggle" data-arg="' + (st.enabled ? '0' : '1') + '">' +
      (st.enabled ? tr('关闭参榜', 'Leave the rankings') : tr('重新加入', 'Join again')) + '</button></div>';
  }
  function accountPanel() {
    if (!signedIn()) return '';
    if (!state.settings) {
      // Ask once. A failed read shows a notice instead of re-rendering into another request.
      if (state.settingsFailed) return '<section class="panel"><p class="account-note">' + tr('参榜设置暂时无法读取。', 'Ranking setting unavailable.') + '</p></section>';
      if (!state.settingsLoading) {
        state.settingsLoading = true;
        loadSettings().then(function () { state.settingsLoading = false; rerender(); });
      }
      return '';
    }
    return '<section class="panel"><div class="panel__head"><h3 class="panel__title">' + tr('排行榜', 'Rankings') + '</h3><a class="btn btn--sm" href="#rankings">' + tr('查看榜单', 'Open') + '</a></div>' +
      noticeBanner() + toggle() + '<p class="account-note">' + rulesShort() + '</p></section>';
  }

  /* ---------- practice rounds ---------- */

  function attach(round) {
    if (!round || !signedIn()) return;
    var st = state.settings;
    if (round.rk && round.rk.imported) return;      // restored from a backup: personal practice only
    if (!st) {
      // The setting is still loading (or unavailable). Taking part is the default and the
      // server knows the real setting, so the round registers now instead of losing the first
      // answers (second acceptance round, R01); a reply of enabled:false turns it off.
      if (!tried.has(round)) {
        tried.add(round);
        loadSettings().then(function (loaded) {
          if (!loaded || QL.quiz.round !== round) return;
          // The setting read now says nothing about the time before it was read, so it is not
          // written into the round (fourth acceptance round, R10): the server judges the round
          // by when it began, on its own clock.
          attach(round); rerenderQuiz();
        });
      }
      st = { enabled: true, version: undefined };
    }
    var rk = round.rk;
    // A round that was out of the rankings at any point stays out: answers from while
    // participation was off are never added later, and rejoining does not make it a new round.
    if (rk && rk.off) return;
    if (!st.enabled) {
      // A cached "off" setting must not disable a brand-new round without checking whether another
      // device has rejoined (fifth/sixth rounds, cached-off, slow-pref). Refresh while unsubmitted.
      if (!rk && unsubmitted(round, null)) {
        if (checking.has(round)) return;
        checking.add(round);
        rerenderQuiz();
        loadSettings(true).then(function (loaded) {
          checking.delete(round);
          if (QL.quiz.round !== round || round.rk) return;
          if (!loaded || !loaded.enabled || !unsubmitted(round, null)) {
            round.rk = { off: true, s: round.started, r: round.rid, res: {} };
            QL.quiz.save();
            rerenderQuiz();
            return;
          }
          attach(round);
          rerenderQuiz();
        });
        return;
      }
      if (!rk) round.rk = { off: true, s: round.started, r: round.rid, res: {} };
      else rk.off = true;
      return;
    }
    // Taking part is the default: scoring does not wait for "Got it". The notice and the
    // opt-out button are shown on the quiz page before the first answer instead.
    var fresh = !rk;
    // pv: the participation version this page saw when the round began. Answers are only
    // counted under that version; one that changed meanwhile (on any device) ends counting.
    // s, r: when the learner started this practice round and its own identity; the server keeps
    // one ranking round per practice round (s alone for rounds begun on older pages).
    // it: the fixed item list of this round until registration succeeds, so cross-device recovery
    // after a registration outage registers the full list instead of one device's subset.
    if (fresh) rk = round.rk = { n: nonce(), id: null, pv: st.version, s: round.started, r: round.rid, it: Array.isArray(round.items) ? round.items.slice() : [], res: {}, q: {} };
    if (rk.s === undefined && Number.isSafeInteger(round.started)) rk.s = round.started;
    if (rk.r === undefined && typeof round.rid === 'string') rk.r = round.rid;
    if (!rk.id && !Array.isArray(rk.it) && Array.isArray(round.items)) rk.it = round.items.slice();
    delete rk.registering;          // written by older pages; meaningless after a reload or on another device
    if (rk.id || rk.closed || registering.has(rk.n)) { if (rk.id) flush(); return; }
    // Only unanswered questions can still earn a result in a newly registered round.
    var items = (Array.isArray(rk.it) && rk.it.length) ? rk.it.slice()
      : round.items.filter(function (k) { return !round.answers[k] || rk.q[k] !== undefined; });
    if (!items.length) return;
    // Registration honours the server's Retry-After like every other request; the timer
    // registers the round once the wait is over.
    if (Date.now() < retryAt) { arm(); return; }
    var n = rk.n;
    registering.add(n);
    register(rk, items, { round: round }).then(function (r) {
      registering.delete(n);
      registering.delete(rk.n);
      if (round.rk !== rk) return;
      // Settings may still be loading on a slow connection (R01); the reply then only updates what is known.
      var st = state.settings || {};
      if (r.notice && !r.round && !r.stale) { st.noticed = false; rerender(); return; }
      if (r.notice) st.noticed = false;
      if (r.enabled === false) { st.enabled = false; rk.off = true; QL.quiz.save(); rerender(); return; }
      Object.keys(r.ineligible || {}).forEach(function (k) { if (!rk.res[k]) rk.res[k] = { s: 'not_counted', r: r.ineligible[k] }; });
      if (finished.has(round)) { drainOutbox(); return; }
      // A saved nonce finds the same server round again after a reload, so only a new nonce
      // needs writing; otherwise merely opening a page would upload the practice record.
      if (QL.quiz.round === round) { if (fresh || rk.closed) QL.quiz.save(); flush(); rerenderQuiz(); }
    }, function (e) {
      registering.delete(n);
      registering.delete(rk.n);
      rk.err = e.message;
      // A brief outage: try again within the same round instead of waiting for the summary.
      // The wait applies even when the round has just ended: its queued copy retries after it.
      if (transient(e)) wait(e);
      rerenderQuiz();
    });
  }
  // Registers a round (or finds the one registered under the same nonce). A round is only
  // ever registered once: a stale reply (finished elsewhere, expired, or participation changed
  // since it began) never leads to a new nonce. Its answers then only fetch results the server
  // already holds, and nothing new counts until the user starts another round themselves.
  // One exception: a brand-new round with zero answers or drafts whose cached setting version
  // was stale refreshes the setting and verifies against the server's clock once (cached, R05).
  function register(rk, items, opts) {
    var body = { nonce: rk.n, items: items };
    if (Number.isSafeInteger(rk.pv)) body.prefVersion = rk.pv;
    if (Number.isSafeInteger(rk.s) && rk.s > 0) {
      body.started = rk.s;
      if (typeof rk.r === 'string') body.practice = rk.r;
      // How long ago the round began, by this page's clock at both ends: a clock that is off by a
      // fixed amount still gives the right age, which the server turns into its own time (R10).
      var age = Date.now() - rk.s;
      if (Number.isSafeInteger(age) && age >= 0) body.age = age;
    }
    return service().request('rankings/rounds', body).then(function (r) {
      delete rk.err;
      if (r.round) { rk.id = r.round; delete rk.it; }
      var known = state.settings && state.settings.version;
      var canRetry = !!(r.stale && r.reason === 'participation_changed' && !r.round &&
        opts && opts.round && !retried.has(rk) && !finished.has(opts.round) && unsubmitted(opts.round, rk));
      if (canRetry) {
        retried.add(rk);
        checking.add(opts.round);
        rerenderQuiz();
        return loadSettings(true).then(function (loaded) {
          checking.delete(opts.round);
          if (opts.round.rk !== rk || finished.has(opts.round) || !loaded || !loaded.enabled || !unsubmitted(opts.round, rk)) {
            if (loaded && !loaded.enabled) rk.off = true;
            rk.closed = true;
            Object.keys(rk.q || {}).forEach(function (k) { rk.res[k] = { s: 'not_counted', r: 'participation_changed' }; delete rk.q[k]; });
            rerender();
            return r;
          }
          rk.pv = loaded.version;
          rk.n = nonce();
          registering.add(rk.n);
          return register(rk, items, opts);
        });
      }
      // A cached setting that another device changed: read it again, so the switch and the next
      // round use the current one without a visit to the account page (R05).
      if (Number.isSafeInteger(r.prefVersion) && r.prefVersion !== known) loadSettings(true).then(function () { rerender(); });
      if (r.stale) {
        rk.closed = true;
        if (!rk.id) Object.keys(rk.q || {}).forEach(function (k) { rk.res[k] = { s: 'not_counted', r: r.reason || 'round_closed' }; delete rk.q[k]; });
      }
      return r;
    });
  }
  // An answer that cannot count for the rankings (an old draft kept ungraded, for example).
  function skip(key, reason) {
    var round = QL.quiz.round, rk = round && round.rk;
    if (!rk || rk.off || rk.res[key]) return;
    rk.res[key] = { s: 'not_counted', r: reason };
    if (rk.q) delete rk.q[key];
  }
  // written: the version mark of what the learner answered (a draft keeps the mark of the
  // version it was written for). Only an answer to the version the round registered can count.
  function onAnswer(q, resp, written) {
    var round = QL.quiz.round;
    if (!round || !signedIn()) return;
    var rk = round.rk;
    if (!rk || rk.off) return;
    if (rk.res[q.key]) return;
    var registered = round.marks && round.marks[q.key];
    if (written && registered && written !== registered) { rk.res[q.key] = { s: 'not_counted', r: 'version_changed' }; return; }
    if (rk.closed && rk.q[q.key] === undefined) { rk.res[q.key] = { s: 'not_counted', r: 'round_closed' }; return; }
    if (QL.types.get(q.type).mode === 'text') {
      rk.res[q.key] = { s: 'not_counted', r: 'self_assessed' };
      return;
    }
    // The page shows a newer wording or answer than the one registered for this round.
    // The server would grade the registered version, so this answer stays personal only.
    var change = QL.quiz.change && QL.quiz.change(q.key);
    if (change === 'answer' || change === 'text') {
      rk.res[q.key] = { s: 'not_counted', r: 'version_changed' };
      return;
    }
    rk.q[q.key] = resp;
    if (QL.grading && QL.grading.fingerprint) (rk.fp || (rk.fp = {}))[q.key] = QL.grading.fingerprint(q);
    flush(round);
  }

  /* ---------- delivery: retries, Retry-After and unconfirmed answers after a round ends ---------- */

  // Rounds that ended on this page while answers or the closing request were still
  // unconfirmed. They keep retrying after the summary is left, and survive a reload of
  // this tab (sessionStorage, per account), so a temporary outage never loses a result.
  var outbox = [], retryAt = 0, retryTimer = null, backoff = 0, outboxOwner = '', retryHard = false;
  function account() { var s = service(), u = s && s.user(); return u ? u.uid : ''; }
  function outboxKey() { return 'quiz-ledger.rank-outbox.' + outboxOwner; }
  function serial(o) {
    var out = { n: o.rk.n, id: o.rk.id || null, pv: o.rk.pv, s: o.rk.s, r: o.rk.r, closed: !!o.rk.closed, q: o.rk.q, fp: o.rk.fp || {}, res: o.rk.res };
    if (!out.id && Array.isArray(o.rk.it) && o.rk.it.length) out.it = o.rk.it.slice();
    return out;
  }
  function pendingList() {
    return outboxOwner && outboxOwner === account() ? outbox.filter(function (o) { return pendingKeys(o.rk).length; }).map(serial) : [];
  }
  var sentPending = '[]';
  // The account copy refused new unconfirmed rounds (over capacity): they stay with this page only.
  var overCapacity = false;
  function cloudFull(value) {
    if (value !== undefined && !!value !== overCapacity) { overCapacity = !!value; if (QL.quiz.summary) rerenderQuiz(); }
    return overCapacity;
  }
  function doneList() { return outboxOwner && outboxOwner === account() ? done.slice() : []; }
  // A finished entry reports each answer it had confirmed ("nonce key"), so the account copy
  // removes exactly those and keeps another device's answers to the same round (R14).
  function confirmEntry(rk) {
    Object.keys(rk.res || {}).forEach(function (k) {
      if (rk.res[k].s === 'pending') return;
      var a = rk.n + ' ' + k;
      if (done.indexOf(a) < 0) { done.push(a); if (done.length > 200) done.shift(); }
    });
  }
  function saveOutbox() {
    var list = outbox.map(serial);
    try {
      if (list.length) root.sessionStorage.setItem(outboxKey(), JSON.stringify(list));
      else root.sessionStorage.removeItem(outboxKey());
    } catch (e) { /* storage blocked: the account copy below still keeps them */ }
    // Also keep them with the account's practice copy, so closing the tab, a reload on
    // another device or a browser that blocks storage never loses a result.
    // Each page sends only its own entries plus the nonces it finished: the account copy merges
    // them per round, so two devices never overwrite each other's unconfirmed answers.
    var cloud = JSON.stringify([pendingList(), doneList()]);
    if (cloud !== sentPending && QL.store.journal) { sentPending = cloud; QL.store.journal({ type: 'rank-pending', list: pendingList(), ack: doneList() }); }
  }
  // Rounds from the account copy or this tab's storage. A round this page already holds gains
  // the answers it does not have yet (another device answered other questions of it).
  function merge(list) {
    var added = 0;
    (Array.isArray(list) ? list : []).forEach(function (x) {
      if (!x || typeof x.n !== 'string' || !x.q || typeof x.q !== 'object') return;
      var have = outbox.filter(function (o) { return o.rk.n === x.n; })[0];
      if (!have) {
        var entry = { n: x.n, id: x.id || null, pv: x.pv, s: x.s, r: x.r, closed: !!x.closed, q: x.q || {}, fp: x.fp || {}, res: x.res || {} };
        if (!entry.id && Array.isArray(x.it) && x.it.length) entry.it = x.it.slice();
        outbox.push({ rk: entry });
        added++;
        return;
      }
      var rk = have.rk;
      if (!rk.id && x.id) { rk.id = x.id; delete rk.it; }
      if (!rk.id && !rk.it && Array.isArray(x.it) && x.it.length) rk.it = x.it.slice();
      Object.keys(x.q).forEach(function (k) {
        if (rk.q[k] !== undefined || (rk.res[k] && rk.res[k].s !== 'pending')) return;
        rk.q[k] = x.q[k];
        if (x.fp && x.fp[k]) (rk.fp || (rk.fp = {}))[k] = x.fp[k];
        added++;
      });
    });
    return added;
  }
  function loadOutbox() {
    outboxOwner = account();
    outbox = [];
    try { merge(JSON.parse(root.sessionStorage.getItem(outboxKey()) || '[]')); } catch (e) { /* unreadable */ }
    merge(QL.community && QL.community.rankPending ? QL.community.rankPending() : []);
    sentPending = JSON.stringify([pendingList(), doneList()]);
    try {
      var until = Number(root.sessionStorage.getItem('quiz-ledger.rank-wait.' + outboxOwner)) || 0;
      if (until > Date.now()) {
        retryAt = until; retryHard = true;
        arm();
      }
    } catch (e) { /* storage blocked */ }
  }
  function adoptPending(list) {
    if (!signedIn() || outboxOwner !== account()) return;
    if (merge(list)) drainOutbox();
  }
  function forgetLocal() {
    try { root.sessionStorage.removeItem(outboxKey()); } catch (e) { /* storage blocked */ }
    outbox = []; outboxOwner = ''; sentPending = '[]'; done = []; overCapacity = false;
  }
  function pendingKeys(rk) {
    return Object.keys(rk.q || {}).filter(function (k) { return !rk.res[k] || rk.res[k].s === 'pending'; });
  }
  function transient(e) { return !e.status || e.status === 429 || e.status >= 500; }
  function wait(e) {
    var ms = e && e.status === 429 ? Math.max(1, Number(e.retryAfter) || 30) * 1000 : Math.min(60000, 1000 * Math.pow(2, backoff++));
    retryAt = Date.now() + ms;
    retryHard = !!(e && e.status === 429);
    // A reload of this tab keeps honouring the server's Retry-After.
    if (retryHard) try { root.sessionStorage.setItem('quiz-ledger.rank-wait.' + outboxOwner, String(retryAt)); } catch (x) { /* storage blocked */ }
    arm();
  }
  // One timer for the earliest moment a request may go again. Timers can fire a little before
  // Date.now() reaches retryAt; then it is armed again instead of leaving answers unsent.
  function arm() {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(function () {
      retryTimer = null;
      if (Date.now() < retryAt) arm(); else flush();
    }, Math.max(1, retryAt - Date.now()));
  }
  // Send every queued answer of one round, in order. Returns true when none is left pending.
  function deliver(rk, owner) {
    if (!rk || !rk.id || !signedIn()) return Promise.resolve(false);
    if (sending.has(rk)) return sending.get(rk);
    var task = Promise.resolve().then(async function () {
      while (signedIn() && account() === outboxOwner && (!owner || owner.rk === rk)) {
        var key = pendingKeys(rk)[0];
        if (!key) return true;
        if (Date.now() < retryAt) return false;      // honour Retry-After and backoff for every request
        try {
          var body = { round: rk.id, key: key, response: rk.q[key] };
          if (rk.fp && rk.fp[key]) body.fingerprint = rk.fp[key];
          var r = await service().request('rankings/answers', body);
          backoff = 0;
          rk.res[key] = r.counted ? { s: 'counted', c: r.correct } : { s: 'not_counted', r: r.reason };
          delete rk.q[key];
          if (rk.fp) delete rk.fp[key];
          if (r.reason === 'participation_changed' || r.reason === 'ranking_disabled') await loadSettings(true);
        } catch (e) {
          if (transient(e)) { rk.res[key] = { s: 'pending', e: e.message }; wait(e); return false; }
          // A definite refusal (for example an invalid answer) is final; nothing is retried.
          rk.res[key] = { s: 'not_counted', r: e.status === 413 ? 'invalid' : 'unavailable' };
          delete rk.q[key];
        }
      }
      return false;
    }).finally(function () { sending.delete(rk); });
    sending.set(rk, task);
    return task;
  }
  // One drain at a time per page. Overlapping triggers (reconnect, retry button, timer, a
  // finishing round) used to run side by side and remove entries by stale positions, so a
  // second round's answers could vanish (third acceptance round, R14). Entries are removed by
  // identity once confirmed, and their nonces are reported as done to the account copy.
  var draining = null, drainAgain = false, done = [];
  function drainOutbox() {
    if (draining) { drainAgain = true; return draining; }
    draining = (async function () {
      try { do { drainAgain = false; await drainOnce(); } while (drainAgain && signedIn() && Date.now() >= retryAt); }
      finally { draining = null; }
    })();
    return draining;
  }
  async function drainOnce() {
    if (!signedIn() || account() !== outboxOwner) return;
    var list = outbox.slice();
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      if (outbox.indexOf(entry) < 0) continue;
      if (!entry.rk.id) {
        if (Date.now() < retryAt) { arm(); break; }
        if (registering.has(entry.rk.n)) continue;     // the page's own request is still on its way
        // Registration had not finished before a reload; the same nonce finds the server round.
        // Preserve the original fixed item list so another device's answers are never rejected as not_in_round.
        try {
          var regItems = (Array.isArray(entry.rk.it) && entry.rk.it.length) ? entry.rk.it.slice() : Object.keys(entry.rk.q);
          Object.keys(entry.rk.q).forEach(function (k) { if (regItems.indexOf(k) < 0) regItems.push(k); });
          var reg = await register(entry.rk, regItems);
          if (!reg.round) { Object.keys(entry.rk.q).forEach(function (k) { entry.rk.res[k] = { s: 'not_counted', r: reg.reason || 'round_closed' }; }); entry.rk.q = {}; }
        } catch (e) { if (transient(e)) { wait(e); break; } entry.rk.q = {}; }
      }
      if (entry.rk.id && !await deliver(entry.rk, null)) { if (pendingKeys(entry.rk).length) break; }
      var closed = !entry.rk.id;
      for (var tries = 0; !closed && tries < 4; tries++) {
        if (pendingKeys(entry.rk).length) {
          if (!await deliver(entry.rk, null) && pendingKeys(entry.rk).length) break;
        }
        if (pendingKeys(entry.rk).length || Date.now() < retryAt) break;
        var fin;
        try { fin = await service().request('rankings/rounds/' + entry.rk.id + '/finish', {}); }
        catch (e) { if (transient(e)) { wait(e); break; } closed = true; break; }
        if (fin && fin.ok === false && Array.isArray(fin.pending) && fin.pending.length) {
          // Account copy holds confirmed answers from another device for this round: merge and
          // deliver them before closing, and sync our confirmations so non-scored items clear.
          var got = 0;
          fin.pending.forEach(function (x) {
            if (!x || !x.q) return;
            Object.keys(x.q).forEach(function (k) {
              if (entry.rk.q[k] !== undefined || (entry.rk.res[k] && entry.rk.res[k].s !== 'pending')) return;
              entry.rk.q[k] = x.q[k];
              if (x.fp && x.fp[k]) (entry.rk.fp || (entry.rk.fp = {}))[k] = x.fp[k];
              got++;
            });
          });
          if (!got) {
            confirmEntry(entry.rk);
            saveOutbox();
            if (QL.community && QL.community.flushPractice) await QL.community.flushPractice();
          }
          continue;
        }
        closed = true;
      }
      if (closed && !pendingKeys(entry.rk).length) {
        var at = outbox.indexOf(entry);
        if (at >= 0) outbox.splice(at, 1);
        confirmEntry(entry.rk);
      }
    }
    saveOutbox();
  }
  // Without a round: retry everything this page still owes the server.
  function flush(round) {
    if (!round) {
      // An explicit retry may cut a network backoff short, never a server's Retry-After.
      if (!retryHard && retryAt > Date.now()) retryAt = 0;
      var current = QL.quiz.round;
      return Promise.all([current ? flush(current) : null, drainOutbox()]).then(function () { if (QL.quiz.summary) rerenderQuiz(); });
    }
    var rk = round.rk;
    if (rk && !rk.id && !rk.off && !rk.closed && signedIn() && Date.now() >= retryAt) attach(round);   // registration failed earlier
    if (!rk || !rk.id || !signedIn()) return Promise.resolve();
    var before = JSON.stringify(rk.res);
    return deliver(rk, round).then(function () {
      // Save only when a result arrived: an idle flush must not upload the practice record.
      if (QL.quiz.round === round && JSON.stringify(rk.res) !== before) { QL.quiz.save(); rerenderQuiz(); }
    });
  }
  function onFinish(round) {
    var rk = round && round.rk;
    if (!rk || rk.off || !signedIn()) return;
    finished.add(round);
    if (!rk.id && !Object.keys(rk.q || {}).length) return;
    if (!rk.id && !Array.isArray(rk.it) && Array.isArray(round.items)) rk.it = round.items.slice();
    if (outboxOwner !== account()) loadOutbox();
    outbox.push({ rk: rk });
    saveOutbox();
    drainOutbox().then(function () { if (QL.quiz.summary) rerenderQuiz(); });
  }
  // Shown on the summary page: answers whose ranking result is still unconfirmed.
  function summaryNote() { return '<div id="rankSummary">' + summaryInner() + '</div>'; }
  function summaryInner() {
    if (!signedIn()) return '';
    var n = outbox.reduce(function (sum, o) { return sum + pendingKeys(o.rk).length; }, 0);
    if (!n) return '';
    // Personal and ranking states are reported separately; "you may leave" is only said when
    // the account copy (which also carries these answers) is actually saved.
    var mine = personal(), saved = mine === tr('个人已保存', 'Saved');
    // Never promise more than the account copy holds (fourth acceptance round, R14).
    if (overCapacity) return '<p class="rank-status" role="alert">' + h(tr(n + ' 题的排名待确认。待交答案超出账号能代存的数量，有一部分只在本页：请勿关闭本页，计分恢复后会自动提交；也可先导出备份。',
      n + ' answers are waiting for ranking confirmation. There are more than your account can hold for later, so some are only on this page: keep it open until scoring is back, or export a backup first.')) + '</p>';
    if (!saved) return '<p class="rank-status" role="alert">' + h(tr(n + ' 题的排名待确认。' + mine + '：请先导出备份或重试同步；在此之前请勿关闭本页，否则这些排名可能无法补交。',
      n + ' answers are waiting for ranking confirmation. ' + mine + ': export a backup or retry sync first, and keep this page open until then or these results may be lost.')) + '</p>';
    return '<p class="rank-status" role="status">' + h(tr(n + ' 题的排名待确认：个人记录与待交答案已保存到账号，计分恢复后会自动提交，可以离开本页。',
      n + ' answers are waiting for ranking confirmation. They are saved with your account and sent automatically when scoring is back. You may leave this page.')) + '</p>';
  }
  // Called by the practice sync whenever its state changes, so the badge never says "saved" after a refusal.
  function paintPersonal() {
    var box = root.document.getElementById && root.document.getElementById('rankSummary');
    if (box) box.innerHTML = summaryInner();
    var els = root.document.querySelectorAll ? root.document.querySelectorAll('.rank-personal') : [];
    Array.prototype.forEach.call(els, function (el) { el.textContent = personal(); });
  }
  function personal() {
    var status = QL.community && QL.community.syncStatus ? QL.community.syncStatus() : '';
    if (/^保存失败|^Not saved/.test(status)) return tr('个人记录保存失败', 'Practice not saved');
    if (/^待同步|^同步中|^Waiting|^Syncing/.test(status)) return tr('个人记录待同步', 'Practice waiting to sync');
    // Only a confirmed save counts as saved: a first read that failed, an unrestored import or
    // any other state means this page holds answers the account may not have (R14).
    if (/^已同步|^Synced/.test(status)) return tr('个人已保存', 'Saved');
    return tr('个人记录未确认保存', 'Practice not confirmed saved');
  }
  function badge(key) {
    var round = QL.quiz.round;
    if (!round || !signedIn() || !round.answers[key]) return '';
    var rk = round.rk, res = rk && rk.res && rk.res[key], text, cls = 'rank-status';
    var mine = '\u0000';   // replaced by the live personal-save state below
    if (rk && rk.imported) text = tr('导入的轮次不计排名 · ', 'Imported round, not ranked · ') + mine;
    else if (!rk || rk.off) text = tr('未参与排行榜 · ', 'Not in the rankings · ') + mine;
    else if (res && res.s === 'counted') { text = tr('已计入排名', 'Counted for the rankings'); cls += ' is-ok'; }
    else if (res && res.s === 'not_counted') text = tr('本题不计排名 · ', 'Not counted · ') + reason(res.r);
    else text = mine + tr(' · 排名待确认', ' · ranking pending');
    if (round.answers[key].ok === null && (!res || res.s !== 'counted')) text += tr('（个人自评不影响榜单）', ' (self-assessment never changes rankings)');
    return '<p class="' + cls + '" role="status">' + h(text).replace('\u0000', '<span class="rank-personal">' + h(personal()) + '</span>') + '</p>';
  }
  function quizBanner() {
    var out = noticeBanner();
    var round = QL.quiz && QL.quiz.round;
    if (round && checking.has(round)) {
      out += '<div class="banner banner--note ranking-checking" role="status"><p>' +
        h(tr('正在核对最新参榜状态；现在直接提交将仅计个人练习，稍候片刻即可按最新参榜状态计分。',
          'Checking your latest ranking setting. Submitting now counts for personal practice only; wait a moment to score under your current setting.')) +
        '</p></div>';
    }
    return out;
  }

  /* ---------- the rankings page ---------- */

  function rulesShort() {
    return tr('题库正确率榜按该题库的正确率（答对次数 ÷ 有效作答次数）排序，达到 70% 即可上榜；全站刷题量榜按有效作答次数排序，总正确率须不低于 70%。只计登录并参榜后在内置或已审核公开题库中由服务器判定的作答。',
      'Bank boards rank correct ÷ scored attempts and require at least 70% in that bank. The site board ranks scored attempts and needs at least 70% overall. Only server-graded answers in built-in or approved public banks, while you take part, count.');
  }
  function rulesFull() {
    var zh = ['题库正确率榜要求该题库正确率至少达到 70%，全站刷题量榜要求总正确率至少达到 70%。',
      '每次在新的练习轮次中作答都会计入；同一轮重复提交、断网重发、刷新或换设备续做同一题只算一次。',
      '判断、单选、多选和能自动判定的填空计入；需要自评的填空、空答案和跳过的题不计。个人记录与榜单口径可能不同。',
      '名次相同则并列（1、2、2、4）。百分比仅在显示时保留两位小数，门槛按精确分数判断。',
      '榜单只显示账号用户名和成绩，不显示姓名、学校、邮箱或作答内容。关闭参榜后立即从两榜移除，关闭期间的练习不补记。',
      '题库下架后停止计分并从榜单和总量中排除；清空个人记录、导入备份不会改变榜单。'];
    var en = ['Bank boards require at least 70% accuracy in the selected bank. The volume board requires at least 70% overall.',
      'Every answer in a new practice round counts. Repeats within a round, resends, reloads and continuing on another device count once.',
      'True/false, single and multiple choice and automatically gradable blanks count. Self-assessed blanks, empty answers and skips do not. Personal statistics may differ from the boards.',
      'Equal scores share a rank (1, 2, 2, 4). Percentages are rounded only for display; the threshold uses exact fractions.',
      'Boards show only account usernames and scores. Leaving removes you from both boards at once; practice while away is never added later.',
      'Taken-down banks stop counting and leave every board and total. Clearing personal records or importing backups never changes the boards.'];
    return '<ul class="ranking-rules">' + (QL.lang === 'zh' ? zh : en).map(function (x) { return '<li>' + h(x) + '</li>'; }).join('') + '</ul>';
  }
  function statusText(me, kind) {
    if (!me) return '';
    var n = me.correct + ' / ' + me.attempts;
    switch (me.status) {
      case 'ranked': return tr('你的名次：第 ', 'Your rank: #') + me.rank + tr(' 名', '') + ' · ' + percent(me.correct, me.attempts) + ' (' + n + ')';
      case 'disabled': return tr('你已关闭参榜，不在榜单中。', 'You are not taking part.');
      case 'no_records': return tr('暂无有效作答记录。', 'No scored answers yet.');
      case 'below_threshold':
        var rate = percent(me.correct, me.attempts);
        return (kind === 'accuracy' ? tr('本题库正确率 ', 'Bank accuracy ') : tr('总正确率 ', 'Overall accuracy ')) +
          (rate === '70.00%' ? tr('略低于 70%', 'just below 70%') : rate) + ' (' + n + ') · ' +
          tr('再接再厉！复习一下错题，达到 70% 就能上榜。', 'Keep going! Review your mistakes and reach 70% to join the board.');
      default: return '';
    }
  }
  function medalHTML(rank) {
    var medal = ['🥇', '🥈', '🥉'][rank - 1];
    return medal ? '<span class="ranking-medal" aria-hidden="true" data-medal="' + medal + '"></span>' : '';
  }
  function personalHTML(me, kind) {
    var badge = me && me.status === 'ranked' ? medalHTML(me.rank) : '';
    return '<p class="ranking-me" role="status"' + (badge ? ' data-place="' + me.rank + '"' : '') + '>' +
      badge + h(statusText(me, kind)) + '</p>';
  }
  function table(data) {
    if (!data.rows.length) return '<p class="muted">' + tr('榜单暂时为空。', 'No one is on this board yet.') + '</p>';
    var volume = data.kind === 'volume';
    var head = '<tr><th scope="col">' + tr('名次', 'Rank') + '</th><th scope="col">' + tr('用户名', 'Username') + '</th>' +
      (volume ? '<th scope="col" class="num">' + tr('刷题次数', 'Attempts') + '</th><th scope="col" class="num">' + tr('答对次数', 'Correct') + '</th><th scope="col" class="num">' + tr('总正确率', 'Accuracy') + '</th>'
        : '<th scope="col" class="num">' + tr('正确率', 'Accuracy') + '</th><th scope="col" class="num">' + tr('答对次数', 'Correct') + '</th><th scope="col" class="num">' + tr('有效作答', 'Attempts') + '</th>') + '</tr>';
    var body = data.rows.map(function (r) {
      // Use the competition rank, including ties across pages.
      var badge = medalHTML(r.rank);
      var cells = volume ? [r.attempts, r.correct, percent(r.correct, r.attempts)] : [percent(r.correct, r.attempts), r.correct, r.attempts];
      return '<tr' + (badge ? ' data-place="' + r.rank + '"' : '') + (r.self ? ' class="is-self" aria-current="true"' : '') +
        '><td class="num">' + badge + r.rank + '</td><td class="ranking-name" dir="auto">' + h(r.username) +
        (r.self ? ' <span class="tag">' + tr('我', 'Me') + '</span>' : '') + '</td>' + cells.map(function (c) { return '<td class="num">' + h(String(c)) + '</td>'; }).join('') + '</tr>';
    }).join('');
    return '<div class="ranking-table"><table><caption class="sr-only">' + h(volume ? tr('全站刷题量榜', 'Site-wide volume board') : tr('题库正确率榜', 'Bank accuracy board')) +
      '</caption><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>';
  }
  function pager(data) {
    var pages = Math.max(1, Math.ceil(data.total / data.size));
    return '<div class="row pager"><button type="button" class="btn btn--sm" data-act="rank-page" data-arg="' + (data.page - 1) + '"' + (data.page <= 0 ? ' disabled' : '') + '>' + tr('上一页', 'Previous') + '</button>' +
      '<span class="num">' + (data.page + 1) + ' / ' + pages + ' · ' + tr('共 ', '') + data.total + tr(' 人', ' people') + '</span>' +
      '<button type="button" class="btn btn--sm" data-act="rank-page" data-arg="' + (data.page + 1) + '"' + (data.page + 1 >= pages ? ' disabled' : '') + '>' + tr('下一页', 'Next') + '</button></div>' +
      (data.reset ? '<p class="muted rank-reset" role="status">' + tr('名次已变化，已回到第一页重新读取。', 'The order changed, so the board restarted from page one.') + '</p>' : '');
  }
  // Only the newest read may change the page: leaving, re-entering, switching account,
  // board or bank, or a newer page request makes every earlier reply stale (second
  // acceptance round, group 3). A stale reply is dropped, never shown, even if it arrives last.
  var readSeq = 0;
  function readKey() { return [account(), state.tab, state.tab === 'volume' ? '' : state.bank, state.page].join('|'); }
  async function refresh() {
    var s = service();
    if (!s || !s.user()) return;
    var mine = ++readSeq;
    var current = function () { return mine === readSeq; };
    state.loading = true; state.error = '';
    try {
      // Re-read the setting on every entry: another device may have changed it.
      if (!state.settingsFresh) { await loadSettings(true); if (!current()) return; state.settingsFresh = true; }
      if (!state.banks) { var banks = (await s.request('rankings/banks')).banks; if (!current()) return; state.banks = banks; }
      if (state.tab === 'accuracy' && !state.bank) {
        var round = QL.quiz.round || QL.quiz.summary, ids = round && round.courses || QL.ui.selected || [];
        state.bank = (state.banks.find(function (b) { return ids.indexOf(b.id) >= 0; }) || state.banks[0] || {}).id || '';
      }
      var key = readKey(), tab = state.tab;
      var path = tab === 'volume' ? 'rankings/volume?' : 'rankings/accuracy?bankId=' + encodeURIComponent(state.bank) + '&';
      var data = await s.request(path + 'page=' + state.page + '&size=' + state.size + (state.generation !== null ? '&generation=' + state.generation : ''));
      if (!current() || key !== readKey() || data.kind !== tab) return;
      state.generation = data.generation;
      state.page = data.page;
      state.data = data;
    } catch (e) {
      if (!current()) return;
      state.data = null;
      state.error = e.message;
    } finally { if (current()) state.loading = false; }
    if (current() && location.hash === '#rankings') QL.render(true);
  }
  // Entering the page (from another view, after the tab was hidden, or when the browser
  // restores it) always reads the boards again. Old names are hidden until the new reply
  // arrives, so somebody who left the rankings never reappears from a cached view.
  function invalidate() { readSeq++; state.settingsFresh = false; state.loading = false; state.data = null; state.generation = null; state.error = ''; state.page = 0; }
  function mounted(name) {
    if (name !== 'rankings' && state.active) { state.active = false; readSeq++; state.loading = false; }
    // The account page shows the switch: read the setting again each time it is opened, so a
    // change made on another device is not shown the old way round.
    if (name !== 'account') state.accountRead = false;
    else if (!state.accountRead && signedIn()) {
      state.accountRead = true;
      var before = JSON.stringify(state.settings);
      loadSettings(true).then(function () { if (JSON.stringify(state.settings) !== before) rerender(); });
    }
  }
  function revisit() {
    if (!signedIn() || location.hash !== '#rankings') return;
    invalidate();
    refresh();
    QL.render(true);
  }
  function view() {
    var s = service();
    if (!state.active) { state.active = true; invalidate(); }
    var title = tr('排行榜', 'Rankings');
    var hosted = s && s.hosted;
    if (!hosted || !s.user()) {
      var link = s && s.enabled ? (hosted ? '#account' : s.origin + '/#account') : '';
      return { title: title, sub: tr('仅登录用户可查看', 'Signed-in users only'), right: '', body: '<div class="pad stack"><section class="panel"><p>' +
        tr('排行榜只在账号站登录后显示。游客仍可直接练习公开题库。', 'Rankings are shown on the account site after you sign in. Guests can still practise public banks.') + '</p>' +
        (link ? '<a class="btn btn--solid" href="' + h(link) + '">' + tr('登录后查看', 'Sign in to view') + '</a>' : '') + rulesFull() + '</section></div>' };
    }
    if (!state.data && !state.loading && !state.error) refresh();
    var tabs = '<div class="segmented" role="tablist"><button type="button" role="tab" data-act="rank-tab" data-arg="accuracy" aria-pressed="' + (state.tab === 'accuracy') + '">' +
      tr('题库正确率', 'Bank accuracy') + '</button><button type="button" role="tab" data-act="rank-tab" data-arg="volume" aria-pressed="' + (state.tab === 'volume') + '">' + tr('全站刷题量', 'Site-wide volume') + '</button></div>';
    var body = '<div class="pad stack">' + noticeBanner();
    var picker = '';
    if (state.tab === 'accuracy' && state.banks) {
      picker = '<label class="ranking-bank"><span>' + tr('选择题库', 'Bank') + '</span><select id="rankBank">' + state.banks.map(function (b) {
        return '<option value="' + h(b.id) + '"' + (b.id === state.bank ? ' selected' : '') + '>' + h(b.title) + '</option>';
      }).join('') + '</select></label>';
      var round = QL.quiz.round;
      if (round && round.courses.length > 1) {
        picker += '<div class="chips">' + round.courses.filter(function (id) { return state.banks.some(function (b) { return b.id === id; }); }).map(function (id) {
          return '<button type="button" class="chip' + (id === state.bank ? ' is-on' : '') + '" data-act="rank-bank" data-arg="' + h(id) + '">' + h((QL.catalog.courses[id] || {}).code || id) + '</button>';
        }).join('') + '</div>';
      }
    }
    var content;
    if (state.loading && !state.data) content = '<p class="muted" aria-live="polite">' + QL.t('ui.loading') + '</p>';
    else if (state.error) content = '<div class="banner"><p>' + tr('排行榜暂时不可用：', 'Rankings are unavailable: ') + h(state.error) + '</p><button type="button" class="btn" data-act="rank-retry">' + tr('重试', 'Retry') + '</button></div>';
    else if (state.data) content = personalHTML(state.data.me, state.data.kind) + table(state.data) + pager(state.data);
    else content = '';
    body += '<section class="panel"><div class="panel__head"><h3 class="panel__title">' + (state.tab === 'volume' ? tr('全站刷题量榜', 'Site-wide volume') : tr('题库正确率榜', 'Bank accuracy')) + '</h3>' + tabs + '</div>' +
      picker + content + '</section>';
    body += '<section class="panel"><div class="panel__head"><h3 class="panel__title">' + tr('规则与参榜', 'Rules and participation') + '</h3></div>' + toggle() + rulesFull() + '</section></div>';
    return { title: title, sub: tr('真实账号的服务器判分成绩', 'Server-graded results of real accounts'), right: '', body: body };
  }

  function wire(actions) {
    // A cursor belongs to one board and one bank: switching starts a fresh read without one.
    actions['rank-tab'] = function (tab) { readSeq++; state.tab = tab === 'volume' ? 'volume' : 'accuracy'; state.page = 0; state.data = null; state.generation = null; refresh(); QL.render(true); };
    actions['rank-page'] = function (p) { state.page = Math.max(0, Number(p) || 0); refresh(); };
    actions['rank-bank'] = function (id) { readSeq++; state.bank = id; state.page = 0; state.data = null; state.generation = null; refresh(); QL.render(true); };
    actions['rank-retry'] = function () { state.error = ''; state.banks = null; refresh(); QL.render(true); };
    actions['rank-ack'] = acknowledge;
    actions['rank-toggle'] = function (v) { return setEnabled(v === '1'); };
    root.document.addEventListener('change', function (e) {
      if (e.target.id === 'rankBank') { readSeq++; state.bank = e.target.value; state.page = 0; state.data = null; state.generation = null; refresh(); }
    });
    // Reconnecting may cut a network backoff short, never the server's Retry-After.
    root.addEventListener('online', function () { if (!retryHard || retryAt <= Date.now()) { retryAt = 0; backoff = 0; } flush(); });
    root.addEventListener('pageshow', function (e) { if (e && e.persisted) revisit(); });
    root.addEventListener('focus', revisit);
    if (root.document.addEventListener) root.document.addEventListener('visibilitychange', function () { if (root.document.visibilityState === 'visible') revisit(); });
  }
  function boardLink(courseId) {
    if (!signedIn()) return '';
    var label = tr('本库排行榜', 'Bank ranking');
    return '<a class="linkbtn" href="#rankings" data-act="rank-open" data-arg="' + h(courseId) + '" title="' + label + '">' + label + '</a>';
  }
  function open(courseId) {
    if (courseId) state.bank = courseId;
    state.tab = 'accuracy'; state.page = 0; state.data = null; state.generation = null;
  }
  async function start() {
    if (!signedIn()) return;
    loadOutbox();
    await loadSettings();
    if (QL.quiz.round) attach(QL.quiz.round);
    if (outbox.length) drainOutbox();
  }

  QL.rankings = { view: view, wire: wire, start: start, attach: attach, onAnswer: onAnswer, onFinish: onFinish, flush: flush, summaryNote: summaryNote, mounted: mounted, paintPersonal: paintPersonal,
    pendingList: pendingList, doneList: doneList, adoptPending: adoptPending, forgetLocal: forgetLocal, skip: skip, cloudFull: cloudFull,
    badge: badge, quizBanner: quizBanner, accountPanel: accountPanel, boardLink: boardLink, open: open, state: state, percent: percent };
  QL.views.rankings = view;
})(window);
