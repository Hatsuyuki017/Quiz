/* search.js — "search questions in these courses" (task 19).
 *
 * Runs entirely in the browser over banks the page already holds and may read:
 * built-in, public, and (when signed in) the learner's own private banks. No
 * query or private text is sent anywhere. The index is rebuilt when the set of
 * banks or their versions change, and dropped on sign-out or account switch.
 *
 * Ranking, highest first:
 *   1. exact question id (TF01), optionally after a course code (STATX 303 TF01)
 *   2. the whole query inside a field: stem 10, options 6, section/unit/topic/tags 5, course 3
 *   3. every query word found somewhere (aliases expand words: 转移矩阵 ↔ transition matrix)
 *   4. fuzzy: Chinese two-character overlap ≥ 60 %, or one edit for Latin words of 5+ letters
 * Formulas are matched on the original text too, so case, minus signs, sub- and
 * superscripts are kept. Results never include answers or explanations.
 * Disable with QL_CONFIG.search === false; course search and practice are unaffected.
 */
(function (root) {
  'use strict';
  var QL = root.QL = root.QL || {};
  var ALIASES = [
    ['transition matrix', '转移矩阵'], ['markov', '马尔可夫', '马尔科夫'], ['stationary distribution', '平稳分布'],
    ['probability', '概率'], ['expectation', '期望'], ['variance', '方差'], ['eigenvalue', '特征值'],
    ['true or false', '判断'], ['毛概', '毛泽东思想和中国特色社会主义理论体系概论'], ['习概', '习近平新时代中国特色社会主义思想概论']
  ];
  var WEIGHTS = { question: 10, options: 6, section: 5, unit: 5, topic: 5, tags: 5, course: 3 };
  var index = null, signature = '';

  function norm(s) {
    return String(s == null ? '' : s).normalize('NFKC').toLowerCase().replace(/[\s　]+/g, ' ').trim();
  }
  function compact(s) { return norm(s).replace(/[\s_-]+/g, ''); }
  function bigrams(s) {
    var out = [], t = s.replace(/\s+/g, '');
    for (var i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
    return out;
  }
  function withinOneEdit(a, b) {
    if (Math.abs(a.length - b.length) > 1) return false;
    var i = 0, j = 0, edits = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++edits > 1) return false;
      if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
    }
    return edits + (a.length - i) + (b.length - j) <= 1;
  }
  function expand(words) {
    var out = words.slice();
    ALIASES.forEach(function (group) {
      group.forEach(function (term) {
        if (out.join(' ').indexOf(norm(term)) >= 0) group.forEach(function (other) { if (out.indexOf(norm(other)) < 0) out.push(norm(other)); });
      });
    });
    return out;
  }

  /** banks: [{id, course:{code,title}, units:[{id,title}], questions:[...]}] */
  function build(banks) {
    var docs = [];
    banks.forEach(function (bank) {
      var units = {};
      (bank.units || []).forEach(function (u) { units[u.id] = u.title || ''; });
      var course = (bank.course && (bank.course.code + ' ' + bank.course.title)) || bank.id;
      (bank.questions || []).forEach(function (q) {
        var fields = {
          question: q.question || '', options: (q.options || []).map(function (o) { return o.label + '. ' + o.text; }).join(' \n '),
          section: q.section || '', unit: units[q.unit] || '', topic: q.topic || '', tags: (q.tags || []).join(' '), course: course
        };
        var normed = {};
        Object.keys(fields).forEach(function (k) { normed[k] = norm(fields[k]); });
        docs.push({ key: bank.id + ':' + q.id, bank: bank.id, id: q.id, idNorm: compact(q.id), code: compact(bank.course && bank.course.code), raw: fields, text: normed });
      });
    });
    return docs;
  }
  function snippet(raw, needle) {
    var text = raw.question.replace(/\s+/g, ' ');
    var at = needle ? norm(text).indexOf(needle) : -1;
    if (at < 0) return text.length > 90 ? text.slice(0, 88) + '…' : text;
    var from = Math.max(0, at - 30);
    return (from ? '…' : '') + text.slice(from, at + needle.length + 50) + (at + needle.length + 50 < text.length ? '…' : '');
  }

  function query(docs, input, limit) {
    var q = norm(input);
    if (!q) return [];
    var words = q.split(' ').filter(Boolean);
    // A course code at the start narrows the scope: "STATX 303 TF01", "statx303".
    var codes = {};
    docs.forEach(function (d) { if (d.code) codes[d.code] = true; });
    var scope = null;
    for (var n = Math.min(3, words.length); n >= 1; n--) {
      var joined = words.slice(0, n).join('');
      if (codes[joined]) { scope = joined; words = words.slice(n); break; }
    }
    var rest = words.join(' '), restCompact = compact(rest), raw = String(input).trim();
    var expanded = expand(words.length ? [rest] : []);
    var results = [];
    docs.forEach(function (d) {
      if (scope && d.code !== scope) return;
      var score = 0, hit = '';
      if (!rest) { score = 1; }
      else {
        if (restCompact === d.idNorm) score += 1000;
        else if (restCompact.length >= 3 && d.idNorm.indexOf(restCompact) === 0) score += 200;
        Object.keys(WEIGHTS).forEach(function (field) {
          var text = d.text[field];
          if (!text) return;
          for (var i = 0; i < expanded.length; i++) {
            if (expanded[i] && text.indexOf(expanded[i]) >= 0) { score += WEIGHTS[field] * (i === 0 ? 3 : 2); if (!hit) hit = expanded[i]; break; }
          }
          // Formulas keep case: an exact match on the original text counts extra.
          if (raw.length >= 2 && /[\\^_$]/.test(raw) && d.raw[field].indexOf(raw) >= 0) score += WEIGHTS[field] * 4;
        });
        if (!score && words.length > 1) {
          var all = words.every(function (w) { return Object.keys(WEIGHTS).some(function (f) { return d.text[f].indexOf(w) >= 0; }); });
          if (all) score += 4;
        }
        if (!score) {
          // Typos: Chinese bigram overlap, or one edit in a long Latin word.
          var grams = bigrams(rest);
          if (grams.length >= 2 && /[\u3400-\u9fff]/.test(rest)) {
            var body = d.text.question.replace(/\s+/g, ''), found = 0;
            grams.forEach(function (g) { if (body.indexOf(g) >= 0) found++; });
            if (found / grams.length >= 0.6) score += 2 + found / grams.length;
          } else if (/^[a-z]{5,}$/.test(rest)) {
            var tokens = d.text.question.split(/[^a-z]+/);
            if (tokens.some(function (t) { return t.length >= 4 && withinOneEdit(t, rest); })) score += 2;
          }
        }
      }
      if (score > 0) results.push({ key: d.key, bank: d.bank, id: d.id, score: score, snippet: snippet(d.raw, hit) });
    });
    results.sort(function (a, b) { return b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0); });
    return results.slice(0, limit || 50);
  }

  /* ---------- page integration ---------- */

  var state = { q: '', results: null, ms: 0, scope: [] };
  function enabled() { return !(root.QL_CONFIG && root.QL_CONFIG.search === false); }
  function scopeIds() {
    var ui = QL.ui || {};
    var sel = (ui.selected || []).filter(function (id) { return QL.catalog.courses[id]; });
    if (sel.length) return sel.slice();
    var sem = QL.catalog.semester(ui.semester || QL.catalog.defaultSemester);
    return sem ? sem.courses.map(function (c) { return c.id; }) : [];
  }
  function ensure(ids) {
    var sig = ids.map(function (id) { var c = QL.catalog.courses[id]; return id + '@' + (c && c.version || ''); }).join('|');
    if (index && sig === signature) return Promise.resolve(index);
    return QL.catalog.loadMany(ids).then(function () {
      index = build(ids.map(function (id) { return QL.catalog.banks[id]; }).filter(Boolean));
      signature = sig;
      return index;
    });
  }
  function run(q) {
    state.q = q;
    var ids = scopeIds();
    state.scope = ids;
    return ensure(ids).then(function (docs) {
      var t0 = (root.performance || Date).now();
      state.results = query(docs, q, 50);
      state.ms = (root.performance || Date).now() - t0;
      if (QL.app && QL.app.refresh) QL.app.refresh();
    });
  }
  function view() {
    var t = QL.t, h = QL.esc;
    var body = '<div class="pad stack"><section class="panel"><div class="panel__head"><h3 class="panel__title">' + t('search.title') + '</h3><span class="panel__note">' + t('search.scope', { n: state.scope.length || scopeIds().length }) + '</span></div>' +
      '<form class="search-form" data-search-form role="search"><label class="sr-only" for="questionSearch">' + t('search.label') + '</label>' +
      '<input type="search" id="questionSearch" enterkeyhint="search" autocomplete="off" value="' + h(state.q) + '" placeholder="' + t('search.ph') + '">' +
      '<button type="submit" class="btn btn--solid">' + t('search.go') + '</button></form>';
    if (state.results) {
      body += '<p class="account-note" role="status">' + (state.results.length ? t('search.count', { n: state.results.length }) : t('search.none')) + '</p>';
      body += '<ol class="search-results">' + state.results.map(function (r) {
        var c = QL.catalog.courses[r.bank], label = c ? (c.code + ' · ' + (c.title || '')) : r.bank;
        return '<li><div class="row"><span class="tag">' + h(label) + '</span><strong class="num">' + h(r.id) + '</strong></div><p>' + h(r.snippet) + '</p>' +
          '<button type="button" class="btn btn--sm" data-act="search-practice" data-arg="' + h(r.key) + '">' + t('search.practice') + '</button></li>';
      }).join('') + '</ol>';
    }
    body += '<p class="hint">' + t('search.hint') + '</p></section></div>';
    return { title: t('nav.search'), sub: t('search.sub'), right: '', body: body };
  }
  function wire(actions) {
    root.document.addEventListener('submit', function (e) {
      if (!e.target || !e.target.hasAttribute || !e.target.hasAttribute('data-search-form')) return;
      e.preventDefault();
      run(root.document.getElementById('questionSearch').value);
    });
    actions['search-practice'] = function (key) {
      var bank = key.slice(0, key.indexOf(':'));
      var opts = { courses: [bank], keys: [key], order: 'seq', limit: 0 };
      // Same guard as every other way of starting a round: answered questions and drafts
      // in the current round are only replaced after the learner confirms.
      if (QL.app && QL.app.startRound) { QL.app.startRound(opts); return; }
      if (QL.quiz.round && QL.quiz.counts().answered) return;
      if (QL.quiz.start(opts)) root.location.hash = 'quiz';
    };
  }
  function reset() { index = null; signature = ''; state.q = ''; state.results = null; }

  QL.search = { build: build, query: query, norm: norm, view: view, wire: wire, run: run, reset: reset, enabled: enabled, state: state };
  if (QL.views && enabled()) QL.views.search = view;
})(typeof window !== 'undefined' ? window : globalThis);
