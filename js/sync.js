/* Account-scoped, encrypted on the server. Practice and question templates each have an independent revision and queue.
 *
 * Practice changes travel as small operations (answer, note, round position,
 * clear history) with an id each; the server applies an id once, so a resend
 * after a dropped connection never counts twice. Importing a backup or
 * clearing everything still sends one full snapshot, guarded by the revision.
 *
 * Status shown to the learner: 已同步 / 同步中… / 待同步 (will retry by itself)
 * / 保存失败 (needs the learner: export, shrink, or choose which copy to keep).
 */
(function (QL) {
  'use strict';
  var MAX_BATCH = 200, ROUND_DELAY = 1500, MAX_TRIES = 8;
  QL.cloudPractice = function (request, uid, toast, tr) {
    var rev, baseRev = 0, queue = [], full = false, sending = null, blocked = false, failure = '', waiting = '';
    var ready = false, stopped = false, tries = 0, timer = null, roundTimer = null, known = {}, stale = false, counter = 0;
    // Earliest time the next request may go out after a 429. New edits never shorten Retry-After.
    var notBefore = 0;
    var cloudPending = [];
    var unrestored = false;    // a refused import is still on the page; the cloud copy is not
    var mustAdopt = false;     // server reported a whole-record replacement (clear/import) not yet adopted here
    var adoptRetry = false;    // retrying GET /api/practice to finish adopting a replacement
    var fullGen = 0;           // bumped by every whole-record replacement (import, clear)
    var seed = Math.random().toString(36).slice(2, 10);
    // withImport: the import (fullGen) whose templates are waiting; they are saved together with
    // its practice records in one request, all or nothing. restore: the page shows a refused
    // import's templates and the account's copy could not be read back yet; they are never sent
    // (fourth acceptance round, template-retry and refuse-template). edits counts template changes.
    const templates = { path: 'question-templates', dirty: false, failure: '', sending: null, withImport: -1, restore: false, edits: 0 };
    function loaded() { return ready && templates.revision !== undefined; }
    function importReady() { return loaded() && !unrestored && !templates.restore && !mustAdopt; }
    function pending() { return full || queue.length > 0; }
    function sameRound(a, b) {
      return !!a && !!b && typeof a === 'object' && typeof b === 'object' && Number.isSafeInteger(a.started) && a.started === b.started &&
        (typeof a.rid !== 'string' || typeof b.rid !== 'string' || a.rid === b.rid);
    }
    function mergeLocalRound(cur, remote) {
      if (!cur || !remote || !sameRound(cur, remote)) return;
      var curKey = Array.isArray(cur.items) ? cur.items[cur.index] : null;
      var ans = cur.answers || (cur.answers = {});
      Object.keys(remote.answers || {}).forEach(function (k) {
        var prev = ans[k], next = remote.answers[k];
        if (!prev && k === curKey) return;
        if (!prev || (prev.ok === null && !prev.versionChanged && (next.ok !== null || next.versionChanged))) ans[k] = next;
        if (cur.drafts) delete cur.drafts[k];
        if (cur.dm) delete cur.dm[k];
      });
      if (!remote.rk || typeof remote.rk !== 'object') return;
      var rk = cur.rk;
      if (!rk || typeof rk !== 'object') { cur.rk = remote.rk; return; }
      if (remote.rk.off || remote.rk.imported) {
        rk.off = true;
        if (remote.rk.imported) rk.imported = true;
        delete rk.q; delete rk.fp;
      }
      if (!rk.id && remote.rk.id) { rk.id = remote.rk.id; delete rk.it; }
      if (!rk.id && !rk.it && Array.isArray(remote.rk.it) && remote.rk.it.length) rk.it = remote.rk.it.slice();
      if (remote.rk.closed) rk.closed = true;
      rk.res = rk.res || {};
      Object.keys(remote.rk.res || {}).forEach(function (k) {
        var v = remote.rk.res[k];
        if ((v && v.s !== 'pending') || !rk.res[k]) rk.res[k] = v;
      });
      if (!rk.off) {
        rk.q = rk.q || {};
        Object.keys(remote.rk.q || {}).forEach(function (k) {
          if (rk.res[k] && rk.res[k].s !== 'pending') return;
          if (!(k in rk.q)) {
            rk.q[k] = remote.rk.q[k];
            if (remote.rk.fp && remote.rk.fp[k]) (rk.fp || (rk.fp = {}))[k] = remote.rk.fp[k];
          }
        });
        Object.keys(rk.q).forEach(function (k) {
          if (rk.res[k] && rk.res[k].s !== 'pending') { delete rk.q[k]; if (rk.fp) delete rk.fp[k]; }
        });
      }
    }
    function status() {
      if (!loaded()) return tr('尚未读完云端数据，请重试', 'Some cloud data is unavailable. Retry to load it.');
      if (templates.failure) return templates.failure;
      if (unrestored) return tr('未恢复：本页显示的是未被保存的导入内容，请点“同步 / 获取更新”读取云端记录', 'Not restored: this page shows an import that was not saved. Use Sync to load your cloud records.');
      if (mustAdopt) {
        if (blocked) return tr('同步冲突：', 'Sync conflict: ') + failure;
        if (waiting) return tr('待恢复 · ', 'Pending restore · ') + waiting;
        return tr('待恢复：正在读取云端最新记录', 'Pending restore: loading latest cloud records');
      }
      if (blocked) return tr('保存失败：', 'Not saved: ') + failure;
      if (waiting) return tr('待同步 · ', 'Waiting to sync · ') + waiting;
      return unsaved() ? tr('同步中…', 'Syncing…') : tr('已同步', 'Synced');
    }
    function paint() {
      var el = typeof document !== 'undefined' && document.getElementById('practiceStatus');
      if (el) el.textContent = status();
      if (QL.rankings && QL.rankings.paintPersonal && typeof document !== 'undefined') QL.rankings.paintPersonal();
    }
    function snapshot() {
      var d = QL.store.exportAll({ sync: true }).data;
      var snap = { stats: d.stats, history: d.history, notes: d.notes, daily: d.daily, round: d.round };
      snap.examDesk = d.prefs?.examDesk ?? {}; // Explicit reset, unlike legacy clients.
      if (Array.isArray(d.unscored) && d.unscored.length) snap.unscored = d.unscored;
      var pendingRanks = QL.rankings && QL.rankings.pendingList ? QL.rankings.pendingList() : [];
      if (pendingRanks.length) snap.rankPending = pendingRanks;
      // Answers this page had confirmed ("nonce key"): the account copy drops exactly those.
      var doneRanks = QL.rankings && QL.rankings.doneList ? QL.rankings.doneList() : [];
      if (doneRanks.length) snap.rankAck = doneRanks;
      return snap;
    }
    function nextId() { counter += 1; return seed + '-' + Date.now().toString(36) + '-' + counter.toString(36); }

    function journal(op) {
      if (stopped || !ready) return;
      if (op.type === 'replace') { full = true; fullGen++; queue = []; unrestored = false; mustAdopt = false; adoptRetry = false; schedule(0); return; }
      // While waiting to adopt a confirmed whole-record replacement (clear/import) from another
      // device, navigating on the superseded round must never queue or send its old drafts back
      // (sixth acceptance round, adopt-delay). Real new edits (notes, answers) still queue normally.
      if (mustAdopt && op.type === 'round') {
        if (!sending && !blocked && !timer) { adoptRetry = true; schedule(0); }
        paint();
        return;
      }
      op.id = nextId();
      op.t = Date.now();
      // The last actually-adopted revision this edit was composed on. Never advanced across an
      // un-adopted replacement, so stale pre-replacement edits are always judged against baseRev.
      op.base = baseRev;
      if (op.type === 'note') {
        // Coalesce typing into one op per note, but only while that op has never been
        // sent: once a request carried it, its id and text are frozen, because the server
        // may already have applied them even if the reply was lost. A later edit gets a new
        // id whose prev is the newest text this page has queued, so the chain stays intact.
        var prev = known[op.k] || '';
        for (var i = queue.length - 1; i >= 0; i--) {
          if (queue[i].type !== 'note' || queue[i].k !== op.k) continue;
          if (!queue[i].tried) { queue[i].text = op.text; queue[i].t = op.t; return schedule(0); }
          prev = queue[i].text;
          break;
        }
        op.prev = prev;
      }
      if (op.type === 'exam') {
        // A drag or a run of score edits only needs the last unsent basket.
        queue = queue.filter(o=>o.type!=='exam' || o.k!==op.k || o.tried);
      }
      if (op.type === 'rank-pending') {
        // Only the latest list matters; replace one that has not been sent yet.
        queue = queue.filter(function (o) { return o.type !== 'rank-pending' || o.tried; });
        queue.push(op);
        return schedule(0);
      }
      if (op.type === 'round') {
        queue = queue.filter(function (o) { return o.type !== 'round' || o.tried; });
        queue.push(op);
        // Position changes are frequent and cheap to lose; send them less often.
        if (!roundTimer) roundTimer = setTimeout(function () { roundTimer = null; schedule(0); }, ROUND_DELAY);
        paint();
        return;
      }
      queue.push(op);
      schedule(0);
    }
    function schedule(ms) {
      paint();
      if (!ready || blocked || stopped) return;
      ms = Math.max(ms, notBefore - Date.now());
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () { timer = null; start(true); }, ms);
    }
    // The server's Retry-After also holds for "Sync now", signing out and a reload of this tab.
    var waitKey = 'quiz-ledger.sync-wait.' + uid;
    function rememberWait() { try { window.sessionStorage.setItem(waitKey, String(notBefore)); } catch (e) { /* storage blocked */ } }
    try { notBefore = Math.max(notBefore, Number(window.sessionStorage.getItem(waitKey)) || 0); } catch (e) { /* storage blocked */ }
    function start(timed) {
      // Only the timer set by schedule() (already delayed past notBefore) may send early.
      if (!timed && Date.now() < notBefore) { if (pending() || mustAdopt || adoptRetry) schedule(0); return sending; }
      if (ready && !sending && (pending() || mustAdopt || adoptRetry) && !blocked && !stopped) {
        sending = Promise.resolve().then(drain).finally(function () { sending = null; paint(); });
      }
      return sending;
    }
    function body(op) {
      var copy = {};
      Object.keys(op).forEach(function (k) { if (k !== 'tried') copy[k] = op[k]; });
      return copy;
    }
    async function drain() {
      while (pending() && !blocked && !stopped) {
        var gen = -1;
        try {
          if (full) {
            gen = fullGen;
            // An import that brings templates saves them with its practice records in one request:
            // the account takes both or neither, so a refusal of either half replaces nothing.
            // If templates never finished loading or failed to read back after a refusal, refuse
            // instead of silently omitting them (fifth/sixth rounds, initial-failure, template-second).
            var wantsTemplates = templates.dirty && templates.withImport === gen;
            if (wantsTemplates && (templates.revision === undefined || templates.restore)) {
              throw Object.assign(Error(tr('尚未读完或恢复云端模板，无法保存含模板的备份，请先重试加载', 'Cloud templates have not been restored; cannot save an import with templates')), { status: 400, details: { part: 'templates' } });
            }
            var withTemplates = wantsTemplates && templates.revision !== undefined && !templates.restore;
            if (withTemplates) await templates.sending;
            var data = snapshot(), had = queue.length, request0 = { uid: uid, revision: rev, data: data }, edits = templates.edits;
            if (withTemplates) request0.templates = { revision: templates.revision, data: QL.store.pref('questionTemplates', []) };
            var saved = await request('practice', request0);
            rev = saved.revision;
            baseRev = saved.revision;
            // A service without combined saves (an older version) ignores the templates: they are
            // then sent on their own below, as before.
            if (withTemplates && typeof saved.templatesRevision === 'number') {
              templates.revision = saved.templatesRevision; templates.failure = '';
              if (edits === templates.edits) { templates.dirty = false; templates.withImport = -1; }
            }
            if (QL.rankings && QL.rankings.cloudFull) QL.rankings.cloudFull(!!saved.rankFull);
            // A newer replacement (for example "clear" while an import was being sent) still
            // has to go out: the learner's last confirmed action is what the account keeps.
            if (gen === fullGen) {
              full = false; queue.splice(0, had);
              // Edits made after the snapshot was taken were made on the replaced record.
              queue.forEach(function (op) { op.base = baseRev; });
            }
            known = Object.assign({}, data.notes);
            if (!full) sendTemplates();
          } else {
            var batch = queue.slice(0, MAX_BATCH);
            batch.forEach(function (op) { op.tried = true; });
            var reply = await request('practice/ops', { uid: uid, revision: rev, ops: batch.map(body) });
            rev = reply.revision;
            if (reply.replaced) { mustAdopt = true; stale = true; }
            if (!mustAdopt) baseRev = reply.revision;
            queue.splice(0, batch.length);
            batch.forEach(function (op) {
              var r = reply.results && reply.results[op.id];
              if (op.type === 'note') known[op.k] = op.text;
              // stale: the account refused a position made before a newer replacement or
              // finish; take the account's copy so this page shows what is kept.
              if (r === 'merged' || r === 'expired' || r === 'stale') stale = true;
              if (op.type === 'rank-pending' && QL.rankings && QL.rankings.cloudFull) QL.rankings.cloudFull(r === 'full');
            });
            if (reply.merged) stale = true;
          }
          tries = 0; failure = ''; waiting = ''; notBefore = 0;
        } catch (e) {
          if (stopped) return;
          // A whole-record replacement the service refused was already superseded by a newer
          // one the learner confirmed (for example "clear" while an import was being sent):
          // only the refused one is dropped; the newer one is sent next (third acceptance round, 13).
          if (gen >= 0 && gen !== fullGen && full && e.status >= 400 && e.status < 500 && e.status !== 409 && e.status !== 429) continue;
          // Ops that were sent keep their id and text; they are resent unchanged.
          handle(e);
          return;
        }
      }
      if ((stale || mustAdopt || adoptRetry) && !pending() && !stopped) await adopt(false, mustAdopt);
    }
    // Take the server copy after another device changed it, so this page shows the merged result.
    // Normal incremental sync never replaces an active independent round mid-practice (sixth round,
    // tworounds); only a confirmed whole-record replacement (clear/import) or discard replaces it.
    async function adopt(quiet, forceReplace) {
      stale = false;
      var replacing = !!(forceReplace || mustAdopt);
      try {
        var latest = await request('practice');
        if (pending() || stopped) { stale = true; if (replacing) mustAdopt = true; return false; }
        var wasReplaced = !!(replacing || (latest.replacedRev && latest.replacedRev > baseRev));
        rev = latest.revision;
        baseRev = latest.revision;
        mustAdopt = false;
        adoptRetry = false;
        tries = 0; failure = ''; waiting = ''; notBefore = 0;
        known = Object.assign({}, (latest.data && latest.data.notes) || {});
        cloudPending = (latest.data && latest.data.rankPending) || [];
        if (QL.rankings && QL.rankings.adoptPending) QL.rankings.adoptPending(cloudPending);
        var data = latest.data;
        var cur = QL.quiz && QL.quiz.round;
        if (!wasReplaced && cur && data) {
          if (data.round && sameRound(cur, data.round)) mergeLocalRound(cur, data.round);
          data = Object.assign({}, data, { round: cur });
        }
        QL.store.privateSession(data, changed, QL.store.pref('questionTemplates', []));
        // Align the active round in memory when replaced or newly adopted (fifth/sixth rounds).
        if (QL.app && QL.app.syncAdopted) await QL.app.syncAdopted();
        else {
          if (QL.quiz && QL.quiz.restore) QL.quiz.restore();
          if (QL.app && QL.app.refresh) QL.app.refresh();
        }
        paint();
        if (!quiet) toast(tr('已合并其他设备的更新', 'Merged updates from another device'));
        return true;
      } catch (e) {
        stale = true;
        if (replacing) {
          mustAdopt = true;
          if (!stopped && !quiet) {
            adoptRetry = true;
            var code = e.status || 0;
            if (!code || code >= 500) {
              tries += 1;
              if (tries > MAX_TRIES) {
                adoptRetry = false;
                block(e.message || tr('其他设备已更新，暂时无法读取最新记录', 'Another device replaced your records and the latest copy could not be loaded'));
              } else {
                var delay = Math.min(60000, 1000 * Math.pow(2, tries - 1));
                waiting = tr('其他设备已更新，' + Math.round(delay / 1000) + ' 秒后重试读取', 'Records replaced elsewhere; retrying read in ' + Math.round(delay / 1000) + ' s');
                schedule(delay);
              }
            } else if (code === 429) {
              var wait = Math.max(1, Number(e.retryAfter) || 30);
              notBefore = Date.now() + wait * 1000;
              rememberWait();
              waiting = tr('请求过多，' + wait + ' 秒后重试读取', 'Too many requests, retrying read in ' + wait + ' s');
              schedule(wait * 1000);
            } else {
              adoptRetry = false;
              block(e.message || tr('其他设备已更新，无法读取最新记录', 'Another device replaced your records and the latest copy could not be loaded'));
            }
          }
        }
        paint();
        return false;
      }
    }
    // Give up local changes the service refused (for example an import it cannot store)
    // and show the cloud copy again. Returns false when the cloud copy could not be read.
    async function discard() {
      full = false; queue = []; blocked = false; failure = ''; waiting = ''; tries = 0;
      if (timer) { clearTimeout(timer); timer = null; }
      await sending;
      // Until the cloud copy is back on the page, say so: the page still shows the refused
      // content, which is neither saved nor the account's record (acceptance 13).
      unrestored = true;
      var ok = await adopt(true, true);
      if (!ok) mustAdopt = false;
      // Templates replaced by the refused import come back from the cloud copy as well. Until
      // they do, they stay quarantined: shown on this page, never sent.
      if (!await restoreTemplates()) ok = false;
      if (ok) unrestored = false;
      paint();
      return ok;
    }
    function handle(e) {
      var code = e.status || 0;
      if (!code || code >= 500) {
        // Offline, timeout or a temporary server problem: bounded exponential backoff.
        tries += 1;
        if (tries > MAX_TRIES) { block(e.message || tr('网络不可用', 'Network unavailable')); return; }
        var delay = Math.min(60000, 1000 * Math.pow(2, tries - 1));
        waiting = tr(Math.round(delay / 1000) + ' 秒后自动重试', 'retrying in ' + Math.round(delay / 1000) + ' s');
        schedule(delay);
        return;
      }
      if (code === 429) {
        var wait = Math.max(1, Number(e.retryAfter) || 30);
        notBefore = Date.now() + wait * 1000;
        rememberWait();
        waiting = tr('请求过多，' + wait + ' 秒后自动重试', 'Too many requests, retrying in ' + wait + ' s');
        schedule(wait * 1000);
        return;
      }
      if (code === 413) { block(tr('记录过大，请导出备份或清理历史后再同步', 'Too large. Export a backup or clear history, then sync') + (e.message && e.details && e.details.part === 'templates' ? ' · ' + e.message : '')); return; }
      if (code === 409) { block(tr('其他设备已更新。可先导出本页备份，再选择保留哪一份', 'Another device saved first. Export this page, then choose which copy to keep')); return; }
      block(e.message);
    }
    function block(message) {
      blocked = true; waiting = ''; failure = message;
      toast(failure + tr(' · 请到个人主页处理', ' · Open My account'), true);
      paint();
    }
    // After a refused import: put the account's templates back on the page. Returns false while
    // that is not done; the page then keeps the refused templates quarantined (never sent).
    async function restoreTemplates(library) {
      await templates.sending;
      if (!(templates.dirty && (templates.withImport >= 0 || templates.restore))) return true;
      try {
        if (!library) library = await request(templates.path);
        QL.store.replaceTemplates(library.data || []);
        templates.revision = library.revision;
        templates.dirty = false; templates.failure = ''; templates.restore = false; templates.withImport = -1;
        return true;
      } catch (e) {
        templates.restore = true;
        return false;
      }
    }
    async function drainTemplates() {
      while (templates.dirty && !templates.failure && !templates.restore && !stopped) {
        templates.dirty = false;
        try {
          const saved = await request(templates.path, { uid, revision: templates.revision, data: QL.store.pref('questionTemplates', []) });
          templates.revision = saved.revision;
        } catch (error) {
          if (stopped) return;
          templates.dirty = true;
          templates.failure = tr('题目模板 · ', 'Question templates · ') + error.message;
          toast(templates.failure + tr(' · 请到个人主页处理', ' · Open My account'), true);
        }
      }
    }
    function sendTemplates() {
      // While a whole-record replacement (an import) is waiting, its templates wait too: both are
      // saved in one request, or the refused import is undone with the cloud templates (third
      // acceptance round, 13; fourth round, refuse-template). Quarantined templates never go out.
      if (full || templates.restore) return templates.sending;
      if (templates.dirty && !templates.sending && !templates.failure && templates.revision !== undefined) {
        templates.sending = Promise.resolve().then(drainTemplates).finally(() => {
          templates.sending = null;
          paint();
        });
      }
      return templates.sending;
    }
    async function flush() {
      if (timer) { clearTimeout(timer); timer = null; }
      if (roundTimer) { clearTimeout(roundTimer); roundTimer = null; }
      await start();
      await sendTemplates();
      return loaded() && !blocked && !unsaved();
    }
    function changed(key) {
      if (stopped) return;
      if (key === 'questionTemplates') {
        templates.dirty = true; templates.edits++;
        // Templates that come with an import wait for it and are saved with it (see drain).
        templates.withImport = full ? fullGen : -1;
        if (templates.revision === undefined) toast(status(), true);
        sendTemplates();
      } else if (!ready) {
        // Keep unsaved edits if only the initial practice read failed.
        full = true;
        toast(status(), true);
      }
      paint();
    }
    async function begin() {
      QL.store.journal = null;
      QL.store.privateSession(null, changed);
      const [practice, library] = await Promise.allSettled([request('practice'), request(templates.path)]);
      if (stopped) return;
      if (library.status === 'fulfilled') templates.revision = library.value.revision;
      QL.store.privateSession(practice.value?.data, changed, library.value?.data);
      if (practice.status === 'rejected') throw practice.reason;
      rev = practice.value.revision;
      baseRev = rev;
      known = Object.assign({}, practice.value.data?.notes || {});
      cloudPending = practice.value.data?.rankPending || [];
      QL.store.journal = journal;
      ready = true;
      if (QL.rankings && QL.rankings.adoptPending) QL.rankings.adoptPending(cloudPending);
      if (library.status === 'rejected') throw library.reason;
    }
    function unsaved() { return !!(pending() || sending || templates.dirty || templates.sending); }
    async function retry(ask) {
      await Promise.all([sending, templates.sending]);
      const [latest, library] = await Promise.all([request('practice'), request(templates.path)]);
      if (stopped) return;
      // A refused import's templates are never sent: they are replaced by the account's copy read just now.
      if (templates.restore && !full) {
        if (!await restoreTemplates(library)) { paint(); toast(status(), true); return; }
      } else if (library.revision !== templates.revision) {
        if (templates.dirty && !await ask(tr('云端模板有更新。确定用本页全部模板覆盖云端？取消后可先导出模板。', 'Replace newer cloud templates with this page’s templates? Cancel to export first.'))) return;
        if (!templates.dirty) QL.store.replaceTemplates(library.data || []);
        templates.revision = library.revision;
      }
      templates.failure = '';
      if ((unrestored || mustAdopt) && !full && !pending()) {
        var restored = await adopt(false, true);
        unrestored = !restored;
        paint();
        if (unrestored || mustAdopt) return;
      }
      if (latest.revision !== rev) {
        if (full && !await ask(tr('云端有新进度。确定用本页全部记录覆盖云端？取消后可先导出备份，刷新读取云端。', 'Overwrite newer cloud progress with this page? Cancel to export first, then reload.'))) return;
        if (full) { rev = latest.revision; baseRev = latest.revision; }
        else if (!pending()) await adopt(false, !!(latest.replacedRev && latest.replacedRev > baseRev));
      }
      QL.store.journal = journal;
      ready = true;
      blocked = false; failure = ''; tries = 0;
      if (await flush()) toast(tr('已同步', 'Synced'));
    }
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('online', function () {
        if (ready && !stopped) {
          if (blocked && tries) blocked = false;
          tries = 0;
          if (mustAdopt) adoptRetry = true;
          schedule(0);
        }
      });
      window.addEventListener('beforeunload', function (event) {
        if (!stopped && unsaved()) { event.preventDefault(); event.returnValue = ''; }
      });
    }
    async function ensureLoaded() {
      if (importReady()) return true;
      if (stopped) return false;
      await Promise.all([sending, templates.sending]);
      if (stopped) return false;
      try {
        var recovering = !!(unrestored || templates.restore || mustAdopt);
        if (!ready || unrestored || mustAdopt) {
          if (pending()) return false;
          var p = await request('practice');
          if (stopped) return false;
          rev = p.revision;
          baseRev = p.revision;
          known = Object.assign({}, p.data?.notes || {});
          cloudPending = p.data?.rankPending || [];
          QL.store.privateSession(p.data, changed, templates.revision !== undefined ? QL.store.pref('questionTemplates', []) : undefined);
          QL.store.journal = journal;
          ready = true;
          stale = false;
          mustAdopt = false;
          adoptRetry = false;
          if (QL.rankings && QL.rankings.adoptPending) QL.rankings.adoptPending(cloudPending);
          if (QL.app && QL.app.syncAdopted) await QL.app.syncAdopted();
        }
        if (templates.revision === undefined || templates.restore || recovering) {
          var lib = await request(templates.path);
          if (stopped) return false;
          templates.revision = lib.revision;
          if (!templates.dirty || templates.restore || recovering) {
            QL.store.replaceTemplates(lib.data || []);
            templates.dirty = false;
            templates.failure = '';
            templates.restore = false;
            templates.withImport = -1;
          }
        }
        if (ready && !templates.restore && !mustAdopt) unrestored = false;
        paint();
        return importReady();
      } catch (e) {
        paint();
        return false;
      }
    }
    return {
      start: begin, flush: flush, retry: retry, unsaved: unsaved, status: status, discard: discard,
      ensureLoaded: ensureLoaded,
      rankPending: function () { return cloudPending; },
      blocked: function () { return blocked; },
      ready: importReady,
      stop: function () { stopped = true; if (QL.store.journal === journal) { QL.store.journal = null; QL.store.privateSession(null); } if (timer) clearTimeout(timer); if (roundTimer) clearTimeout(roundTimer); }
    };
  };
})(window.QL);
