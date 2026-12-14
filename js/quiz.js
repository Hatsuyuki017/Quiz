/* quiz.js — building a round and grading it.
 *
 * A round is one sitting: a fixed list of questions grouped by type, each type
 * a tab that remembers its own position. The round is saved after every step,
 * so leaving the page or reloading never loses it. Ending the round settles it.
 */
(function (root) {
  'use strict';
  var QL = root.QL = root.QL || {};
  var TYPES = QL.TYPES;

  function shuffle(a) {
    var b = a.slice();
    for (var i = b.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1)), tmp = b[i];
      b[i] = b[j]; b[j] = tmp;
    }
    return b;
  }

  var grade = QL.types.grade, answerText = QL.types.answerText;

  /* ---------- pools and rounds ---------- */

  var UNTAGGED = ':untagged';   // pseudo-tag that selects questions without tags
  QL.UNTAGGED = UNTAGGED;

  /** Questions matching a set-up: { courses, types, units: {course: [ids]}, difficulty: [1,2,3], tags: [names, UNTAGGED], scope }. */
  function pool(opts) {
    var out = [];
    (opts.courses || []).forEach(function (cid) {
      var bank = QL.catalog.banks[cid];
      if (!bank) return;
      var units = opts.units && opts.units[cid];
      bank.questions.forEach(function (q) {
        if (opts.types && opts.types.indexOf(q.type) < 0) return;
        if (units && units.indexOf(q.unit) < 0) return;
        if (opts.difficulty && q.difficulty && opts.difficulty.indexOf(q.difficulty) < 0) return;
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
    quiz.round.answers[q.key] = result;
    delete quiz.round.drafts[q.key];
    if (result.ok !== null) records.push(attempt(q, result));
    return result;
  }

  var quiz = {
    round: null,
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
      var round = { v: 1, started: Date.now(), scope: opts.scope || 'all', order: opts.order || 'seq', courses: opts.courses.slice(), answers: {}, drafts: {} };
      layout(round, list);
      round.tab = TYPES.filter(function (ty) { return round.ranges[ty]; })[0];
      round.index = 0;
      quiz.round = round;
      quiz.summary = null;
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
      })) { quiz.round=null; return null; }
      var cur = r.items[r.index];
      var list = r.items.map(QL.catalog.question).filter(Boolean);
      if (!list.length) { quiz.round = null; QL.store.setRound(null); return null; }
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
      if (hasInput(draft)) r.drafts[key] = draft;
      else delete r.drafts[key];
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
      var pending = keys.filter(function (key) { return r.answers[key].ok === null; }).length;
      return { graded: keys.length - pending, pending: pending, drafts: drafts,
        answered: keys.length + drafts, blank: r.items.length - keys.length - drafts };
    },
    answeredCount: function () { return quiz.counts().graded; },
    firstPending: function () {
      return quiz.round.items.findIndex(function (key) {
        var a = quiz.state(key);
        return a && a.ok === null;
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
      var records = [], result = submitResponse(quiz.current(), resp, records);
      if (!result) return null;
      if (records.length) QL.store.recordMany(records);
      quiz.save();
      return result;
    },
    submitDrafts: function () {
      var r = quiz.round, records = [];
      if (!r || !Object.keys(r.drafts).length) return;
      r.items.forEach(function (key) {
        if (!r.drafts[key]) return;
        var q = QL.catalog.question(key);
        submitResponse(q, quiz.response(q, r.drafts[key]), records);
      });
      if (records.length) QL.store.recordMany(records);
      quiz.save();
    },
    judge: function (ok) {
      var q = quiz.current(), a = q && quiz.state(q.key);
      if (!a || a.ok !== null) return;
      a.ok = !!ok;
      a.score = a.ok ? 1 : 0;
      QL.store.recordMany([attempt(q, a)]);
      quiz.save();
    },

    go: function (index) {
      var r = quiz.round;
      if (index < 0 || index >= r.items.length) return false;
      r.pos[r.tab] = r.index;
      r.index = index;
      r.tab = QL.catalog.question(r.items[index]).type;
      r.pos[r.tab] = index;
      quiz.save();
      return true;
    },
    next: function () { return quiz.go(quiz.round.index + 1); },
    prev: function () { return quiz.go(quiz.round.index - 1); },
    jumpTab: function (ty) {
      var r = quiz.round, range = r.ranges[ty];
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
      quiz.round = null;
      QL.store.setRound(null);
      return sum;
    }
  };

  QL.quiz = quiz;
  QL.shuffle = shuffle;
})(typeof window !== 'undefined' ? window : globalThis);
