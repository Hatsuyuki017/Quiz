/* Font plans adapted from Stylish-Calendar and Homepage. css/fonts.css
 * provides the same local faces for the website and the offline preview.
 * Every plan pairs a Latin face with a Chinese face, including English UI
 * plans because the questions themselves can still be in Chinese. */
(function (root) {
  'use strict';
  var QL = root.QL = root.QL || {};
  // WenKai covers rare characters such as 勠 missing from the SC subsets.
  var song = "'Noto Serif SC', 'LXGW WenKai', 'Songti SC', SimSun, serif";
  var kai = "'LXGW WenKai', 'Kaiti SC', STKaiti, KaiTi, serif";
  var hei = "'Noto Sans SC', 'LXGW WenKai', 'PingFang SC', 'Microsoft YaHei', sans-serif";
  var brush = "'Ma Shan Zheng', " + kai;

  function family(id, name, note, title, text, chinese, code) {
    return {
      id: id, name: name, note: note,
      display: title ? "'" + title + "', " + chinese : chinese,
      body: text ? "'" + text + "', " + chinese : chinese,
      mono: "'" + (code || 'IBM Plex Mono') + "', ui-monospace, " + chinese
    };
  }
  var PLANS = {
    zh: [
      family('song', '宋体', '横细竖粗，配以西文衬线体，适合长篇阅读。', 'Fraunces', 'Spectral', song),
      family('kai', '楷体', '霞鹜文楷，起收有锋，字形舒展。', 'EB Garamond', 'EB Garamond', kai),
      family('hei', '黑体', '现代无衬线，笔画等粗，清晰醒目。', 'Work Sans', 'Work Sans', hei),
      family('brush', '书法', '马善政毛笔楷书，标题、题干和选项均保留笔锋。', null, null, brush)
    ],
    en: [
      family('ledger', 'Ledger', 'Fraunces and Spectral paired with Noto Serif SC.', 'Fraunces', 'Spectral', song),
      family('didone', 'Didone', 'Playfair Display and Lora paired with Ma Shan Zheng.', 'Playfair Display', 'Lora', brush),
      family('renaissance', 'Renaissance', 'EB Garamond paired with LXGW WenKai.', 'EB Garamond', 'EB Garamond', kai, 'Cutive Mono'),
      family('grotesque', 'Grotesque', 'Bricolage Grotesque and Work Sans paired with Noto Sans SC.', 'Bricolage Grotesque', 'Work Sans', hei)
    ]
  };
  var SPECIMEN = { en: 'Aa Bb Qq 123 题库', zh: '永和九年 Aa 123' };

  function plansFor(lang) { return PLANS[lang] || PLANS.zh; }
  function plan(lang, id) {
    var list = plansFor(lang);
    return list.find(function (p) { return p.id === id; }) || list[0];
  }
  function current(lang) {
    return plan(lang, (QL.store.pref('fonts', {}) || {})[lang]);
  }
  function apply(lang, id) {
    var p = plan(lang, id), style = root.document.documentElement.style;
    style.setProperty('--display', p.display);
    style.setProperty('--body', p.body);
    style.setProperty('--mono', p.mono);
    return p;
  }
  QL.fonts = {
    PLANS: PLANS,
    plansFor: plansFor,
    plan: plan,
    specimen: function (lang) { return SPECIMEN[lang] || SPECIMEN.zh; },
    current: current,
    apply: apply,
    applyFor: function (lang) { return apply(lang, current(lang).id); },
    choose: function (lang, id) {
      var saved = QL.store.pref('fonts', {}) || {}, choices = {};
      ['zh', 'en'].forEach(function (key) {
        if (saved[key]) choices[key] = plan(key, saved[key]).id;
      });
      choices[lang] = plan(lang, id).id;
      QL.store.setPref('fonts', choices);
      return apply(lang, choices[lang]);
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
