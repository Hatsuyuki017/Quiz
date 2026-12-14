/* bank.js — the catalog and the banks behind it.
 *
 * banks/catalog.json lists semesters, and under each the courses with the path
 * of their bank file. Adding a course or a semester means adding a bank file
 * and one catalog entry; nothing in the code names a course.
 * Banks load on demand and are normalised once, so views only ever see the
 * shape built in `normalise` below.
 */
(function (root) {
  'use strict';
  var QL = root.QL = root.QL || {};
  var TYPES = ['true_false', 'single_choice', 'multiple_choice', 'fill_blank'];
  var BASE = 'banks/';

  /* Pages opened straight from disk (file://) cannot fetch; banks/bundle.js,
   * built by tools/bundle.py, preloads the same files for that case. */
  function bundled(url) {
    var b = root.QL_BUNDLE, rel = url.indexOf(BASE) === 0 ? url.slice(BASE.length) : url;
    return b && Object.prototype.hasOwnProperty.call(b, rel) ? JSON.parse(JSON.stringify(b[rel])) : undefined;
  }

  function fetchJSON(url) {
    // The deployed bundle already contains the catalog, banks and compiled diagrams.
    // Keep HTTP development servers reading edited JSON without a rebuild.
    if (root.location && root.location.protocol === 'https:') {
      var ready = bundled(url);
      if (ready !== undefined) return Promise.resolve(ready);
    }
    var fallback = function (e) {
      var v = bundled(url);
      if (v === undefined) throw e;
      return v;
    };
    if (root.location && root.location.protocol === 'file:') return Promise.resolve().then(function () { return fallback(new Error(url + ' (not bundled)')); });
    return root.fetch(url, { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error(url + ' (' + r.status + ')');
      return r.json();
    }).catch(fallback);
  }

  /** Returns a reason when the question cannot be used, otherwise ''. */
  function problem(q, units) {
    if (!q || typeof q !== 'object') return 'not an object';
    if (typeof q.id !== 'string' || !q.id) return 'missing id';
    if (TYPES.indexOf(q.type) < 0) return 'unknown type ' + q.type;
    if (typeof q.question !== 'string' || !q.question.trim()) return 'missing question';
    if (!(q.unit in units)) return 'unknown unit ' + q.unit;
    if (q.type === 'true_false') return typeof q.answer === 'boolean' ? '' : 'answer must be true or false';
    if (q.type === 'fill_blank') {
      return Array.isArray(q.answer) && q.answer.length && q.answer.every(function (a) { return typeof a === 'string'; })
        ? '' : 'answer must be an array of strings';
    }
    if (!Array.isArray(q.options) || q.options.length < 2) return 'options missing';
    var labels = q.options.map(function (o) { return o && o.label; });
    if (q.type === 'single_choice') return labels.indexOf(q.answer) >= 0 ? '' : 'answer is not an option label';
    return Array.isArray(q.answer) && q.answer.length && q.answer.every(function (a) { return labels.indexOf(a) >= 0; })
      ? '' : 'answer must be an array of option labels';
  }

  function normalise(raw, entry) {
    var course = raw.course || {};
    var bank = {
      id: entry.id, code: course.code || entry.code || entry.id, title: course.title || entry.title || entry.id,
      course: course, meta: raw.meta || {}, units: [], unitMap: {}, questions: [], byId: {}, figures: {}, issues: [],
      counts: {}, hasDifficulty: false, tags: [], tagCounts: {}, untagged: 0
    };
    (raw.units || []).forEach(function (u, i) {
      if (!u || u.id == null) return;
      var unit = { id: String(u.id), title: u.title || String(u.id), group: u.group || '', index: i, count: 0 };
      bank.units.push(unit);
      bank.unitMap[unit.id] = unit;
    });
    (raw.questions || []).forEach(function (q, i) {
      if (q && Array.isArray(q.options) === false && q.options && typeof q.options === 'object') {
        q.options = Object.keys(q.options).map(function (k) { return { label: k, text: q.options[k] }; });
      }
      var why = problem(q, bank.unitMap);
      if (!why && bank.byId[q.id]) why = 'duplicate id';
      if (why) { bank.issues.push((q && q.id ? q.id : '#' + i) + ': ' + why); return; }
      var fig = q.figure && typeof q.figure.latex === 'string'
        ? { key: q.figure.id || q.id, latex: q.figure.latex, caption: q.figure.caption || '' } : null;
      var item = {
        key: bank.id + ':' + q.id, id: q.id, bank: bank.id, type: q.type, unit: String(q.unit),
        section: q.section || '', topic: q.topic || '', difficulty: q.difficulty || 0,
        question: q.question, options: q.options || null, answer: q.answer, accept: q.accept || null,
        explanation: q.explanation || '', figure: fig, order: i,
        tags: Array.isArray(q.tags) ? q.tags.filter(function (x, j, a) { return typeof x === 'string' && x && a.indexOf(x) === j; }) : []
      };
      if (item.type === 'multiple_choice') item.answer = item.answer.slice().sort();
      if (item.difficulty) bank.hasDifficulty = true;
      bank.questions.push(item);
      bank.byId[item.id] = item;
      bank.counts[item.type] = (bank.counts[item.type] || 0) + 1;
      bank.unitMap[item.unit].count += 1;
      if (!item.tags.length) bank.untagged += 1;
      item.tags.forEach(function (tg) {
        if (!(tg in bank.tagCounts)) { bank.tagCounts[tg] = 0; bank.tags.push(tg); }
        bank.tagCounts[tg] += 1;
      });
    });
    if (bank.issues.length && root.console) root.console.warn('[quiz-ledger] ' + bank.id + ': skipped', bank.issues);
    return bank;
  }

  // A private or approved copy gets a new bank id. Reuse only local compiled
  // assets for the same offering and the exact same question and figure.
  async function attachBundledFigures(bank) {
    var course = bank.course;
    if (!bank.questions.some(function (q) { return q.figure; })) return;
    var source = Object.values(catalog.courses).find(function (c) {
      return !c.remote && c.bank && c.school === course.institution && c.term === course.term &&
        c.code === course.code && c.title === course.title;
    });
    if (!source) return;
    var reference = await catalog.load(source.id);
    if (!reference) return;
    await catalog.loadFigures(source.id);
    bank.questions.forEach(function (q) {
      if (!q.figure) return;
      var original = reference.byId[q.id], key = q.figure.key;
      if (original && original.figure && original.figure.key === key &&
          original.figure.latex === q.figure.latex && reference.figures[key]) {
        bank.figures[key] = reference.figures[key];
      }
    });
  }

  var catalog = {
    TYPES: TYPES,
    semesters: [],
    courses: {},          // id -> { id, code, title, bank, semester, slot }
    banks: {},            // id -> normalised bank
    pending: {},
    defaultSemester: '',

    init: function () {
      return fetchJSON(BASE + 'catalog.json').then(function (data) {
        catalog.schoolLabels = data.school_labels || {};
        catalog.semesters = (data.semesters || []).filter(function (s) { return s && s.id && Array.isArray(s.courses); });
        catalog.semesters.forEach(function (s) {
          s.courses = s.courses.filter(function (c) { return c && c.id && c.bank; });
          s.courses.forEach(function (c, i) {
            c.semester = s.id;
            c.slot = c.color || (i % 5) + 1;       // which of the five palette colours marks the course
            catalog.courses[c.id] = c;
          });
        });
        if (!catalog.semesters.length) throw new Error('catalog.json lists no semesters');
        var ids = catalog.semesters.map(function (s) { return s.id; });
        catalog.defaultSemester = ids.indexOf(data.default_semester) >= 0 ? data.default_semester : ids[ids.length - 1];
        // Task 17: question counts for course cards before any bank is downloaded.
        // Offline pages hold every bank already and skip this.
        if (root.QL_BUNDLE) return catalog;
        return fetchJSON(BASE + 'summary.json').then(function (summary) {
          Object.keys((summary && summary.courses) || {}).forEach(function (id) {
            var c = catalog.courses[id], s = summary.courses[id];
            if (c && !c.remote && typeof s.count === 'number') { c.count = s.count; c.figs = s.figures || 0; c.lazy = true; }
          });
          return catalog;
        }, function () { return catalog; });
      });
    },

    semester: function (id) {
      return catalog.semesters.filter(function (s) { return s.id === id; })[0] || null;
    },

    /** Load one bank (and its compiled figures). Resolves with the bank, or null when it cannot be read. */
    load: function (id) {
      if (catalog.banks[id]) return Promise.resolve(catalog.banks[id]);
      if (catalog.pending[id]) return catalog.pending[id];
      var entry = catalog.courses[id];
      if (!entry) return Promise.resolve(null);
      if (entry.remote) {
        catalog.pending[id] = QL.community.load(entry).then(async function (raw) {
          if (catalog.courses[id] !== entry) return null;
          var bank = normalise(raw, entry);
          await attachBundledFigures(bank);
          if (catalog.courses[id] !== entry) return null;
          catalog.banks[id] = bank;
          return bank;
        }).catch(function (e) { entry.error = e.message; return null; })
          .finally(function () { delete catalog.pending[id]; });
        return catalog.pending[id];
      }
      var url = BASE + entry.bank;
      // Task 17: figures are fetched only when a question that shows one is opened.
      catalog.pending[id] = fetchJSON(url).then(function (raw) {
        var bank = normalise(raw, entry);
        bank.figuresUrl = url.replace(/\.json$/, '.figures.json');
        bank.figuresState = bank.questions.some(function (q) { return q.figure; }) ? 'idle' : 'none';
        // Offline pages already hold every figure in banks/bundle.js: attach them at once.
        var local = bank.figuresState === 'idle' ? bundled(bank.figuresUrl) : undefined;
        if (local) { bank.figures = local; bank.figuresState = 'ready'; }
        catalog.banks[id] = bank;
        delete catalog.pending[id];
        return bank;
      }).catch(function (e) {
        delete catalog.pending[id];
        entry.error = e.message;
        if (root.console) root.console.error('[quiz-ledger] cannot load bank ' + id, e);
        return null;
      });
      return catalog.pending[id];
    },

    loadMany: function (ids) { return Promise.all(ids.map(catalog.load)); },

    /** Fetch a built-in bank's compiled figures once. Resolves true when they are available. */
    loadFigures: function (id) {
      var bank = catalog.banks[id];
      if (!bank || !bank.figuresUrl || bank.figuresState === 'ready' || bank.figuresState === 'none') return Promise.resolve(!!bank && bank.figuresState !== 'failed');
      if (bank.figuresPending) return bank.figuresPending;
      bank.figuresState = 'loading';
      bank.figuresPending = fetchJSON(bank.figuresUrl).then(function (figs) {
        Object.keys(figs || {}).forEach(function (k) { bank.figures[k] = figs[k]; });
        bank.figuresState = 'ready';
        return true;
      }, function () { bank.figuresState = 'failed'; return false; }).finally(function () { delete bank.figuresPending; });
      return bank.figuresPending;
    },

    question: function (key) {
      var i = String(key).indexOf(':');
      var bank = catalog.banks[key.slice(0, i)];
      return bank ? bank.byId[key.slice(i + 1)] || null : null;
    },

    /** SVG of a question's figure as a data URI, or '' when it has not been compiled. */
    figureSrc: function (q) {
      var bank = catalog.banks[q.bank];
      var f = q.figure && bank && bank.figures[q.figure.key];
      return f && f.svg ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(f.svg) : '';
    }
  };

  QL.catalog = catalog;
  QL.TYPES = TYPES;
})(typeof window !== 'undefined' ? window : globalThis);
