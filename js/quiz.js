/* quiz.js — building a round and grading it.
 *
 * A round is one sitting: a fixed list of questions grouped by type, each type
 * a tab that remembers its own position. The round is saved after every step,
 * so leaving the page or reloading never loses it. Ending the round settles it.
 */
(function (root) {
  'use strict';
  // In Node (server/grading), root is a private object so nothing leaks into globalThis.
  var QL = root.QL = root.QL || {};
  var types = typeof module !== 'undefined' && module.exports ? require('./types.js') : QL.types;
  var TYPES = types.ids;
  function roundId() {
    var bytes = new Uint8Array(12), c = root.crypto || (typeof globalThis !== 'undefined' && globalThis.crypto);
    if (c && c.getRandomValues) c.getRandomValues(bytes); else for (var i = 0; i < bytes.length; i++) bytes[i] = Math.random() * 256;
    return Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }

  function shuffle(a) {
    var b = a.slice();
    for (var i = b.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1)), tmp = b[i];
      b[i] = b[j]; b[j] = tmp;
    }
    return b;
  }

  var grade = types.grade, answerText = types.answerText;
  function blankMatches(typed, accepted, tolerance) {
    return accepted.some(function (ref) { return types.matches(typed, ref, tolerance); });
  }

  /* ---------- shared, DOM-free scoring rules (web page and account service) ---------- */

  /**
   * Validate a raw response before grading it for the rankings. Returns
   * { ok: true | false | null, reason } where null means "not scored":
   * empty, malformed or self-assessed answers never enter a ranking.
   */
  function strictGrade(q, resp) {
    if (!q || TYPES.indexOf(q.type) < 0) return { ok: null, reason: 'unknown_type' };
    if (q.type === 'true_false') {
      if (typeof resp !== 'boolean') return { ok: null, reason: 'invalid' };
      return { ok: resp === q.answer, reason: '' };
    }
    var labels = (q.options || []).map(function (o) { return o && o.label; });
    if (q.type === 'single_choice') {
      if (typeof resp !== 'string' || !resp) return { ok: null, reason: resp === '' || resp == null ? 'empty' : 'invalid' };
      if (labels.indexOf(resp) < 0) return { ok: null, reason: 'invalid' };
      return { ok: resp === q.answer, reason: '' };
    }
    if (q.type === 'multiple_choice' || q.type === 'partial_choice') {
      if (!Array.isArray(resp)) return { ok: null, reason: 'invalid' };
      if (!resp.length) return { ok: null, reason: 'empty' };
      if (resp.length > labels.length || !resp.every(function (x) { return typeof x === 'string' && labels.indexOf(x) >= 0; }) ||
          resp.some(function (x, i) { return resp.indexOf(x) !== i; })) return { ok: null, reason: 'invalid' };
      return { ok: grade(q, resp).ok, reason: '' };
    }
    var mode = types.get(q.type).mode;
    if (mode === 'ordering' || mode === 'matching') {
      // Each slot must hold one of the question's own labels; an ordering uses each label once.
      // A malformed or partly empty response is not an answer, so it never counts as wrong.
      if (!Array.isArray(resp) || !Array.isArray(q.answer) || resp.length !== q.answer.length) return { ok: null, reason: 'invalid' };
      if (resp.some(function (x) { return x === '' || x == null; })) return { ok: null, reason: 'empty' };
      if (!resp.every(function (x) { return typeof x === 'string' && labels.indexOf(x) >= 0; }) ||
          (mode === 'ordering' && resp.some(function (x, i) { return resp.indexOf(x) !== i; }))) return { ok: null, reason: 'invalid' };
      return { ok: grade(q, resp).ok, reason: '' };
    }
    if (mode === 'text') return { ok: null, reason: 'self_assessed' };
    if (!Array.isArray(resp) || resp.length !== q.answer.length ||
        !resp.every(function (x) { return typeof x === 'string' && x.length <= 500; })) return { ok: null, reason: 'invalid' };
    if (resp.some(function (x) { return !x.trim(); })) return { ok: null, reason: 'empty' };
    var g = grade(q, resp);
    if (g.ok !== null) return { ok: g.ok, reason: '' };
    // A blank is certainly wrong only when the input and every accepted form are plain numbers.
    var wrong = q.answer.some(function (ref, i) {
      var forms = [ref].concat((q.accept && q.accept[i]) || []);
      return !g.parts[i] && types.isNumeric(resp[i]) && forms.every(types.isNumeric);
    });
    return wrong ? { ok: false, reason: '' } : { ok: null, reason: 'self_assessed' };
  }

  /* A short, stable fingerprint of everything that decides a question's grade.
   * Formatting-only edits of the explanation, topic or tags keep the same value. */
  function canonical(v) {
    if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + canonical(v[k]); }).join(',') + '}';
    return JSON.stringify(v === undefined ? null : v);
  }
  function fnv(text) {
    // Two independent 32-bit FNV-1a lanes give a 64-bit identifier without BigInt.
    var a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      a = Math.imul(a ^ c, 16777619) >>> 0;
      b = Math.imul(b ^ c, 2246822519) >>> 0;
    }
    return ('0000000' + a.toString(16)).slice(-8) + ('0000000' + b.toString(16)).slice(-8);
  }
  function fingerprint(q) {
    var answer = q.type === 'multiple_choice' && Array.isArray(q.answer) ? q.answer.slice().sort() : q.answer;
    var options = Array.isArray(q.options) ? q.options.map(function (o) { return [o && o.label, o && o.text]; }) : null;
    return fnv(canonical({ t: q.type, q: q.question, ...(q.prompts ? { prompts: q.prompts } : {}), o: options, a: answer, x: q.accept || null,
      ...(q.tolerance ? { tolerance: q.tolerance } : {}), ...(q.partialCredit != null ? { partialCredit: q.partialCredit } : {}) }));
  }

  /* Task 16: a two-part mark kept in each round, "content.answer". Spacing-only
   * edits keep the same mark; a changed stem/options or a changed answer differ. */
  function squash(v) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); }
  function versionMark(q) {
    var answer = q.type === 'multiple_choice' && Array.isArray(q.answer) ? q.answer.slice().sort() : q.answer;
    var options = Array.isArray(q.options) ? q.options.map(function (o) { return [o && o.label, squash(o && o.text)]; }) : null;
    return fnv(canonical({ t: q.type, q: squash(q.question), ...(q.prompts ? { prompts: q.prompts.map(squash) } : {}), o: options })).slice(0, 8) + '.' +
      fnv(canonical({ a: answer, x: q.accept || null,
      ...(q.tolerance ? { tolerance: q.tolerance } : {}), ...(q.partialCredit != null ? { partialCredit: q.partialCredit } : {}) })).slice(0, 8);
  }
  function compareMark(before, q) {
    if (!before) return null;
    var now = versionMark(q);
    if (now === before) return null;
    return now.split('.')[1] !== String(before).split('.')[1] ? 'answer' : 'text';
  }

  var grading = { grade: grade, strictGrade: strictGrade, fingerprint: fingerprint, versionMark: versionMark, answerText: answerText, blankMatches: blankMatches, RULES: 'r1' };
  QL.grading = grading;

  /* ---------- pools and rounds ---------- */

  var UNTAGGED = ':untagged';   // pseudo-tag that selects questions without tags
  QL.UNTAGGED = UNTAGGED;

  /** Questions matching a set-up: { courses, types, units: {course: [ids]}, difficulty: [0,1,2,3] (0 = unrated), tags: [names, UNTAGGED], scope }. */
  function pool(opts) {
    var out = [];
    (opts.courses || []).forEach(function (cid) {
      var bank = QL.catalog.banks[cid];
      if (!bank) return;
      var units = opts.units && opts.units[cid];
      bank.questions.forEach(function (q) {
        if (opts.keys && opts.keys.indexOf(q.key) < 0) return;
        if (opts.types && opts.types.indexOf(q.type) < 0) return;
        if (units && units.indexOf(q.unit) < 0) return;
        if (opts.difficulty && opts.difficulty.indexOf(q.difficulty || 0) < 0) return;   // 0 = unrated
        if (opts.tags && !(q.tags.length ? q.tags.some(function (tg) { return opts.tags.indexOf(tg) >= 0; }) : opts.tags.indexOf(UNTAGGED) >= 0)) return;
        var s = QL.store.stat(q.key);
        if (opts.scope === 'wrong' && !QL.store.isWrong(s)) return;
        if (opts.scope === 'unseen' && s && s.a > 0) return;
        out.push(q);
      });
    });
    return out;
  }

  function layout(round, list) {
    round.items = []; round.ranges = {}; round.pos = {};
    TYPES.forEach(function (ty) {
      var start = round.items.length;
      list.forEach(function (q) { if (q.type === ty) round.items.push(q.key); });
      if (round.items.length > start) { round.ranges[ty] = [start, round.items.length]; round.pos[ty] = start; }
    });
  }

  /* Task 25: review by topic. Only this learner's own records are read; nothing
   * leaves the page. A topic is "weak" only with enough evidence: at least
   * MIN_ATTEMPTS graded answers, an error rate above WRONG_RATE and at least two
   * errors in the last RECENT_DAYS. Fill-in results may be self-assessed and are
   * reported separately. The 30 % wrong-answer list stays as it was. */
  var MIN_ATTEMPTS = 3, RECENT_DAYS = 30, REST_DAYS = 3;
  function insights(courseIds, now) {
    now = now || Date.now();
    var topics = {}, order = [];
    var history = QL.store.history(), lastSeen = {}, recentWrong = {};
    history.forEach(function (e) {
      if (!(e.k in lastSeen)) lastSeen[e.k] = e.t;
      if (!e.ok && now - e.t <= RECENT_DAYS * 86400e3) recentWrong[e.k] = (recentWrong[e.k] || 0) + 1;
    });
    courseIds.forEach(function (cid) {
      var bank = QL.catalog.banks[cid];
      if (!bank) return;
      bank.questions.forEach(function (q) {
        var unit = bank.unitMap && bank.unitMap[q.unit];
        var name = q.topic || (unit && unit.title) || q.unit;
        var id = cid + '|' + name;
        var tp = topics[id];
        if (!tp) { tp = topics[id] = { id: id, bank: cid, name: name, byTopic: !!q.topic, size: 0, attempts: 0, correct: 0, recentWrong: 0, selfAssessed: 0, last: 0, unseen: [], due: [] }; order.push(id); }
        tp.size++;
        var s = QL.store.stat(q.key);
        if (!s || !s.a) { tp.unseen.push(q.key); return; }
        tp.attempts += s.a; tp.correct += s.c;
        if (['blanks','text'].includes(types.get(q.type).mode)) tp.selfAssessed += s.a;
        tp.recentWrong += recentWrong[q.key] || 0;
        var seen = lastSeen[q.key] || 0;
        tp.last = Math.max(tp.last, seen);
        if (s.c < s.a && now - seen >= REST_DAYS * 86400e3) tp.due.push(q.key);
      });
    });
    return order.map(function (id) {
      var tp = topics[id];
      tp.status = tp.attempts < MIN_ATTEMPTS ? 'few' : ((tp.attempts - tp.correct) / tp.attempts > QL.store.WRONG_RATE && tp.recentWrong >= 2) ? 'weak' : 'ok';
      // Suggest unseen questions of a weak topic first, then mistakes left to rest for a few days.
      tp.suggest = tp.status === 'weak' ? tp.unseen.slice(0, 5).concat(tp.due.slice(0, 5)) : tp.due.slice(0, 5);
      return tp;
    }).sort(function (a, b) {
      var rank = { weak: 0, ok: 1, few: 2 };
      return rank[a.status] - rank[b.status] || b.recentWrong - a.recentWrong || a.name.localeCompare(b.name);
    });
  }

  function hasInput(values) {
    return Array.isArray(values) && values.every(function (v) { return typeof v === 'string'; }) &&
      values.some(function (v) { return v.trim(); });
  }

  function attempt(q, result) {
    return { q: q, ua: result.ua, ca: answerText(q), ok: result.ok, score: result.score, picks: result.picks };
  }

  // One or many submissions go through the same transition. Drafts never count as attempts.
  function submitResponse(q, resp, records) {
    if (!q || quiz.state(q.key)) return null;
    var result = grade(q, resp);
    result.ca = answerText(q);
    quiz.round.answers[q.key] = result;
    // The version the learner answered: a draft's own mark, or what the page shows now.
    var written = (quiz.round.dm && quiz.round.drafts[q.key] && quiz.round.dm[q.key]) || versionMark(q);
    if (QL.rankings) QL.rankings.onAnswer(q, resp, written);
    delete quiz.round.drafts[q.key];
    if (result.ok !== null) records.push(attempt(q, result));
    return result;
  }

  // The version a draft was written against: its own mark, or the round's for older drafts.
  function draftStale(key) {
    var r = quiz.round, q = QL.catalog.question(key);
    var mark = r && ((r.dm && r.dm[key]) || (r.marks && r.marks[key]));
    return !!(q && mark && compareMark(mark, q) === 'answer');
  }
  // Keep a draft written for an older answer key exactly as written, ungraded, and out of
  // statistics and rankings. It goes to the question's "earlier-version answers" (kept with the
  // practice record, apart from notes and their size limit), so it can be found after the round
  // ends and on other devices. It never enters the ranking flow (fourth acceptance round, 16).
  function keepStale(q, key) {
    var r = quiz.round, values = r.drafts[key], kept = grade(q, quiz.response(q, values));
    r.answers[key] = { ua: kept.ua, picks: kept.picks || [], inputs: values, ok: null, score: null, versionChanged: true, ca: answerText(q) };
    if (QL.rankings && QL.rankings.skip) QL.rankings.skip(key, 'version_changed');
    delete r.drafts[key];
    if (r.dm) delete r.dm[key];
    QL.store.keepUnscored(q, kept.ua);
  }

  var quiz = {
    round: null,
    insights: insights,
    summary: null,
    grade: grade,
    answerText: answerText,
    pool: pool,

    start: function (opts) {
      var list = pool(opts);
      if (!list.length) return null;
      if (opts.order === 'shuffle') list = shuffle(list);
      else {
        var rank = {};
        opts.courses.forEach(function (c, i) { rank[c] = i; });
        list.sort(function (a, b) {
          if (a.bank !== b.bank) return rank[a.bank] - rank[b.bank];
          var ua = QL.catalog.banks[a.bank].unitMap[a.unit].index, ub = QL.catalog.banks[b.bank].unitMap[b.unit].index;
          return ua !== ub ? ua - ub : a.order - b.order;
        });
      }
      if (opts.limit > 0) list = list.slice(0, opts.limit);
      // rid: this practice round's own identity. Two devices can start rounds in the same
      // millisecond, so the start time alone cannot tell rounds apart (third acceptance round).
      var round = { v: 1, started: Date.now(), rid: roundId(), scope: opts.scope || 'all', order: opts.order || 'seq', courses: opts.courses.slice(), answers: {}, drafts: {} };
      layout(round, list);
      // Pin what each question looked like when the round began (task 16).
      round.marks = {};
      list.forEach(function (q) { round.marks[q.key] = versionMark(q); });
      round.bv = {};
      opts.courses.forEach(function (id) { var c = QL.catalog.courses && QL.catalog.courses[id]; round.bv[id] = c && c.version != null ? c.version : null; });
      round.tab = TYPES.filter(function (ty) { return round.ranges[ty]; })[0];
      round.index = 0;
      quiz.round = round;
      quiz.summary = null;
      if (QL.rankings) QL.rankings.attach(round);
      quiz.save();
      return round;
    },

    /** Pick up a saved round once its banks are loaded; questions that no longer exist are dropped. */
    restore: function () {
      var r = QL.store.round();
      if (!r || r.v !== 1 || !Array.isArray(r.items)) { quiz.round = null; return null; }
      // A temporary service outage must not erase a resumable cloud round.
      if (Array.isArray(r.courses) && r.courses.some(function(id) {
        return !QL.catalog.banks[id] && (QL.catalog.courses[id]?.error || QL.community?.unavailable(id));
      })) { quiz.round=null; quiz.orphan=r; return null; }
      var cur = r.items[r.index];
      var list = r.items.map(QL.catalog.question).filter(Boolean);
      // Note questions changed or removed since the round began. Answers given
      // earlier keep their original result; nothing is graded again.
      r.changes = {};
      if (r.marks) list.forEach(function (q) { var c = compareMark(r.marks[q.key], q); if (c) r.changes[q.key] = c; });
      r.dropped = r.items.length - list.length;
      // None of the round's questions can be shown (removed, or the bank is missing for now).
      // Keep the saved round; the home page says so, and only a confirmed new round replaces it.
      if (!list.length) { quiz.round = null; quiz.orphan = r; return null; }
      quiz.orphan = null;
      if (list.length !== r.items.length || list.some(function(q,i) {
        var range = r.ranges && r.ranges[q.type];
        return !range || i < range[0] || i >= range[1];
      })) {
        layout(r, list);
        r.index = Math.max(0, r.items.indexOf(cur));
        r.tab = QL.catalog.question(r.items[r.index]).type;
      }
      if (!r.items[r.index]) r.index=0;
      r.tab = QL.catalog.question(r.items[r.index]).type;
      // Rounds saved before drafts existed have only answers. Ignore deleted questions.
      var drafts = r.drafts || {}, answers = r.answers || {};
      r.drafts = {};
      r.answers = {};
      r.items.forEach(function (key) {
        if (answers[key]) r.answers[key] = answers[key];
        else if (hasInput(drafts[key])) r.drafts[key] = drafts[key];
      });
      if (r.reviewing !== true || Object.keys(r.drafts).length) delete r.reviewing;
      quiz.round = r;
      return r;
    },

    /** 'answer' or 'text' when the question changed after this round began. */
    change: function (key) { var r = quiz.round; return r && r.changes && r.changes[key] || null; },
    save: function () { quiz.memoryOnly = QL.store.setRound(quiz.round) === false; },
    draftStatus: function (saved) {
      return QL.t(quiz.memoryOnly ? 'quiz.memoryOnly' : saved ? 'quiz.saved' : 'quiz.autoSave');
    },
    current: function () { return quiz.round ? QL.catalog.question(quiz.round.items[quiz.round.index]) : null; },
    state: function (key) { return quiz.round.answers[key] || null; },
    isDone: function (key) { var a = quiz.round.answers[key]; return !!a && a.ok !== null; },

    draft: function (key) {
      var values = quiz.round && quiz.round.drafts[key];
      return values ? values.slice() : null;
    },
    setDraft: function (key, values) {
      var r = quiz.round;
      if (!r || quiz.state(key) || !r.items.includes(key)) return false;
      // Dense string arrays preserve the positions of blanks the learner skipped.
      var draft = Array.from(values || [], function (v) { return v == null ? '' : String(v); });
      var q = QL.catalog.question(key);
      if (hasInput(draft)) { r.drafts[key] = draft; if (q) (r.dm || (r.dm = {}))[key] = versionMark(q); }
      else { delete r.drafts[key]; if (r.dm) delete r.dm[key]; }
      delete r.reviewing;
      quiz.save();
      return !!r.drafts[key];
    },
    response: function (q, values) {
      var mode = QL.types.get(q.type).mode;
      if (mode === 'boolean') return values[0] === 'T';
      if (mode === 'single') return values[0];
      return values;
    },
    counts: function () {
      var r = quiz.round, keys = Object.keys(r.answers), drafts = Object.keys(r.drafts).length;
      var pending = keys.filter(function (key) { return r.answers[key].ok === null && !r.answers[key].versionChanged; }).length;
      var ungraded = keys.filter(function (key) { return r.answers[key].ok === null && !!r.answers[key].versionChanged; }).length;
      return { graded: keys.length - pending - ungraded, pending: pending, ungraded: ungraded, drafts: drafts,
        answered: keys.length + drafts, blank: r.items.length - keys.length - drafts };
    },
    answeredCount: function () { return quiz.counts().graded; },
    firstPending: function () {
      return quiz.round.items.findIndex(function (key) {
        var a = quiz.state(key);
        return a && a.ok === null && !a.versionChanged;
      });
    },
    typeProgress: function (ty) {
      var r = quiz.round, range = r.ranges[ty], n = 0;
      if (!range) return { answered: 0, total: 0 };
      for (var i = range[0]; i < range[1]; i++) {
        var key = r.items[i];
        if (r.answers[key] || r.drafts[key]) n++;
      }
      return { answered: n, total: range[1] - range[0] };
    },

    answer: function (resp) {
      var q = quiz.current(), r = quiz.round;
      // Handing in an unchanged draft written for an earlier answer key: the same rule as
      // handing in the whole round (third acceptance round, 16).
      if (q && r && r.drafts[q.key] && !quiz.state(q.key) && draftStale(q.key) &&
          JSON.stringify(quiz.response(q, r.drafts[q.key])) === JSON.stringify(resp)) {
        keepStale(q, q.key);
        quiz.save();
        return r.answers[q.key];
      }
      var records = [], result = submitResponse(q, resp, records);
      if (!result) return null;
      if (records.length) QL.store.recordMany(records);
      quiz.save();
      return result;
    },
    // Drafts written before the question's answer changed (task 16, second acceptance round).
    // Grading them with the new answer would mark a right answer wrong, so they are kept as
    // the learner wrote them, left ungraded and out of personal statistics and rankings.
    // Each draft carries the version it was written against (r.dm), so a draft written after
    // the new version was shown is graded normally; only one written for an older answer key is
    // kept ungraded (third acceptance round, 16).
    staleDrafts: function () {
      var r = quiz.round;
      if (!r) return [];
      return Object.keys(r.drafts || {}).filter(draftStale);
    },
    submitDrafts: function () {
      var r = quiz.round, records = [], stale = quiz.staleDrafts();
      if (!r || !Object.keys(r.drafts).length) return;
      r.items.forEach(function (key) {
        if (!r.drafts[key]) return;
        var q = QL.catalog.question(key);
        if (q && stale.indexOf(key) >= 0 && !quiz.state(key)) { keepStale(q, key); return; }
        submitResponse(q, quiz.response(q, r.drafts[key]), records);
      });
      if (records.length) QL.store.recordMany(records);
      quiz.save();
    },
    judge: function (ok) {
      var q = quiz.current(), a = q && quiz.state(q.key);
      if (!a || a.ok !== null || a.versionChanged) return;
      a.ok = !!ok;
      a.score = a.ok ? 1 : 0;
      QL.store.recordMany([attempt(q, a)]);
      quiz.save();
    },

    go: function (index) {
      var r = quiz.round;
      if (!r || index < 0 || index >= r.items.length) return false;
      r.pos[r.tab] = r.index;
      r.index = index;
      r.tab = QL.catalog.question(r.items[index]).type;
      r.pos[r.tab] = index;
      quiz.save();
      return true;
    },
    next: function () { return quiz.round ? quiz.go(quiz.round.index + 1) : false; },
    prev: function () { return quiz.round ? quiz.go(quiz.round.index - 1) : false; },
    jumpTab: function (ty) {
      var r = quiz.round, range = r && r.ranges[ty];
      if (!range || r.tab === ty) return;
      var p = r.pos[ty];
      quiz.go(p >= range[0] && p < range[1] ? p : range[0]);
    },

    /** Settle the round: build the summary and clear the saved state. */
    finish: function () {
      var r = quiz.round;
      if (!r) return null;
      quiz.submitDrafts();
      var pending = quiz.firstPending();
      if (pending >= 0) {
        // Resume this review after a reload. Each verdict advances to the next pending item.
        r.reviewing = true;
        quiz.go(pending);
        return null;
      }
      var sum = { total: r.items.length, answered: 0, correct: 0, score: 0, wrong: [], byType: {}, ended: Date.now(), courses: r.courses, scope: r.scope };
      r.items.forEach(function (key) {
        var a = r.answers[key];
        if (!a || a.ok === null) return;
        var q = QL.catalog.question(key);
        var cell = sum.byType[q.type] || (sum.byType[q.type] = [0, 0]);
        sum.answered++; cell[0]++;
        sum.score += Number.isFinite(a.score) ? a.score : (a.ok ? 1 : 0);
        if (a.ok) { sum.correct++; cell[1]++; } else sum.wrong.push(key);
      });
      quiz.summary = sum;
      if (QL.rankings) QL.rankings.onFinish(r);
      quiz.round = null;
      QL.store.setRound(null);
      return sum;
    }
  };

  QL.quiz = quiz;
  QL.shuffle = shuffle;
  if (typeof module !== 'undefined' && module.exports) module.exports = grading;
})(typeof window !== 'undefined' ? window : typeof module !== 'undefined' && module.exports ? {} : globalThis);
