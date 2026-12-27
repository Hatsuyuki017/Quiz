/* store.js — everything the learner produces: per-question statistics, the
 * attempt history, notes, daily totals, the round in progress, preferences.
 *
 * All of it goes through QL.store.backend, an object with get / set / remove
 * on string values. The default keeps data in this browser's localStorage and
 * falls back to memory when storage is unavailable. To sync elsewhere, assign
 * another backend with the same three methods before QL.app.init() runs.
 */
(function (root) {
  'use strict';
  var QL = root.QL = root.QL || {};
  var PREFIX = 'quiz-ledger.';
  // unscored: answers written for an earlier version of a question, kept as written and never
  // graded (fourth acceptance round): separate from notes so a long note can never refuse them.
  var NAMES = ['stats', 'history', 'notes', 'daily', 'round', 'unscored', 'prefs'];
  var UNSCORED_CAP = 200, UNSCORED_TEXT = 4000;
  var HISTORY_CAP = 5000;
  var WRONG_RATE = 0.3;           // a question joins the wrong-answer set above this error rate
  var mem = {};
  // Keys whose newest value lives only in page memory because the browser refused to store it:
  // the older copy on disk must not hide it (fourth acceptance round, guest-memory).
  var memOnly = {};
  var cache = {};

  var local = {
    get: function (k) {
      if (memOnly[k] && k in mem) return mem[k];
      var v = null;
      try { v = root.localStorage.getItem(PREFIX + k); } catch (e) { /* storage blocked */ }
      return v != null ? v : (k in mem ? mem[k] : null);
    },
    set: function (k, v) {
      mem[k] = v;
      try { root.localStorage.setItem(PREFIX + k, v); delete memOnly[k]; return true; } catch (e) { memOnly[k] = true; return false; }
    },
    remove: function (k) {
      delete mem[k];
      delete memOnly[k];
      try { root.localStorage.removeItem(PREFIX + k); } catch (e) { /* storage blocked */ }
    }
  };

  function blank(name) { return name === 'history' || name === 'unscored' ? [] : (name === 'round' ? null : {}); }
  // Kept after blank(): tools/preview.mjs replaces everything from `var local` up to blank().
  function withoutRanking(round) {
    var copy = {};
    Object.keys(round).forEach(function (k) { if (k !== 'rk') copy[k] = round[k]; });
    return copy;
  }

  function read(name) {
    if (name in cache) return cache[name];
    var v = blank(name), raw = store.backend.get(name + '.v1');
    if (raw) { try { v = JSON.parse(raw); } catch (e) { v = blank(name); } }
    if (v == null && name !== 'round') v = blank(name);
    cache[name] = v;
    return v;
  }

  function write(name, value) {
    cache[name] = value;
    if (value == null) { store.backend.remove(name + '.v1'); return true; }
    var ok = store.backend.set(name + '.v1', JSON.stringify(value));
    // Task 13: remember a failed guest write so the page keeps warning and offers an export.
    if (!ok && store.backend === local && name !== 'prefs' && store.persisted) { store.persisted = false; if (store.onPersistFail) store.onPersistFail(); }
    return ok;
  }

  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }

  /* Backups exported by the old single-page 习思想刷题.html ({ stats, history, notes })
   * keep their question ids; questions with "-mao-" in the id belong to the 毛概 bank,
   * the rest to 习概. */
  function legacyKey(id) { return (/-mao-/.test(id) ? 'mao' : 'xi') + ':' + id; }
  var LEGACY_TYPE = { single: 'single_choice', multiple: 'multiple_choice', judge: 'true_false', '单选': 'single_choice', '多选': 'multiple_choice', '判断': 'true_false' };
  function legacyPick(p) { p = String(p).trim(); return p === '正确' ? 'T' : p === '错误' ? 'F' : p; }
  function legacyAnswer(a) {
    return String(a == null ? '' : a).split(/[、,，]/).map(legacyPick).filter(function (x) { return x && x !== '(未选)'; }).join(', ') || '—';
  }
  function fromLegacy(old) {
    var stats = {}, history = [], notes = {}, daily = {};
    Object.keys(old.stats || {}).forEach(function (id) {
      var o = old.stats[id] || {}, oc = {};
      Object.keys(o.optionCounts || {}).forEach(function (k) {
        String(k).split(/[、,，]/).forEach(function (p) { p = legacyPick(p); if (p && p !== '(未选)') oc[p] = (oc[p] || 0) + (o.optionCounts[k] || 0); });
      });
      stats[legacyKey(id)] = { a: o.attempts || 0, c: o.correct || 0, oc: oc };
    });
    old.history.forEach(function (e) {
      if (!e || !e.id) return;
      var key = legacyKey(e.id), ty = LEGACY_TYPE[e.type] || (/^judge/.test(e.id) ? 'true_false' : /^multiple/.test(e.id) ? 'multiple_choice' : 'single_choice');
      var tm = Date.parse(String(e.time || '').replace(/-/g, '/'));
      if (isNaN(tm)) tm = Date.now();
      history.push({ t: tm, k: key, c: key.slice(0, key.indexOf(':')), id: e.id, ty: ty, ua: legacyAnswer(e.userAnswer), ca: legacyAnswer(e.correctAnswer), ok: !!e.isCorrect });
      var d = new Date(tm), day = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
      var c = (daily[day] = daily[day] || {})[key.slice(0, key.indexOf(':'))] = daily[day][key.slice(0, key.indexOf(':'))] || {};
      var cell = c[ty] = c[ty] || [0, 0];
      cell[0] += 1;
      if (e.isCorrect) cell[1] += 1;
    });
    Object.keys(old.notes || {}).forEach(function (id) { if (old.notes[id]) notes[legacyKey(id)] = String(old.notes[id]); });
    return { app: 'quiz-ledger', version: 1, data: { stats: stats, history: history, notes: notes, daily: daily, round: null, prefs: read('prefs') } };
  }

  /* Account sync listens here for small operations (answer, note, round,
   * clear-history) instead of re-sending every record. 'replace' means the
   * whole data set changed (import, clear all) and needs a full write. */
  function emit(op) { if (store.journal) store.journal(op); }

  var KEY_RE = /^[a-z0-9-]+:[\w.-]+$/, TYPES = ['true_false', 'single_choice', 'multiple_choice', 'fill_blank'];
  var IMPORT_LIMIT = 8 * 1024 * 1024;   // the account endpoint refuses larger practice bodies

  function prefsProblem(p) {
    if (p == null) return '';
    var plain = function (v) { return v && typeof v === 'object' && !Array.isArray(v); };
    var words = function (v) { return Array.isArray(v) && v.every(function (x) { return typeof x === 'string'; }); };
    if (!plain(p)) return 'prefs';
    if ('examDesk' in p && !QL.validation.validExamDesk(p.examDesk)) return 'prefs.examDesk';
    if (p.selected != null && !words(p.selected)) return 'prefs.selected';
    if (p.semester != null && typeof p.semester !== 'string') return 'prefs.semester';
    if (p.setup != null) {
      // Nested practice settings (third acceptance round, 13): a wrong shape here stopped the
      // home page after a reload, so every field the page reads is checked before replacing.
      var st = p.setup, ints = function (v) { return Array.isArray(v) && v.every(function (x) { return Number.isSafeInteger(x) && x >= 0 && x <= 3; }); };
      if (!plain(st)) return 'prefs.setup';
      if (st.scope != null && typeof st.scope !== 'string') return 'prefs.setup.scope';
      if (st.order != null && typeof st.order !== 'string') return 'prefs.setup.order';
      if (st.limit != null && !(typeof st.limit === 'number' && st.limit >= 0 && isFinite(st.limit))) return 'prefs.setup.limit';
      if (st.types != null && !words(st.types)) return 'prefs.setup.types';
      if (st.tags != null && !words(st.tags)) return 'prefs.setup.tags';
      if (st.difficulty != null && !ints(st.difficulty)) return 'prefs.setup.difficulty';
      if (st.diff0 != null && typeof st.diff0 !== 'boolean') return 'prefs.setup.diff0';
      if (st.units != null && !(plain(st.units) && Object.keys(st.units).every(function (k) { return words(st.units[k]); }))) return 'prefs.setup.units';
    }
    if (p.fonts != null && !plain(p.fonts)) return 'prefs.fonts';
    if (p.lang != null && p.lang !== 'zh' && p.lang !== 'en') return 'prefs.lang';
    if (p.palette != null && typeof p.palette !== 'string') return 'prefs.palette';
    if (p.questionTemplates != null && !Array.isArray(p.questionTemplates)) return 'prefs.questionTemplates';
    return '';
  }

  /* Task 13: check a backup before anything is replaced and describe what would change. */
  function preflight(obj, text) {
    var report = { errors: [], legacy: false };
    if (obj && !obj.app && obj.stats && Array.isArray(obj.history)) { obj = fromLegacy(obj); report.legacy = true; }
    if (!obj || obj.app !== 'quiz-ledger' || !obj.data || typeof obj.data !== 'object') { report.errors.push('format'); return report; }
    if (obj.version !== undefined && obj.version !== 1) report.errors.push('version');
    var d = obj.data;
    if (d.stats != null && (typeof d.stats !== 'object' || Array.isArray(d.stats))) report.errors.push('stats');
    if (d.history != null && !Array.isArray(d.history)) report.errors.push('history');
    if (d.notes != null && (typeof d.notes !== 'object' || Array.isArray(d.notes))) report.errors.push('notes');
    // Preferences are read at start-up (course selection, setup, fonts); a damaged one must
    // not replace working settings and leave the catalogue unable to load (acceptance 13).
    report.problem = prefsProblem(d.prefs);
    if (report.problem) report.errors.push('prefs');
    var raw = text || JSON.stringify(obj);
    report.bytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(raw).length : raw.length;
    if (report.bytes > IMPORT_LIMIT) report.errors.push('size');
    var history = Array.isArray(d.history) ? d.history : [];
    report.badEntries = history.filter(function (e) {
      return !e || typeof e !== 'object' || !KEY_RE.test(e.k || '') || (QL.types?.ids || TYPES).indexOf(e.ty) < 0 || typeof e.ok !== 'boolean';
    }).length;
    if (report.badEntries) report.errors.push('entries');
    // Run the same full check the account service applies (counts, keys, dates, round), on
    // exactly what would be stored, so nothing is replaced that the cloud would later refuse.
    var check = QL.validation && QL.validation.practiceProblem;
    if (!report.errors.length && check) {
      var probe = {};
      ['stats', 'notes', 'daily', 'history', 'round'].forEach(function (n) { probe[n] = n in d ? d[n] : blank(n); });
      if ('unscored' in d) probe.unscored = d.unscored;
      if (Array.isArray(probe.history) && probe.history.length > HISTORY_CAP) probe.history = probe.history.slice(0, HISTORY_CAP);
      report.problem = check(probe);
      if (report.problem) report.errors.push('invalid');
    }
    if (report.errors.length) return report;
    var curStats = read('stats'), newStats = d.stats || {}, curNotes = read('notes'), newNotes = d.notes || {};
    report.history = { current: read('history').length, incoming: history.length, kept: Math.min(history.length, HISTORY_CAP), dropped: Math.max(0, history.length - HISTORY_CAP) };
    report.questions = {
      added: Object.keys(newStats).filter(function (k) { return !(k in curStats); }).length,
      removed: Object.keys(curStats).filter(function (k) { return !(k in newStats); }).length,
      kept: Object.keys(newStats).filter(function (k) { return k in curStats; }).length
    };
    report.notes = {
      current: Object.keys(curNotes).length, incoming: Object.keys(newNotes).length,
      conflicts: Object.keys(newNotes).filter(function (k) { return curNotes[k] && curNotes[k] !== newNotes[k]; }).length,
      lost: Object.keys(curNotes).filter(function (k) { return !(k in newNotes); }).length
    };
    report.round = !!d.round;
    report.normalized = obj;
    return report;
  }

  var store = {
    backend: local,
    journal: null,
    preflight: preflight,
    /** False after a guest write could not reach this browser's storage (private mode, quota). */
    persisted: true,
    // Keep authenticated practice data and notes out of this origin's shared localStorage.
    privateSession: function (data,changed,templates) {
      var prefs = read('prefs');
      const desk = data?.examDesk ?? data?.prefs?.examDesk;
      if (!data) QL.exams?.close();
      else QL.exams?.beforeRestore?.(desk || {});
      cache = {prefs:{lang:prefs.lang || 'zh', fonts:prefs.fonts || {}}};
      if (prefs.palette) cache.prefs.palette = prefs.palette;
      if (desk) cache.prefs.examDesk = desk;
      if (data) ['stats','daily','notes','history','round'].forEach(function (key) { cache[key]=data[key]; });
      if (data) cache.unscored = Array.isArray(data.unscored) ? data.unscored : [];
      // Never seed account templates from the guest's local preferences.
      // Standalone previews pass a saved, role-specific export instead.
      var savedTemplates = templates ?? data?.prefs?.questionTemplates;
      if (Array.isArray(savedTemplates)) cache.prefs.questionTemplates = savedTemplates;
      function update(key) { if (changed && key!=='prefs.v1') changed(); return true; }
      store.backend = {get:function () { return null; }, set:update, remove:update,
        // Only the cloud sync service supplies a change listener. Demo profiles use memory.
        needsExamJournal:!!changed,
        templatesChanged:function () { if (changed) changed('questionTemplates'); }};
    },
    // Adopt only the account library, without writing the practice journal or guest storage.
    replaceTemplates: function (templates) {
      if (store.backend !== local) read('prefs').questionTemplates = templates;
    },
    WRONG_RATE: WRONG_RATE,

    stat: function (key) { return read('stats')[key] || null; },
    stats: function () { return read('stats'); },
    isWrong: function (s) { return !!s && s.a > 0 && (s.a - s.c) / s.a > WRONG_RATE; },

    /** Record one graded attempt. picks: the option labels chosen (for the frequency bars). */
    record: function (q, ua, ca, ok, picks) {
      store.recordMany([{ q: q, ua: ua, ca: ca, ok: ok, picks: picks }]);
    },

    /** Write each collection once, even when an entire round is submitted at once. */
    recordMany: function (records) {
      if (!records.length) return;
      var stats = read('stats'), history = read('history'), daily = read('daily'), day = today();
      var d = daily[day] || (daily[day] = {});
      var entries = records.map(function (entry) {
        var q = entry.q, ok = !!entry.ok;
        var s = stats[q.key] || (stats[q.key] = { a: 0, c: 0, oc: {} });
        s.a += 1;
        if (ok) s.c += 1;
        (entry.picks || []).forEach(function (p) { s.oc[p] = (s.oc[p] || 0) + 1; });
        var c = d[q.bank] || (d[q.bank] = {});
        var cell = c[q.type] || (c[q.type] = [0, 0]);
        cell[0] += 1;
        if (ok) cell[1] += 1;
        return { t: Date.now(), k: q.key, c: q.bank, id: q.id, ty: q.type, ua: entry.ua, ca: entry.ca, ok: ok,
          ...(entry.score > 0 && entry.score < 1 ? {score: entry.score} : {}) };
      });
      write('stats', stats);
      write('history', entries.slice().reverse().concat(history).slice(0, HISTORY_CAP));
      write('daily', daily);
      entries.forEach(function (entry, index) {
        emit({ type: 'answer', entry: entry, picks: (records[index].picks || []).slice(), day: day });
      });
    },

    history: function () { return read('history'); },
    clearHistory: function () { write('history', []); emit({ type: 'clear-history' }); },
    daily: function () { return read('daily'); },

    note: function (key) { return read('notes')[key] || ''; },
    setNote: function (key, textValue) {
      var notes = read('notes'), v = String(textValue || '').trim();
      if (v) notes[key] = v; else delete notes[key];
      write('notes', notes);
      emit({ type: 'note', k: key, text: v });
    },

    setExamEntry: function (k, value) {
      // Private prefs never trigger a full upload. Before the first successful read
      // there is no journal for an exam edit, so accepting one would silently lose it.
      if (store.backend.needsExamJournal && !store.journal) {
        throw Error(QL.lang === 'en' ? 'Not saved. Retry loading cloud practice on Home before editing.' : '尚未读取云端练习记录，本次修改未保存。请在练习首页重试后再编辑。');
      }
      const prefs = read('prefs'), next = {...prefs.examDesk};
      if (value === null) delete next[k];
      else next[k] = value;
      if (!QL.validation.validExamDesk(next)) throw Error(QL.lang === 'en' ? 'Invalid or oversized question set.' : '题单格式无效或超出容量，请检查分值或精简题单。');
      if (!write('prefs', {...prefs, examDesk:next})) {
        cache.prefs = prefs;
        throw Error(QL.lang === 'en' ? 'Could not save. Check storage.' : '未能保存，请检查存储空间。');
      }
      emit({type:'exam', k:k, value:value});
    },
    pref: function (key, fallback) { var p = read('prefs'); return key in p ? p[key] : fallback; },
    setPref: function (key, value) {
      const prefs = read('prefs');
      if (key === 'questionTemplates') {
        const next = {...prefs, questionTemplates: QL.validation.questionTemplates(value)};
        if (!write('prefs', next)) {
          cache.prefs = prefs;
          throw Error(QL.lang === 'zh' ? '模板未保存，请检查存储空间或导出文件。' : 'Could not save. Check available storage or export the template.');
        }
        store.backend.templatesChanged?.();
        return;
      }
      prefs[key] = value;
      write('prefs', prefs);
      // Only device appearance crosses sessions. Never persist private selections or practice.
      if (store.backend === local || !['fonts','lang','palette'].includes(key)) return;
      var saved;
      try { saved = JSON.parse(local.get('prefs.v1')); } catch {}
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) saved = {};
      if (key === 'fonts') {
        saved.fonts = {};
        Object.keys(QL.langs).forEach(function (lang) {
          if (value[lang]) saved.fonts[lang] = QL.fonts.plan(lang,value[lang]).id;
        });
      } else saved[key] = value;
      local.set('prefs.v1',JSON.stringify(saved));
    },

    // Answers kept ungraded because they were written for an earlier version of the question.
    unscored: function (key) {
      var list = read('unscored');
      if (!Array.isArray(list)) list = [];
      return key ? list.filter(function (e) { return e && e.k === key; }) : list;
    },
    keepUnscored: function (q, ua) {
      var entry = { t: Date.now(), k: q.key, ua: String(ua == null ? '' : ua).slice(0, UNSCORED_TEXT) };
      var list = store.unscored().slice();
      list.unshift(entry);
      var ok = write('unscored', list.slice(0, UNSCORED_CAP));
      emit({ type: 'unscored', entry: entry });
      return ok;
    },
    round: function () { return read('round'); },
    setRound: function (r) {
      var ok = write('round', r);
      if (store.journal) emit({ type: 'round', round: r == null ? null : JSON.parse(JSON.stringify(r)) });
      return ok;
    },

    exportAll: function (opts) {
      var data = {};
      NAMES.forEach(function (n) { data[n] = read(n); });
      // Ranking state (round id, queued answers) never goes into a backup: a backup is
      // personal data, and importing it must not be able to submit or replay ranked answers.
      // The account's own sync copy keeps it, so another device resumes the same round
      // (and an imported round stays marked as personal practice only).
      if (data.round && data.round.rk && !(opts && opts.sync)) data.round = withoutRanking(data.round);
      return { app: 'quiz-ledger', version: 1, exportedAt: new Date().toISOString(), data: data };
    },
    /** Replace everything with a backup. Returns false when the object is not a backup. */
    importAll: function (obj) {
      if (!obj || obj.app !== 'quiz-ledger' || !obj.data || typeof obj.data !== 'object') return false;
      if (obj.data.stats && typeof obj.data.stats !== 'object') return false;
      if (obj.data.history && !Array.isArray(obj.data.history)) return false;
      if ('unscored' in obj.data && QL.validation && QL.validation.practiceProblem &&
          QL.validation.practiceProblem({ stats: {}, notes: {}, daily: {}, history: [], round: null, unscored: obj.data.unscored })) return false;
      // Account imports restore practice. Keep device appearance in sync
      // with the active page and the settings saved for the next visit.
      var prefs = read('prefs');
      var templates = prefs.questionTemplates;
      if (Object.hasOwn(obj.data.prefs || {}, 'examDesk') && !QL.validation.validExamDesk(obj.data.prefs.examDesk)) return false;
      var includesTemplates = Object.hasOwn(obj.data.prefs || {}, 'questionTemplates');
      if (includesTemplates) {
        try { templates = QL.validation.questionTemplates(obj.data.prefs.questionTemplates); }
        catch { return false; }
      }
      // Guest import: if the browser refuses part of it, put back what was stored before,
      // so a reload never shows half an import. The page keeps the import for export.
      var guest = store.backend === local, before = {}, failed = false, written = [], wasPersisted = store.persisted;
      // Page memory and disk can differ (storage already full before: the page holds edits the
      // disk never took), so both are kept, along with the page's cached objects, and each is
      // put back as it was (fourth acceptance round, guest-memory).
      if (guest) NAMES.forEach(function (n) {
        var k = n + '.v1', disk = null;
        try { disk = root.localStorage.getItem(PREFIX + k); } catch (e) { /* storage blocked */ }
        before[n] = { disk: disk, inMem: k in mem, mem: mem[k], only: !!memOnly[k], cached: n in cache, value: cache[n] };
      });
      NAMES.forEach(function (n) {
        var value = n in obj.data ? obj.data[n] : blank(n);
        // An imported round is personal practice only: its answers and drafts were made at
        // another time (perhaps already scored, perhaps while away from the rankings), so it
        // never registers for the rankings again. The next round the user starts does.
        if (n === 'round' && value && typeof value === 'object') { value = withoutRanking(value); value.rk = { off: true, imported: true, res: {} }; }
        if (n === 'history' && Array.isArray(value) && value.length > HISTORY_CAP) value = value.slice(0, HISTORY_CAP);
        if (n === 'prefs' && store.backend !== local) {
          value = { ...value, lang: prefs.lang, palette: prefs.palette, fonts: prefs.fonts };
        }
        if (n==='prefs' && prefs.examDesk && !Object.hasOwn(value||{},'examDesk')) value={...value,examDesk:prefs.examDesk};
        // A backup from before templates existed must not erase the library.
        if (n === 'prefs' && templates) value = { ...value, questionTemplates: templates };
        if (!write(n, value) && value != null) failed = true;
        else written.push(n);
      });
      store.importStored = !failed;
      if (guest && failed) {
        // All or nothing, on disk and on the page (third acceptance round, 13): free the space
        // the partial import took, put every earlier value back in storage and in page memory,
        // and drop the cached copies, so the page, the current round and a reload all show the
        // original records. The import itself is still in the user's file.
        written.forEach(function (n) { try { root.localStorage.removeItem(PREFIX + n + '.v1'); } catch (e) { /* blocked */ } });
        var restored = true;
        NAMES.forEach(function (n) {
          var k = n + '.v1', was = before[n];
          if (was.inMem) mem[k] = was.mem; else delete mem[k];
          if (was.only) memOnly[k] = true; else delete memOnly[k];
          if (was.cached) cache[n] = was.value; else delete cache[n];
          if (written.indexOf(n) < 0 || was.disk == null) return;
          try { root.localStorage.setItem(PREFIX + k, was.disk); } catch (e) { restored = false; }
        });
        if (restored) store.persisted = wasPersisted;
        store.importRolledBack = restored;
      }
      emit({ type: 'replace' });
      if (includesTemplates) store.backend.templatesChanged?.();
      return true;
    },
    clearAll: function () {
      var prefs = {...read('prefs')};
      delete prefs.examDesk;
      NAMES.forEach(function (n) { write(n, blank(n)); });
      write('prefs', prefs);            // keep palette and language
      emit({ type: 'replace' });
    }
  };

  QL.store = store;
})(typeof window !== 'undefined' ? window : globalThis);
