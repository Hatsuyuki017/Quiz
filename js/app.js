/* app.js — routing, event wiring, dialogs, keyboard. */
(function (root) {
  'use strict';
  var QL = root.QL, ui = QL.ui, t = QL.t, h = QL.esc, doc = root.document;
  var NAV = QL.omni?.navigation || ['home', 'search', 'quiz', 'wrong', 'stats', 'history', 'rankings', 'palette', 'fonts', 'contribute', 'account'];
  var ROMAN = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii', 'xiii'];
  var ready = false, noteTimer = null, toastTimer = null;

  function $(id) { return doc.getElementById(id); }

  function route() {
    var r = root.location.hash.replace(/^#/, '');
    if (QL.omni) r = QL.omni.route(r);
    if (r === 'detail' && !ui.detail) return 'home';
    return Object.hasOwn(QL.views, r) ? r : 'home';
  }
  function go(name) {
    if (route() === name && root.location.hash === '#' + name) render();
    else root.location.hash = name;
  }

  /* ---------- palette ---------- */

  var applied = null;
  // Prefer a vivid accent with sufficient contrast against this palette's paper.
  function requiredColor(p) {
    function rgb(hex) { return hex.slice(1).match(/../g).map(function (s) { return parseInt(s,16)/255; }); }
    function light(values) {
      return values.reduce(function (sum,v,i) {
        return sum + [0.2126,0.7152,0.0722][i] * (v<=0.04045 ? v/12.92 : Math.pow((v+0.055)/1.055,2.4));
      },0.05);
    }
    var bg=light(rgb(p.bg)), best=-1, chosen=p.cats[0];
    p.cats.forEach(function (color) {
      var values=rgb(color), lum=light(values), ratio=Math.max(lum/bg,bg/lum);
      var score=Math.min(ratio,4.5) + (ratio>=4.5 ? Math.max(...values)-Math.min(...values) : 0);
      if (score>best) { chosen=color; best=score; }
    });
    return chosen;
  }
  function applyPalette(id) {
    var p = QL.palette(id), el = doc.documentElement;
    if (applied === p.id) return;
    // Include changes to the height of the theme's divider in the scroll correction.
    var panel = $('palNow'), list = $('palList');
    var top = list && list.getBoundingClientRect().top;
    applied = p.id;
    el.style.setProperty('--required-color', requiredColor(p));
    QL.paintPalette(p);
    // Give each drawing its own SVG mask IDs, including the title ornament.
    $('spineIcon').innerHTML = QL.icon(p);
    $('spineMotif').innerHTML = QL.icon(p);
    $('paletteRule').innerHTML = QL.paletteRule(p);
    // Keep the focused card, filters and scroll position while changing themes.
    if (!panel || !list) return;
    panel.innerHTML = QL.paletteSummary(p);
    list.querySelectorAll('.pcard.is-on, .pcard[data-preview="' + p.id + '"]').forEach(function (card) {
      var selected = card.dataset.preview === p.id;
      card.classList.toggle('is-on', selected);
      card.setAttribute('aria-pressed', String(selected));
    });
    var shift = list.getBoundingClientRect().top - top, view = $('view');
    if (Math.abs(shift) >= 1 && (view.scrollTop || root.scrollY)) {
      if (view.scrollHeight > view.clientHeight) view.scrollTop += shift;
      else root.scrollTo(0, root.scrollY + shift);
    }
  }

  function showPeek(card) {
    var p = QL.palette(card.dataset.preview), peek = $('peek'), box = card.getBoundingClientRect();
    if (p.id === applied) { hidePeek(); return; }
    var w = 304, hgt = 190, gap = 12, right = box.right + gap + w <= root.innerWidth;
    var left = right ? box.right + gap : box.left - gap - w;
    var top = box.top + (box.height - hgt) / 2;
    if (left < 8) {
      left = box.left + (box.width - w) / 2;
      top = box.top > hgt + gap ? box.top - gap - hgt : box.bottom + gap;
    }
    peek.setAttribute('style', QL.paletteVars(p));
    peek.setAttribute('data-palette', p.id);
    if (p.dark) peek.setAttribute('data-paper', 'dark'); else peek.removeAttribute('data-paper');
    peek.innerHTML = QL.palettePeek(p);
    peek.style.left = Math.round(Math.min(Math.max(8, left), root.innerWidth - w - 8)) + 'px';
    peek.style.top = Math.round(Math.min(Math.max(8, top), root.innerHeight - hgt - 8)) + 'px';
    peek.style.setProperty('--peek-origin', right ? 'left center' : 'right center');
    peek.classList.add('is-on');
  }
  // Login and logout clear the body before the browser dispatches pagehide.
  function hidePeek() { $('peek')?.classList.remove('is-on'); }

  function pickPalette(id, card, e) {
    hidePeek();
    if (id === QL.currentPalette().id) return;
    var keyed = !e || (!e.detail && !e.pointerType), box = card.getBoundingClientRect();
    var x = keyed ? box.left + box.width / 2 : e.clientX;
    var y = keyed ? box.top + box.height / 2 : e.clientY;
    QL.store.setPref('palette', id);
    switchPalette(QL.palette(id), x, y);
    toast(t('pal.saved'));
  }

  // A new click supersedes even a transition whose snapshot is still pending.
  var stopWipe = null;
  function switchPalette(p, x, y) {
    if (stopWipe) stopWipe();
    if (p.id === applied) return;
    function commit() {
      if (p.id === QL.currentPalette().id) applyPalette(p.id);
    }
    var still = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (still || (!doc.startViewTransition && !doc.documentElement.animate)) { commit(); return; }

    var r = Math.ceil(Math.hypot(Math.max(x, root.innerWidth - x), Math.max(y, root.innerHeight - y)));
    var at = 'px at ' + x + 'px ' + y + 'px)';
    var from = 'circle(0' + at, to = 'circle(' + r + at;
    if (doc.startViewTransition) {
      var el = doc.documentElement;
      el.style.setProperty('--wipe-from', from);
      el.style.setProperty('--wipe-to', to);
      el.classList.add('is-wiping');
      var vt = doc.startViewTransition(commit);
      function finish() {
        if (stopWipe !== stop) return;
        el.classList.remove('is-wiping');
        el.style.removeProperty('--wipe-from');
        el.style.removeProperty('--wipe-to');
        stopWipe = null;
      }
      function stop() { vt.skipTransition(); finish(); }
      stopWipe = stop;
      vt.ready.catch(finish); // Superseded snapshots reject ready before the reveal starts.
      vt.finished.then(finish, finish);
      return;
    }

    // Older browsers expand a disc of the new paper colour before repainting.
    var disc = doc.createElement('div');
    disc.className = 'wipe';
    disc.style.background = p.bg;
    doc.body.appendChild(disc);
    var grow = disc.animate({ clipPath: [from, to] }, { duration: 520, easing: 'cubic-bezier(.3, .7, .2, 1)', fill: 'forwards' });
    stopWipe = function () { grow.cancel(); disc.remove(); stopWipe = null; };
    grow.onfinish = function () {
      if (!disc.isConnected) return;
      commit();
      disc.style.opacity = '0';
      root.setTimeout(function () { if (disc.isConnected) stopWipe(); }, 280);
    };
  }

  /* ---------- shell ---------- */

  function shell() {
    doc.documentElement.lang = QL.lang === 'zh' ? 'zh-CN' : 'en';
    const language = $('switchLanguage');
    if (language) {
      const next = QL.lang === 'en' ? 'zh' : 'en';
      language.dataset.arg = next;
      language.lang = next === 'zh' ? 'zh-CN' : 'en';
      language.textContent = QL.langs[next].name;
    }
    $('tagline').textContent = t('app.tagline');
    $('btnSettings').textContent = t('ui.settings');
    $('btnHelp').textContent = t('ui.help');
    $('showNav').textContent = t('ui.menu');
    $('skip').textContent = t('ui.skip');
    $('nav').innerHTML = NAV.map(function (name, i) {
      return '<a class="nav__item" href="#' + name + '" data-view="' + name + '"><span class="nav__idx">' + ROMAN[i] + '</span><span class="nav__label">' + t('nav.' + name) +
        '</span><span class="nav__badge num" id="badge-' + name + '"></span></a>';
    }).join('');
  }

  // Stats are keyed by bank:question and survive history clearing and retries.
  // A remote bank may be in the catalog before its questions are downloaded.
  function meterProgress(courses) {
    var stats = QL.store.stats(), byBank = new Map();
    var a = { attempted: 0, solved: 0, total: 0, wrong: 0 };
    courses.forEach(function (c) {
      var bank = QL.catalog.banks[c.id];
      var size = bank ? bank.questions.length : c.count;
      if (size > 0) byBank.set(c.id, { bank: bank, size: size, done: 0, solved: 0 });
    });
    Object.keys(stats).forEach(function (key) {
      var s = stats[key], split = key.indexOf(':');
      if (!s || !(s.a > 0) || split < 1) return;
      var entry = byBank.get(key.slice(0, split));
      if (!entry) return;
      if (entry.bank) {
        if (!Object.hasOwn(entry.bank.byId, key.slice(split + 1))) return;
        if (QL.store.isWrong(s)) a.wrong++;
      }
      entry.done++;
      if (s.c > 0) entry.solved++;
    });
    byBank.forEach(function (entry) {
      if (!entry.done) return;
      a.total += entry.size;
      // A remote revision may have removed questions since the last practice.
      a.attempted += Math.min(entry.done, entry.size);
      a.solved += Math.min(entry.solved, entry.size);
    });
    return a;
  }

  function meter() {
    var sem = QL.catalog.semester(ui.semester);
    if (!sem) return;
    var a = meterProgress(sem.courses);
    var rate = a.total ? Math.round(a.solved * 1000 / a.total) / 10 + '%' : '—';
    if (a.solved && rate === '0%') rate = '<0.1%';
    if (a.solved < a.total && rate === '100%') rate = '>99.9%';
    var hint = t('meter.formula', { solved: a.solved, total: a.total });
    $('meter').innerHTML = '<div class="meter__row" title="' + h(t('meter.scope')) + '"><span class="meter__k">' + t('meter.done') + '</span><span class="meter__v num">' + a.attempted + ' / ' + a.total + '</span></div>' +
      '<div class="meter__row" title="' + h(hint) + '"><span class="meter__k">' + t('meter.acc') + '</span><span class="meter__v num">' + h(rate) + '</span></div>' +
      '<div class="meter__bar"><i style="width:' + (a.total ? a.attempted / a.total * 100 : 0).toFixed(1) + '%"></i></div><div class="meter__note">' + t('meter.note', { n: a.wrong }) + '</div>';
    $('badge-wrong').textContent = a.wrong || '';
    $('badge-quiz').textContent = QL.quiz.round ? QL.quiz.counts().answered + '/' + QL.quiz.round.items.length : '';
  }

  function render(keep) {
    if (!QL.catalog.semesters.length) return;
    hidePeek();
    var name = route(), view = $('view');
    if (QL.omni?.beforeRender?.(name) === false) return;
    var top = keep ? view.scrollTop : 0, winTop = keep ? root.scrollY : 0;
    var v = QL.courseIndex?.view(name) || QL.views[name]();
    $('viewTitle').innerHTML = v.title;
    $('viewSub').innerHTML = v.sub;
    $('viewRight').innerHTML = v.right;
    view.classList.toggle('is-still', !!keep);
    view.innerHTML = (QL.exams?.entry(name) || '') + v.body;
    view.scrollTop = top;
    if (root.scrollY !== winTop) root.scrollTo(0, winTop);
    var on = name === 'detail' ? (ui.detail && ui.detail.from) : name;
    Array.prototype.forEach.call(doc.querySelectorAll('.nav__item'), function (a) {
      var is = a.getAttribute('data-view') === on;
      a.classList.toggle('is-on', is);
      if (is) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    meter();
    QL.community.mounted(name);
    if (QL.rankings && QL.rankings.mounted) QL.rankings.mounted(name);
    if (QL.omni && ready) QL.omni.mounted(name);
    if (name === 'contribute' && ui.template == null) {
      ui.template = '';
      root.fetch('templates/bank.template.json').then(function (r) { return r.ok ? r.text() : ''; }).catch(function () { return ''; })
        .then(function (txt) { ui.template = txt || 'templates/bank.template.json'; if (route() === 'contribute' && $('tplCode')) $('tplCode').textContent = ui.template; });
    }
  }
  QL.render = render;
  QL.rerender = function () { QL.clearRich(); render(true); };

  /* ---------- dialogs ---------- */

  function toast(msg, bad) {
    var el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle('is-bad', !!bad);
    el.classList.add('is-on');
    root.clearTimeout(toastTimer);
    toastTimer = root.setTimeout(function () { el.classList.remove('is-on'); }, 2400);
  }

  function ask(message) {
    return new Promise(function (resolve) {
      var dlg = $('confirmSheet');
      $('confirmText').textContent = message;
      $('confirmNo').textContent = t('ui.cancel');
      $('confirmYes').textContent = t('ui.confirm');
      function done(v) { dlg.removeEventListener('close', onClose); $('confirmYes').onclick = $('confirmNo').onclick = null; if (dlg.open) dlg.close(); resolve(v); }
      function onClose() { done(false); }
      dlg.addEventListener('close', onClose);
      $('confirmYes').onclick = function () { done(true); };
      $('confirmNo').onclick = function () { done(false); };
      dlg.showModal();
      $('confirmYes').focus();
    });
  }

  function openSheet(title, body) {
    $('sheetTitle').textContent = title;
    $('sheetBody').innerHTML = body;
    if (!$('sheet').open) $('sheet').showModal();
  }

  function settingsSheet() {
    openSheet(t('ui.settings'),
      '<div class="sheet__section"><h4>' + t('set.lang') + '</h4>' + QL.languageButtons() + '</div>' +
      '<div class="sheet__section"><h4>' + t('ui.fonts') + '</h4><p class="fplans__hint">' + t('font.hint') + '</p>' + QL.fontCards() + '</div>' +
      '<div class="sheet__section"><h4>' + t('set.backup') + '</h4><p>' + QL.community.backupNote() + '</p><div class="row" style="margin-top:12px">' +
      '<button type="button" class="btn btn--solid" data-act="export">' + t('set.export') + '</button><button type="button" class="btn" data-act="copy-backup">' + t('set.copyBackup') +
      '</button><button type="button" class="btn" data-act="import-file">' + t('set.import') + '</button></div>' +
      '<textarea id="backupText" placeholder="' + t('set.pastePh') + '"></textarea><div class="row" style="margin-top:8px"><button type="button" class="btn" data-act="import-paste">' + t('set.importPaste') + '</button></div></div>' +
      '<div class="sheet__section"><h4>' + t('set.danger') + '</h4><button type="button" class="btn btn--danger" data-act="clear-all">' + t('set.clear') + '</button></div>');
  }

  function helpSheet() {
    var k = function (s) { return '<span class="kbd">' + s + '</span>'; };
    openSheet(t('ui.help'),
      '<div class="sheet__section"><h4>' + t('help.keys') + '</h4><ul><li>' + k('1') + ' – ' + k('9') + ' ' + t('help.k1') + '</li><li>' + k('T') + ' ' + k('F') + ' ' + t('help.k2') +
      '</li><li>' + k('Enter') + ' ' + t('help.k3') + '</li><li>' + k('←') + ' ' + k('→') + ' ' + t('help.k4') + '</li></ul></div>' +
      '<div class="sheet__section"><h4>' + t('help.how') + '</h4><ul><li>' + t('help.h1') + '</li><li>' + t('help.h2') + '</li><li>' + t('help.h3') + '</li><li>' + t('help.h4') + '</li></ul></div>');
  }

  /* ---------- files and clipboard ---------- */

  var feedbackTimer = null;
  function clearCopyFeedback() {
    root.clearTimeout(feedbackTimer);
    $('copyFeedback').replaceChildren();
  }
  function showPromptCopied() {
    // A copy retry can succeed before the previous failure toast expires.
    $('toast').classList.remove('is-on');
    $('copyFeedback').innerHTML = '<div class="copy-success">' +
      '<svg aria-hidden="true" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">' +
      '<circle cx="32" cy="32" r="27" opacity=".15"/>' +
      '<circle class="copy-ring" cx="32" cy="32" r="27" pathLength="1" transform="rotate(-90 32 32)"/>' +
      '<path class="copy-check" d="M19 32.5 28 41 45 23" pathLength="1"/></svg>' +
      '<strong>' + t('contribute.copied') + '</strong></div>';
    feedbackTimer = root.setTimeout(clearCopyFeedback, 1800);
  }
  async function copyText(text, isPrompt) {
    var ok = false;
    try {
      await root.navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      var previous = doc.activeElement;
      var ta = doc.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      ta.readOnly = true;
      (doc.querySelector('dialog[open]') || doc.body).appendChild(ta);
      try { ta.select(); ok = doc.execCommand('copy'); } catch { ok = false; }
      finally { ta.remove(); previous?.focus({preventScroll:true}); }
    }
    if (isPrompt) clearCopyFeedback();
    if (ok && isPrompt) showPromptCopied();
    else toast(t(ok ? 'ui.copied' : 'ui.copyFail'), !ok);
  }

  /** Offer a file to the viewer: through the host's download capability when the page runs as a Claude artifact, otherwise a plain download. */
  function saveFile(name, text) {
    var hosted = root.claude && typeof root.claude.use === 'function';
    var cap = hosted ? root.claude.use('downloads').catch(function () { return null; }) : Promise.resolve(null);
    return cap.then(function (dl) {
      if (dl) return dl.save({ filename: name, data: text }).then(function () { return true; }, function () { return false; });
      if (hosted) return false;
      try {
        var url = root.URL.createObjectURL(new root.Blob([text], { type: 'application/json' }));
        var a = doc.createElement('a');
        a.href = url; a.download = name;
        doc.body.appendChild(a); a.click(); a.remove();
        root.setTimeout(function () { root.URL.revokeObjectURL(url); }, 4000);
        return true;
      } catch (e) { return false; }
    });
  }

  async function importBackup(text) {
    var obj = null;
    try { obj = JSON.parse(text); } catch (e) { obj = null; }
    var legacy = obj && !obj.app && obj.stats && Array.isArray(obj.history);   // 旧版 习思想刷题.html 的备份
    if (!obj || (obj.app !== 'quiz-ledger' && !legacy)) { toast(t('set.badFile'), true); return; }
    if (legacy) {
      try { obj = await QL.legacy.migrate(obj); }
      catch (err) { toast(err.message || t('set.badFile'), true); return; }
      if (!obj) return;
    }
    // Task 13: check structure, size and version, and show what would change before anything is replaced.
    var pf = QL.store.preflight(obj, text);
    if (pf.errors.length) { toast(t('import.err.' + pf.errors[0], { n: pf.badEntries || 0, field: pf.problem || '' }), true); return; }
    var cloud = QL.community.signedIn();
    // Do not confirm an import (or export an incomplete safety copy) before cloud practice and
    // templates have both finished loading and any refused/unadopted state has been restored
    // (fifth/sixth rounds, initial-failure, preflight-retry, template-second).
    if (cloud && QL.community.syncReady && !QL.community.syncReady()) {
      var loaded = QL.community.ensureLoaded ? await QL.community.ensureLoaded() : false;
      if (!loaded || !QL.community.syncReady()) {
        toast(t('import.err.notLoaded'), true);
        return;
      }
      pf = QL.store.preflight(obj, text);
      if (pf.errors.length) { toast(t('import.err.' + pf.errors[0], { n: pf.badEntries || 0, field: pf.problem || '' }), true); return; }
    }
    var lines = [t(cloud ? 'import.targetAccount' : 'import.targetGuest', { name: QL.community.username ? QL.community.username() : '' })];
    lines.push(t('import.history', { cur: pf.history.current, inc: pf.history.incoming, kept: pf.history.kept }));
    if (pf.history.dropped) lines.push(t('import.truncated', { n: pf.history.dropped }));
    lines.push(t('import.questions', { add: pf.questions.added, rm: pf.questions.removed, keep: pf.questions.kept }));
    lines.push(t('import.notes', { inc: pf.notes.incoming, conflicts: pf.notes.conflicts, lost: pf.notes.lost }));
    lines.push(t('import.safety'));
    ask(lines.join('\n')).then(function (yes) {
      if (!yes) return;
      // Keep a copy of what is about to be replaced.
      var stamp = new Date().toISOString().slice(0, 10);
      return saveFile('quiz-ledger-before-import-' + stamp + '.json', JSON.stringify(QL.store.exportAll(), null, 1)).then(function (saved) {
        if (!saved) return ask(t('import.noSafety'));
        return true;
      }).then(function (go2) {
        if (!go2) return;
        if (!QL.store.importAll(pf.normalized)) { toast(t('set.badFile'), true); return; }
        if (cloud) {
          $('sheet').close();
          QL.quiz.round = QL.quiz.summary = ui.detail = null;
          // Wait for the account service. If it refuses the import, put the cloud copy
          // (the learner's previous records) back on the page instead of showing blanks.
          return QL.community.flushPractice().then(function () {
            if (!QL.community.practiceRefused()) return true;
            return QL.community.discardPractice().then(function (restored) {
              toast(t(restored ? 'import.refusedRestored' : 'import.refusedKept'), true);
              return false;
            });
          }).then(function () { return restorePractice(); }).then(function () { QL.quiz.restore(); go('home'); });
        }
        // Guest: reload only when the browser really stored the import. Otherwise the import
        // was rolled back; show the original records (and round) again, in memory as on disk.
        if (QL.store.importStored === false) {
          toast(t('import.notStored'), true);
          return Promise.resolve(restorePractice()).then(function () { QL.quiz.restore(); render(true); });
        }
        root.location.reload();
      });
    });
  }

  /* ---------- quiz helpers ---------- */

  // Update only the status indicators. Replacing the form would interrupt typing and IME.
  function saveDraft() {
    var q = QL.quiz.current();
    if (!q || QL.quiz.state(q.key)) return;
    var previous = !!QL.quiz.draft(q.key), saved = QL.quiz.setDraft(q.key, ui.pick);
    if ($('draftStatus')) $('draftStatus').textContent = QL.quiz.draftStatus(saved);
    if (previous === saved) return;
    var current = doc.querySelector('.card .is-cur'), counts = QL.quiz.counts(), total = QL.quiz.round.items.length;
    if (current) {
      current.classList.toggle('is-draft', saved);
      current.title = t(saved ? 'quiz.draft' : 'quiz.empty');
    }
    if ($('draftCount')) $('draftCount').textContent = counts.drafts;
    if ($('quizCount')) $('quizCount').textContent = t('quiz.answered', { a: counts.answered, n: total });
    if ($('cardCount')) $('cardCount').textContent = counts.answered + ' / ' + total;
    $('badge-quiz').textContent = counts.answered + '/' + total;
    var progress = doc.querySelector('.progress i'), tab = doc.querySelector('.tab.is-on');
    if (progress) progress.style.width = (counts.answered / total * 100).toFixed(1) + '%';
    if (tab) {
      var p = QL.quiz.typeProgress(q.type);
      tab.querySelector('.tab__num').textContent = p.answered + '/' + p.total;
      tab.querySelector('.tab__bar i').style.width = (p.answered / p.total * 100).toFixed(1) + '%';
    }
  }

  function editDraft(el) {
    if (route() !== 'quiz' || !QL.quiz.round) return;
    var index = Number(el.getAttribute('data-blank'));
    ui.pick = ui.pick || [];
    if (ui.pick[index] === el.value) return;
    ui.pick[index] = el.value;
    saveDraft();
  }

  function submit() {
    var q = QL.quiz.current();
    if (!q || QL.quiz.state(q.key)) return;
    var mode = QL.types.get(q.type).mode, values = ui.pick || [];
    if (['blanks','text','matching','compound'].includes(mode)) {
      values = q.answer.map(function (_, i) { var el = $('blank-' + i); return el ? el.value : ''; });
    } else if (!values.length && ['boolean', 'single', 'multiple', 'ordering'].includes(mode)) {
      toast(t(mode === 'multiple' ? 'quiz.pickMulti' : 'quiz.pickFirst'));
      return;
    }
    QL.quiz.answer(QL.quiz.response(q, values));
    ui.pick = null;
    render(true);
  }

  function pick(label) {
    var q = QL.quiz.current();
    if (route() !== 'quiz' || !q || QL.quiz.state(q.key)) return;
    var mode = QL.types.get(q.type).mode;
    if (mode === 'multiple' || mode === 'ordering') {
      ui.pick = ui.pick || [];
      var i = ui.pick.indexOf(label);
      if (i >= 0) ui.pick.splice(i, 1); else ui.pick.push(label);
    } else if (mode === 'single' || mode === 'boolean') ui.pick = [label];
    else return;
    saveDraft();
    if (mode === 'ordering') { render(true); return; }
    Array.prototype.forEach.call(doc.querySelectorAll('#view .opt'), function (el) {
      var selected = ui.pick.indexOf(el.getAttribute('data-arg')) >= 0;
      el.classList.toggle('is-sel', selected);
      el.setAttribute('aria-pressed', String(selected));
    });
  }

  function move(fn) { if (fn() !== false) render(); }

  function settle() {
    QL.quiz.finish();
    ui.pick = null;
    go('quiz');
  }

  function endRound() {
    var r = QL.quiz.round;
    if (!r) return;
    var counts = QL.quiz.counts(), stale = QL.quiz.staleDrafts ? QL.quiz.staleDrafts().length : 0;
    if (!counts.drafts && !counts.blank && !counts.pending) { settle(); return; }
    var text = t('quiz.endConfirm', counts) + (stale ? '\n' + t('quiz.staleDrafts', { n: stale }) : '');
    ask(text).then(function (yes) {
      if (yes && r === QL.quiz.round) settle();
    });
  }

  function judge(v) {
    QL.quiz.judge(v === '1');
    if (QL.quiz.round.reviewing) settle();
    else render(true);
  }

  function startRound(opts) {
    var r = QL.quiz.round, counts = r && QL.quiz.counts(), orphan = !r && QL.quiz.orphan;
    (counts && counts.answered ? ask(t('setup.replace', counts)) : orphan ? ask(t('quiz.orphanReplace')) : Promise.resolve(true)).then(function (yes) {
      if (!yes || r !== QL.quiz.round || !QL.quiz.start(opts)) return;
      QL.quiz.orphan = null;
      ui.pick = null;
      go('quiz');
    });
  }

  function saveSetup() { QL.store.setPref('setup', ui.setup); QL.store.setPref('selected', ui.selected); }

  function toggleIn(list, value) {
    var i = list.indexOf(value);
    if (i >= 0) list.splice(i, 1); else list.push(value);
    return list;
  }

  /* ---------- actions (data-act) ---------- */

  var actions = {
    'skip': function () { $('main').focus(); },
    'toggle-course': function (id) {
      if (!QL.catalog.banks[id] && (QL.catalog.courses[id].remote || QL.catalog.courses[id].lazy)) {
        var current = ui.semester;
        if (QL.catalog.pending[id]) return;
        QL.catalog.load(id).then(function (bank) {
          if (bank && current === ui.semester && route() === 'home') actions['toggle-course'](id);
          else render(true);
        });
        render(true);
        return;
      }
      // A hidden first-run suggestion must not silently join a different course.
      // Deliberate multi-course selections still survive changes of filter.
      if (ui.defaultChoice && ui.selected.length === 1 && QL.community.matchesSearch(QL.catalog.courses[id])
          && !QL.community.matchesSearch(QL.catalog.courses[ui.selected[0]])) ui.selected = [];
      ui.defaultChoice = false;
      toggleIn(ui.selected, id);
      var order = Object.keys(QL.catalog.courses);
      ui.selected.sort(function (a, b) { return order.indexOf(a) - order.indexOf(b); });
      saveSetup(); render(true);
    },
    'clear-hidden': function () {
      ui.selected = ui.selected.filter(function (id) { return QL.community.matchesSearch(QL.catalog.courses[id]); });
      ui.defaultChoice = false;
      saveSetup(); render(true);
    },
    'toggle-setup': function (_, button) {
      var panel = $('roundSettings');
      ui.setupOpen = panel.hidden;
      panel.hidden = !ui.setupOpen;
      button.setAttribute('aria-expanded', String(ui.setupOpen));
      // The bar stays pinned while the list scrolls past the settings.
      if (ui.setupOpen && panel.getBoundingClientRect().top < button.getBoundingClientRect().bottom) {
        panel.scrollIntoView({ block: 'start' });
      }
    },
    'set-scope': function (v) { ui.setup.scope = v; saveSetup(); render(true); },
    'set-order': function (v) { ui.setup.order = v; saveSetup(); render(true); },
    'set-limit': function (v) { ui.setup.limit = Number(v) || 0; saveSetup(); render(true); },
    'set-type': function (ty) {
      var selected = (QL.bankFilter ? QL.bankFilter.selected() : ui.selected);
      var present = QL.TYPES.filter(function (x) { return selected.some(function (id) { var b = QL.catalog.banks[id]; return b && b.counts[x]; }); });
      var list = toggleIn((ui.setup.types || present).slice(), ty);
      ui.setup.types = present.every(function (x) { return list.indexOf(x) >= 0; }) ? null : list;
      saveSetup(); render(true);
    },
    'set-unit': function (uid, el) {
      var cid = el.getAttribute('data-course'), all = QL.catalog.banks[cid].units.map(function (u) { return u.id; });
      var list = toggleIn((ui.setup.units[cid] || all).slice(), uid);
      if (list.length === all.length) delete ui.setup.units[cid]; else ui.setup.units[cid] = list;
      saveSetup(); render(true);
    },
    'units-all': function (cid) { delete ui.setup.units[cid]; saveSetup(); render(true); },
    'units-none': function (cid) { ui.setup.units[cid] = []; saveSetup(); render(true); },
    'set-diff': function (d) {
      var list = toggleIn((ui.setup.difficulty || [0, 1, 2, 3]).slice(), Number(d));
      ui.setup.difficulty = list.length === 4 ? null : list;
      saveSetup(); render(true);
    },
    'set-tag': function (tg) {
      var all = QL.setupTags((QL.bankFilter ? QL.bankFilter.selected() : ui.selected).filter(function (id) { return QL.catalog.banks[id]; })).map(function (x) { return x.name; });
      var list = toggleIn((ui.setup.tags || all).slice(), tg);
      ui.setup.tags = all.every(function (x) { return list.indexOf(x) >= 0; }) ? null : list;
      saveSetup(); render(true);
    },
    'start': function () { startRound(QL.setupOpts()); },
    'start-topic': function (id) {
      var tp = QL.quiz.insights([id.slice(0, id.indexOf('|'))]).filter(function (x) { return x.id === id; })[0];
      if (tp && tp.suggest.length) startRound({ courses: [tp.bank], keys: tp.suggest, scope: 'all', order: 'seq', limit: 0 });
    },
    'start-wrong': function () {
      var ids = QL.wrongRows(ui.wcourse).map(function (r) { return r.q.bank; }).filter(function (x, i, a) { return a.indexOf(x) === i; });
      startRound({ courses: ids, scope: 'wrong', order: 'shuffle', limit: 0 });
    },
    'pick': pick,
    'submit': submit,
    'judge': judge,
    'next': function () { move(QL.quiz.next); },
    'prev': function () { move(QL.quiz.prev); },
    'goto': function (i) { move(function () { return QL.quiz.go(Number(i)); }); },
    'tab': function (ty) { move(function () { QL.quiz.jumpTab(ty); }); },
    'end': endRound,
    'detail': function (key, el) {
      var hist = el.getAttribute('data-hist');
      var back = route() === 'detail' ? ui.detail.back : root.location.hash.slice(1);
      ui.detail = { key: key, hist: hist == null ? null : Number(hist), from: route() === 'detail' ? ui.detail.from : route(), back:back };
      QL.catalog.load(key.slice(0, key.indexOf(':'))).then(function () { go('detail'); });
    },
    'wcourse': function (v) { ui.wcourse = v; render(true); },
    'scourse': function (v) { ui.scourse = v; ui.spage = 0; render(true); },
    'hcourse': function (v) { ui.hcourse = v; ui.hpage = 0; render(true); },
    'stype': function (v) { ui.stype = v; ui.spage = 0; render(true); },
    'sdone': function () { ui.sdone = !ui.sdone; ui.spage = 0; render(true); },
    'spage': function (v) { ui.spage = Math.max(0, Number(v)); render(true); },
    'hpage': function (v) { ui.hpage = Math.max(0, Number(v)); render(); },
    'clear-history': function () {
      ask(t(QL.community.signedIn() ? 'history.cloudClearConfirm' : 'history.clearConfirm')).then(function (yes) { if (yes) { QL.store.clearHistory(); render(); } });
    },
    'palette': pickPalette,
    'pal-filter': function (v, el) { ui.pal[el.getAttribute('data-key')] = v; render(true); },
    'pal-reset': function () { ui.pal = { g: 'all', h: 'all', s: 'all', d: 'all', q: '' }; render(true); },
    'copy': function (id) { return copyText($(id).textContent, id === 'bankPrompt'); },
    'lang': function (k) {
      QL.lang = k; QL.store.setPref('lang', k); QL.fonts.applyFor(k);
      shell(); render(true);
      if ($('sheet').open) settingsSheet();
    },
    'font': function (id) {
      var picked = QL.fonts.choose(QL.lang, id);
      doc.querySelectorAll('.fplan').forEach(function (card) {
        var on = card.dataset.arg === picked.id;
        card.classList.toggle('is-on', on);
        card.setAttribute('aria-pressed', String(on));
      });
      doc.querySelectorAll('[data-font-name]').forEach(function (el) { el.textContent = picked.name; });
    },
    'open-settings': settingsSheet,
    'open-help': helpSheet,
    'close-sheet': function () { $('sheet').close(); },
    'export': function () {
      var name = 'quiz-ledger-backup-' + new Date().toISOString().slice(0, 10) + '.json';
      saveFile(name, JSON.stringify(QL.store.exportAll(), null, 1)).then(function (ok) { toast(t(ok ? 'set.exported' : 'set.exportFail'), !ok); });
    },
    'copy-backup': function () { copyText(JSON.stringify(QL.store.exportAll())); },
    'import-file': function () { $('importFile').click(); },
    'import-paste': function () { importBackup($('backupText').value); },
    'clear-all': function () {
      ask(t(QL.community.signedIn() ? 'set.cloudClearConfirm' : 'set.clearConfirm')).then(function (yes) {
        if (!yes) return;
        QL.store.clearAll();
        QL.quiz.round = null; QL.quiz.summary = null;
        $('sheet').close();
        toast(t('set.cleared'));
        render();
      });
    }
  };
  QL.actions = actions;
  QL.courseIndex?.wire({actions:actions, go:go, startRound:startRound, toast:toast});
  if (QL.search && QL.search.enabled()) QL.search.wire(actions);
  else NAV = NAV.filter(function (n) { return n !== 'search'; });
  if (QL.rankings) {
    QL.rankings.wire(actions);
    actions['rank-open'] = function (id) { QL.rankings.open(id); };
  }
  QL.community.wire({actions:actions, go:go, ask:ask, toast:toast, route:route, meter:meter, saveFile:saveFile});

  /* ---------- events ---------- */

  function wireMobileMenu() {
    if (!root.matchMedia) return;
    var narrow = root.matchMedia('(max-width: 860px)'), nav = $('nav'), timer;
    function reveal() {
      if (!narrow.matches) return;
      root.clearTimeout(timer);
      nav.classList.remove('is-idle');
      timer = root.setTimeout(function () { nav.classList.add('is-idle'); }, 3000);
    }
    function resize() {
      root.clearTimeout(timer);
      nav.classList.remove('is-idle');
      reveal();
    }
    // Touch movement also works on a short page and at either scroll limit.
    for (const event of ['scroll','touchmove','hashchange','pageshow']) {
      root.addEventListener(event, reveal, {passive:true});
    }
    for (const event of ['scroll','focusin','pointerdown','pointerup','pointercancel']) {
      nav.addEventListener(event, reveal, {passive:true});
    }
    $('showNav').addEventListener('click', function () {
      reveal();
      var current = nav.querySelector('[aria-current]') || nav.querySelector('a');
      current?.focus({preventScroll:true});
      current?.scrollIntoView?.({block:'nearest',inline:'nearest'});
    });
    narrow.addEventListener?.('change', resize);
    reveal();
  }

  // Omni mounts other workspaces, such as research, inside this document. Their controls
  // reuse names like export, copy, prev and next, so the delegated practice handlers
  // ignore everything inside an element whose data-scope names another module.
  function foreign(node) {
    var scope = node && node.closest ? node.closest('[data-scope]') : null;
    return !!scope && scope.getAttribute('data-scope') !== 'quiz';
  }
  QL.foreignScope = foreign;

  function wire() {
    wireMobileMenu();
    doc.addEventListener('click', function (e) {
      var el = e.target.closest ? e.target.closest('[data-act]') : null;
      if (!el || el.disabled || foreign(el)) return;
      var fn = actions[el.getAttribute('data-act')];
      if (fn) fn(el.getAttribute('data-arg'), el, e);
    });

    doc.addEventListener('input', function (e) {
      var el = e.target;
      if (foreign(el)) return;
      if (el.hasAttribute('data-blank')) {
        editDraft(el);
      } else if (el.id === 'palSearch') {
        hidePeek();
        ui.pal.q = el.value;
        var list = QL.paletteList();
        $('palList').innerHTML = list.html;
        $('palCount').textContent = list.count;
      } else if (el.hasAttribute('data-note')) {
        var shown = $('noteView');
        if (shown) { shown.innerHTML = QL.md(el.value); shown.hidden = !el.value.trim(); }
        root.clearTimeout(noteTimer);
        noteTimer = root.setTimeout(function () { QL.store.setNote(el.getAttribute('data-note'), el.value); }, 250);
      }
    });

    doc.addEventListener('change', function (e) {
      var el = e.target;
      if (foreign(el)) return;
      if (el.hasAttribute('data-blank')) {
        editDraft(el);
      } else if (el.id === 'semSelect') {
        QL.community.selectSemester(el.value);
        ui.semester = el.value;
        QL.store.setPref('semester', ui.semester);
        render();
        QL.catalog.loadMany(QL.catalog.semester(ui.semester).courses.filter(function (c) { return !c.remote && !c.lazy; }).map(function (c) { return c.id; })).then(function () { render(true); });
      } else if (el.id === 'importFile' && el.files && el.files[0]) {
        var reader = new root.FileReader();
        reader.onload = function () { importBackup(String(reader.result)); };
        reader.readAsText(el.files[0]);
        el.value = '';
      } else if (el.hasAttribute && el.hasAttribute('data-note')) {
        root.clearTimeout(noteTimer);
        QL.store.setNote(el.getAttribute('data-note'), el.value);
      }
    });

    // Touch browsers can report a synthetic mouse crossing after a tap or scroll.
    var hover = root.matchMedia && root.matchMedia('(any-hover: hover)');
    var over = function (e) {
      var el = e.target.closest ? e.target.closest('[data-preview]') : null;
      if (!el || foreign(el) || (e.relatedTarget && el.contains(e.relatedTarget))) return;
      if (e.type === 'pointerover' && (e.pointerType === 'touch' || (hover && !hover.matches))) return;
      if (e.type === 'focusin' && !el.matches(':focus-visible')) return;
      showPeek(el);
    };
    var out = function (e) {
      var el = e.target.closest ? e.target.closest('[data-preview]') : null;
      if (el && !(e.relatedTarget && el.contains(e.relatedTarget))) hidePeek();
    };
    doc.addEventListener('pointerover', over);
    doc.addEventListener('focusin', over);
    doc.addEventListener('pointerout', out);
    doc.addEventListener('focusout', out);
    $('view').addEventListener('scroll', hidePeek, { passive: true });
    root.addEventListener('scroll', hidePeek, { passive: true });
    root.addEventListener('pagehide', hidePeek);

    doc.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') hidePeek();
      if (foreign(e.target)) return;
      var tag = e.target.tagName;
      if (e.key === 'Enter' && tag === 'TR' && e.target.hasAttribute('data-act')) { e.target.click(); return; }
      if (route() !== 'quiz' || !QL.quiz.round || doc.querySelector('.bank-index, dialog[open]') || e.ctrlKey || e.metaKey || e.altKey) return;
      var q = QL.quiz.current(), st = QL.quiz.state(q.key);
      if (tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (tag === 'INPUT') { if (e.key === 'Enter' && !st) { e.preventDefault(); submit(); } return; }
      if (e.key === 'ArrowLeft') { e.preventDefault(); actions.prev(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); actions.next(); }
      else if (e.key === 'Enter') {
        if (tag === 'BUTTON' || tag === 'A') return;          // the focused control handles it
        e.preventDefault();
        if (!st) submit(); else if (st.ok !== null) actions.next();
      } else if (!st) {
        var key = e.key.toLowerCase(), mode = QL.types.get(q.type).mode;
        if (mode === 'boolean') {
          if (key === 't' || key === '1') pick('T'); else if (key === 'f' || key === '2') pick('F');
        } else if (['single','multiple','ordering'].includes(mode) && key >= '1' && key <= '9' && q.options[Number(key) - 1]) pick(q.options[Number(key) - 1].label);
      }
    });

    root.addEventListener('hashchange', function () { ui.pick = null; render(); });
  }

  /* ---------- start ---------- */

  function fail(e) {
    $('viewTitle').textContent = t('err.catalog');
    $('viewSub').textContent = e && e.message ? e.message : '';
    $('view').innerHTML = '<div class="pad"><div class="banner"><p>' + h(t('err.catalogHint')) + '</p></div></div>';
  }

  function restorePractice(courseId) {
    // Homepage links select an installed bank for this visit, without applying
    // filters from some other course or writing over any saved setup or round.
    const entry = courseId && Object.hasOwn(QL.catalog.courses, courseId) && QL.catalog.courses[courseId];
    const linked = entry && !entry.remote && entry.bank;
    var sem = QL.store.pref('semester', '');
    ui.semester = linked ? entry.semester : (QL.catalog.semester(sem) ? sem : QL.catalog.defaultSemester);
    var saved = linked ? null : QL.store.pref('setup', null);
    if (saved) Object.keys(ui.setup).forEach(function (k) { if (k in saved) ui.setup[k] = saved[k]; });
    if (!ui.setup.units || typeof ui.setup.units !== 'object' || Array.isArray(ui.setup.units)) ui.setup.units = {};
    // A damaged saved setting falls back to "all" instead of stopping the page.
    ['types', 'tags', 'difficulty'].forEach(function (k) { if (ui.setup[k] != null && !Array.isArray(ui.setup[k])) ui.setup[k] = null; });
    // Task 20: difficulty 0 now stands for "unrated". Lists saved before it always
    // included unrated questions, so keep that meaning for them.
    if (Array.isArray(ui.setup.difficulty) && !(saved && saved.diff0)) ui.setup.difficulty.push(0);
    ui.setup.diff0 = true;
    var first = QL.catalog.semester(ui.semester).courses[0];
    var previous = linked ? [entry.id] : QL.store.pref('selected', null);
    if (!Array.isArray(previous)) previous = null;     // a damaged setting must not stop the catalogue
    ui.defaultChoice = !previous && !!first;
    ui.selected = (previous || (first ? [first.id] : [])).filter(function (id) { return QL.catalog.courses[id]; });
    render();
    var round = QL.store.round();
    // Online, only the selected courses and an unfinished round are downloaded; the rest wait until picked.
    var ids = QL.catalog.semester(ui.semester).courses.filter(function (c) { return !c.remote && !c.lazy; }).map(function (c) { return c.id; }).concat(ui.selected, round && Array.isArray(round.courses) ? round.courses : []);
    ids = ids.filter(function (id, i) { return ids.indexOf(id) === i && QL.catalog.courses[id]; });
    return QL.catalog.loadMany(ids);
  }

  function init() {
    const pages = !QL.omni && root.location.pathname?.endsWith('/practice.html');
    var wordmark = doc.querySelector('.spine__title');
    if (wordmark && wordmark.textContent === 'Quiz Ledger') {
      const title = 'Quiz <span>Ledger</span>';
      wordmark.innerHTML = pages ? '<a href="./">' + title + '</a>' : title;
    }
    QL.store.onPersistFail = function () { toast(t('store.unsaved'), true); };
    // Consume explicit language links once so a later UI choice survives reload.
    const url = root.location.search ? new URL(root.location.href) : null;
    const requested = url?.searchParams.get('lang');
    if (requested === 'en' || requested === 'zh') {
      QL.store.setPref('lang', requested);
      url.searchParams.delete('lang');
      root.history.replaceState(root.history.state, '', url.href);
    }
    QL.lang = QL.store.pref('lang', 'zh');
    if (!QL.langs[QL.lang]) QL.lang = 'zh';
    QL.fonts.applyFor(QL.lang);
    applyPalette(QL.currentPalette().id);
    shell();
    wire();
    $('viewTitle').textContent = t('nav.home');
    $('viewSub').textContent = t('ui.loading');
    const courseId = pages && url?.searchParams.get('course');
    QL.catalog.init().then(QL.community.init).then(() => restorePractice(courseId)).then(function () {
      QL.quiz.restore();
      if (QL.rankings) QL.rankings.start();
      ready = true;
      // The sign-in card is interactive while banks load. Keep its live inputs,
      // selection and any request in flight. Never copy credentials into state.
      var name = route(), form = $('accountForm');
      if (form && !QL.community.signedIn() &&
          (name === 'account' || name === 'activate') &&
          (name === 'activate') === (form.dataset.endpoint === 'activate')) {
        meter();
        QL.omni?.mounted?.(name);
      } else render();
      // Wait for the session, practice data and current round before opening a chart.
      if (name === 'home') QL.exams?.openLinkedBoard();
    }).catch(fail);
  }

  async function syncAdopted() {
    var prev = QL.quiz.round;
    var round = QL.store.round();
    if (round && Array.isArray(round.courses)) {
      var missing = round.courses.filter(function (id) { return QL.catalog.courses[id] && !QL.catalog.banks[id]; });
      if (missing.length) await QL.catalog.loadMany(missing);
    }
    if (round !== prev) {
      QL.quiz.restore();
      ui.pick = null;
      if (ready) render(true);
    } else if (ready) {
      if (route() === 'quiz' && prev) meter();
      else render(true);
    }
  }

  QL.app = { init: init, startRound: startRound, applyPalette: applyPalette, isReady: function () { return ready; }, refresh: function () { if (ready) render(); }, syncAdopted: syncAdopted };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init); else init();
})(window);
