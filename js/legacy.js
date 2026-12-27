/* Pre-Ledger exports used bare question IDs. Resolve these only on explicit
 * legacy imports, before any existing account or local data is replaced. */
(function (root) {
  'use strict';
  const QL = root.QL;
  const tr = (zh,en) => QL.lang === 'zh' ? zh : en;

  async function migrate(old, select = choose) {
    const ids = new Set([...Object.keys(old.stats), ...Object.keys(old.notes || {}),
      ...old.history.filter(e => e && e.id).map(e => e.id)]);
    const entries = Object.values(QL.catalog.courses).filter(e => !e.remote && e.bank);
    const banks = await QL.catalog.loadMany(entries.map(e => e.id));
    if (!banks.length || banks.some(b => !b)) throw Error(tr('请先加载完整题库。','Load all built-in banks first.'));
    const resolved = new Map(), groups = new Map();
    for (const id of ids) {
      if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) throw Error(QL.t('set.badFile'));
      const found = banks.filter(bank => Object.hasOwn(bank.byId,id));
      if (found.length === 1) resolved.set(id, found[0].id);
      else {
        const choices = found.length ? found : banks;
        const key = choices.map(b => b.id).join(':');
        if (!groups.has(key)) groups.set(key, {choices,ids:[]});
        groups.get(key).ids.push(id);
      }
    }
    for (const {choices,ids} of groups.values()) {
      const selected = await select(ids, choices);
      if (!choices.some(b => b.id === selected)) return null;
      ids.forEach(id => resolved.set(id,selected));
    }
    return convert(old, resolved);
  }

  function choose(ids,banks) {
    const doc = root.document;
    const dialog = doc.createElement('dialog');
    dialog.className = 'sheet';
    dialog.innerHTML = '<form method="dialog"><div class="sheet__body"><label class="account-field">' +
      '<span></span><select required></select></label><p class="hint"></p></div>' +
      '<div class="sheet__foot"><button class="btn" type="button"></button>' +
      '<button class="btn btn--solid" value="confirm"></button></div></form>';
    dialog.querySelector('span').textContent = tr('无法唯一确定以下旧题号的题库，请选择归属。','Choose a bank for these unresolved legacy IDs.');
    dialog.querySelector('p').textContent = ids.join(', ');
    const select = dialog.querySelector('select');
    select.add(new root.Option('—',''));
    banks.forEach(b => select.add(new root.Option(b.title + ' (' + b.id + ')',b.id)));
    const [cancel,ok] = dialog.querySelectorAll('button');
    cancel.textContent = QL.t('ui.cancel');
    cancel.onclick = () => dialog.close();
    ok.textContent = QL.t('ui.confirm');
    return new Promise(resolve => {
      dialog.onclose = () => {
        dialog.remove();
        resolve(dialog.returnValue === 'confirm' ? select.value : null);
      };
      doc.body.append(dialog);
      dialog.showModal();
    });
  }

  var LEGACY_TYPE = { single: 'single_choice', multiple: 'multiple_choice', judge: 'true_false', '单选': 'single_choice', '多选': 'multiple_choice', '判断': 'true_false' };
  function legacyPick(p) { p = String(p).trim(); return p === '正确' ? 'T' : p === '错误' ? 'F' : p; }
  function legacyAnswer(a) {
    return String(a == null ? '' : a).split(/[、,，]/).map(legacyPick).filter(function (x) { return x && x !== '(未选)'; }).join(', ') || '—';
  }
  function convert(old, resolved) {
    function legacyKey(id) {
      if (!resolved.has(id)) throw Error('Unknown question ID');
      return resolved.get(id) + ':' + id;
    }
    var stats = {}, history = [], notes = {}, daily = {};
    Object.keys(old.stats || {}).forEach(function (id) {
      var o = old.stats[id] || {}, oc = Object.create(null);
      Object.keys(o.optionCounts || {}).forEach(function (k) {
        String(k).split(/[、,，]/).forEach(function (p) { p = legacyPick(p); if (p && p !== '(未选)') oc[p] = (oc[p] || 0) + (o.optionCounts[k] || 0); });
      });
      stats[legacyKey(id)] = { a: o.attempts || 0, c: o.correct || 0, oc: oc };
    });
    old.history.forEach(function (e) {
      if (!e || !e.id) return;
      var key = legacyKey(e.id), ty = QL.catalog.question(key)?.type || (Object.hasOwn(LEGACY_TYPE,e.type) ? LEGACY_TYPE[e.type] : 'single_choice');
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
    return { app: 'quiz-ledger', version: 1, data: { stats: stats, history: history, notes: notes, daily: daily, round: null, prefs: QL.store.exportAll().data.prefs } };
  }

  QL.legacy = {migrate};
})(globalThis);
