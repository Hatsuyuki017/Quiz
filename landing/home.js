(() => {
  'use strict';

  // Register the same local artwork as the Quiz picker before ornaments.js builds its crests.
  let iconSeq = 0;
  const paletteArt = {
    'guns-n-roses': 'gnr', 'aladdin-sane': 'aladdin-sane', 'unknown-pleasures': 'unknown-pleasures',
    'cyberpunk-edgerunners': 'cyberpunk-edgerunners', 'kanagawa': 'kanagawa',
    'attack-on-titan': 'attack-on-titan', 'ghost-of-tsushima': 'ghost-of-tsushima', 'slam-dunk': 'slam-dunk'
  };
  /* Library icons that carry ids (masks) are written with '~' in front of each id; every drawing gets its own prefix. */
  QL.icon = function (p) {
    if (paletteArt[p.id]) return '<span class="ico ico--art ico--' + paletteArt[p.id] + '" aria-hidden="true"></span>';
    const body = p.icon.indexOf('~') < 0 ? p.icon : p.icon.replace(/~/g, 'i' + (++iconSeq) + '-');
    return '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + body + '</svg>';
  };

  // Forward existing Quiz links before the landing page paints, including
  // links that differ from the current page only by their fragment.
  const sections = new Set(['#top', '#try', '#charts', '#courses', '#review', '#sync', '#appearance']);
  function forwardPractice() {
    const params = new URLSearchParams(location.search);
    if ((location.hash && !sections.has(location.hash)) || ['issue','course','lang'].some(k => params.has(k))) {
      location.replace('practice.html' + location.search + location.hash);
      return true;
    }
  }
  if (forwardPractice()) return;
  window.addEventListener('hashchange', forwardPractice);

  const tr = QL.homeText;
  const en = QL.homeEnglish;
  const $ = id => document.getElementById(id);
  const make = (tag, text, className) => {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    return el;
  };
  const symbol = id => '<svg aria-hidden="true"><use href="#' + id + '"/></svg>';

  // Keep accent text readable on the brighter pages of the Quiz palette library.
  function luminance(hex) {
    return hex.slice(1).match(/../g).reduce((sum, part, i) => {
      const c = parseInt(part, 16) / 255;
      return sum + [0.2126, 0.7152, 0.0722][i] * (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
    }, .05);
  }
  function colors(node, p) {
    const bg = luminance(p.bg);
    function readable(c) {
      const fg = luminance(c);
      return Math.max(fg / bg, bg / fg) >= 4.5;
    }
    const accents = p.cats.filter(readable);
    const ink = p.ink;
    const values = {paper:p.bg, ink, gold:accents[0] || ink, coral:accents[1] || ink,
      orange:p.cats[1], mint:p.cats[2]};
    if (node === document.documentElement) {
      node.dataset.scheme = p.dark ? 'dark' : 'light';
      document.querySelector('meta[name="theme-color"]').content = p.bg;
    } else {
      p.cats.forEach((c,i) => node.style.setProperty('--p-' + 'abcde'[i], c));
      node.style.setProperty('--p-bg', p.bg);
      node.style.setProperty('--p-ink', p.ink);
    }
    for (const [key, value] of Object.entries(values)) node.style.setProperty('--' + key, value);
  }
  colors(document.documentElement, QL.currentPalette());

  function effects() {
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const fine = matchMedia('(pointer: fine)');
    const pick = $('heroPick');
    const target = pick.querySelector('.pick-sizer').textContent;
    const text = $('pickText');
    const halo = document.querySelector('.cursor-glow');
    const word = document.querySelector('.hero-who');

    // Match Omni's reveal, natural keystroke cadence and four-corner snap.
    // A single timer also makes replay interruptible without shifting the line.
    let timer;
    function schedule() {
      timer = setTimeout(() => {
        if (pick.matches(':hover') || word.classList.contains('is-highlighted')) schedule();
        else type();
      }, 6800);
    }
    function frame(selected) {
      pick.classList.toggle('is-typing', !selected);
      pick.classList.toggle('is-selected', selected);
    }
    function type() {
      if (motion.matches || document.hidden) return;
      clearTimeout(timer);
      frame(false);
      const letters = [...target];
      let i = 0;
      text.textContent = '';
      function step() {
        if (i === letters.length) {
          frame(true);
          schedule();
          return;
        }
        text.textContent += letters[i++];
        timer = setTimeout(step, i === letters.length ? 260 : 125 + (i % 2) * 35);
      }
      timer = setTimeout(step, 410);
    }
    function hide() { halo.classList.remove('visible'); }
    function reset() {
      clearTimeout(timer);
      text.textContent = target;
      frame(true);
      hide();
      if (!motion.matches && !document.hidden) timer = setTimeout(type, 900);
    }
    pick.addEventListener('click', type);
    motion.addEventListener('change', reset);
    document.addEventListener('visibilitychange', reset);
    reset();

    // The fixed glow sits behind the page. Opaque cards have their own
    // radial highlight in local coordinates, including newly filtered courses.
    document.addEventListener('pointermove', e => {
      if (motion.matches || !fine.matches || e.pointerType === 'touch') return hide();
      halo.style.transform = 'translate3d(' + e.clientX + 'px,' + e.clientY + 'px,0)';
      halo.classList.add('visible');
      const card = e.target.closest('.spotlight-card');
      if (card) {
        const r = card.getBoundingClientRect();
        card.style.setProperty('--mx', (e.clientX - r.left) + 'px');
        card.style.setProperty('--my', (e.clientY - r.top) + 'px');
      }
    }, {passive:true});
    document.documentElement.addEventListener('pointerleave', hide);
    window.addEventListener('blur', hide);
  }

  function navigation() {
    const burger = document.querySelector('.burger');
    const nav = $('navigation');
    const menu = $('themes');
    const features = $('features');
    features.ontoggle = () => { if (features.open) menu.open = false; };
    function expand(open) {
      nav.classList.toggle('visible', open);
      burger.setAttribute('aria-expanded', String(open));
      burger.innerHTML = symbol(open ? 'close' : 'menu');
      if (open) menu.open = false;
      features.open = open;
    }
    burger.onclick = () => expand(!nav.classList.contains('visible'));
    document.addEventListener('click', event => {
      if (!menu.contains(event.target) && !event.target.closest('#allThemes')) menu.open = false;
      const follow = event.target.closest('a');
      if (!event.composedPath().includes(burger) && (!nav.contains(event.target) || follow)) {
        if (nav.classList.contains('visible')) expand(false);
        features.open = false;
      }
    });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      if (menu.open) {
        menu.open = false;
        menu.querySelector('summary').focus();
      } else if (features.open && !nav.classList.contains('visible')) {
        features.open = false;
        features.querySelector('summary').focus();
      } else if (nav.classList.contains('visible')) {
        expand(false);
        burger.focus();
      }
    });
    menu.ontoggle = () => {
      if (menu.open) expand(false);
    };
  }

  function themes() {
    const menu = $('themes');
    const filter = $('themeSearch');
    const list = $('themeList');
    const wall = $('swatches');
    const options = QL.PALETTES;
    const selected = QL.currentPalette();
    $('themeCount').textContent = options.length + (en ? ' palettes' : ' 套');
    const mark = p => {
      $('themeName').textContent = en ? p.n : p.z;
      document.querySelectorAll('.palette-divider .palette-rule').forEach(rule => {
        rule.innerHTML = ornament(p);
      });
      document.querySelectorAll('[data-theme]').forEach(button => {
        button.setAttribute('aria-pressed', String(button.dataset.theme === p.id));
      });
    };
    function ornament(p) {
      return p.id === 'guns-n-roses' ? '<span class="gnr-rose"></span>' : QL.paletteRule(p);
    }
    function option(p, cover) {
      const button = make('button');
      button.dataset.theme = p.id;
      colors(button, p);
      const dots = make('span', undefined, 'dots');
      for (const c of p.cats.slice(0, cover ? 5 : 3)) {
        const dot = make('i');
        dot.style.background = c;
        dots.append(dot);
      }
      if (cover) {
        button.className = 'spotlight-card';
        const rule = make('span', undefined, 'palette-rule');
        rule.setAttribute('aria-hidden', 'true');
        rule.innerHTML = ornament(p);
        button.append(rule, dots, make('strong', en ? p.n : p.z));
      } else {
        button.insertAdjacentHTML('afterbegin', QL.icon(p));
        button.append(make('span', en ? p.n : p.z), dots);
      }
      button.insertAdjacentHTML('beforeend', symbol('tick'));
      button.onclick = () => {
        QL.paintPalette(p);
        QL.store.setPref('palette', p.id);
        colors(document.documentElement, p);
        mark(p);
        if (menu.open) menu.querySelector('summary').focus({preventScroll:true});
        menu.open = false;
      };
      return button;
    }
    for (const p of options) list.append(option(p, false));
    for (const p of options.filter(QL.isDeluxe)) wall.append(option(p, true));
    const all = make('button');
    all.id = 'allThemes';
    all.innerHTML = symbol('layers') + '<strong>' + (en ? 'All ' + options.length + ' palettes' : '全部 ' + options.length + ' 套配色') + '</strong>';
    // The browser queues toggle. Reset and focus now so the first key isn't lost.
    function openThemes() {
      filter.value = '';
      filter.oninput();
      menu.open = true;
      if (matchMedia('(pointer: fine)').matches) filter.focus({preventScroll:true});
    }
    menu.querySelector('summary').addEventListener('click', event => {
      if (menu.open) return;
      event.preventDefault();
      openThemes();
    });
    all.onclick = openThemes;
    wall.append(all);
    mark(selected);
    const none = make('p', tr('没有找到这套配色'));
    list.after(none);
    filter.oninput = () => {
      const query = filter.value.trim().toLowerCase();
      options.forEach((p,i) => { list.children[i].hidden = !(p.z + p.n + p.id).toLowerCase().includes(query); });
      list.scrollTop = 0;
      none.hidden = !!list.querySelector('button:not([hidden])');
    };
    filter.onkeydown = event => {
      if (event.key === 'Enter' && !event.isComposing) list.querySelector('button:not([hidden])')?.click();
    };
    filter.oninput();
  }

  async function courses() {
    const catalog = $('catalog');
    const search = $('search');
    const more = $('more');
    const schools = $('schools');
    async function read(name) {
      const result = await fetch('banks/' + name + '.json', {cache:'no-cache'});
      if (!result.ok) throw Error(name);
      return result.json();
    }
    let data, summary;
    try {
      [data,summary] = await Promise.all([read('catalog'), read('summary')]);
    } catch {
      const link = make('a', tr('暂时无法载入课程目录，直接打开题库 ↗'), 'inline');
      link.href = 'practice.html';
      catalog.append(link);
      search.disabled = true;
      return;
    }
    const banks = data.semesters.flatMap(term => term.courses);
    const total = banks.reduce((n,c) => n + summary.courses[c.id].count, 0);
    $('bankFacts').textContent = banks.length + (en ? ' banks · ' : ' 个课程题库 · ') +
      total.toLocaleString('en-US') + (en ? ' questions' : ' 道题');
    const schoolName = school => en ? tr(school) : data.school_labels?.[school]?.zh || school;
    const titles = {'Stochastic Processes':'随机过程','Advanced Optimisation':'高级优化',
      'Computational Statistics':'计算统计学','Algorithm & Data Structure Analysis':'算法与数据结构分析',
      'Probability Statistics':'概率统计'};
    const termNames = en ? {spring:'Spring',autumn:'Autumn',s2:'S2',s1:'S1'} : {spring:'春季', summer:'夏季', autumn:'秋季', winter:'冬季', s2:'S2', s1:'S1'};
    const termName = term => term.replace(/-(\w+)$/, (_,part) => ' ' + (termNames[part] || part));
    const cover = ['∫','π','Σ','λ','∂','ƒ'];
    let school = '', expanded = false;
    const featured = ['statx303-2026s2','ouc-shufen2-2025spring','ouc-adsa-midterm-2025autumn',
                      'ao-2026s2','ouc-gaodai1-midterm-2024autumn','stat3006-2026s2'];
    const order = c => featured.includes(c.id) ? featured.indexOf(c.id) : featured.length;
    banks.sort((a,b) => order(a) - order(b));
    for (const value of ['', ...new Set(banks.map(c => c.school))]) {
      const button = make('button', schoolName(value) || tr('全部'));
      button.dataset.school = value;
      button.onclick = () => { school = value; expanded = false; show(); };
      schools.append(button);
    }
    function show() {
      for (const b of schools.children) b.setAttribute('aria-pressed', String(b.dataset.school === school));
      const words = search.value.trim().toLowerCase().split(/\s+/);
      const matches = banks.filter(c => {
        const haystack = [c.code, c.title, titles[c.title], tr(c.title), c.school, schoolName(c.school), c.term, termName(c.term)].join(' ').toLowerCase();
        return (!school || c.school === school) && words.every(w => haystack.includes(w));
      });
      catalog.replaceChildren();
      for (const c of matches.slice(0, expanded ? matches.length : 6)) {
        const link = make('a', undefined, 'course spotlight-card');
        link.href = 'practice.html?course=' + encodeURIComponent(c.id);
        const index = banks.indexOf(c) % cover.length;
        const coverArt = make('span', cover[index], 'cover cover-' + index);
        coverArt.setAttribute('aria-hidden','true');
        link.append(coverArt);
        const detail = make('div');
        detail.append(make('small', schoolName(c.school) + ' · ' + termName(c.term)),
                      make('strong', en ? tr(c.title) : titles[c.title] || c.title),
                      make('span', c.code + '  ·  ' + summary.courses[c.id].count + (en ? ' questions' : ' 题')));
        link.append(detail);
        link.insertAdjacentHTML('beforeend', symbol('external'));
        catalog.append(link);
      }
      if (!matches.length) {
        const clear = make('button',tr('没有找到相关课程，清除筛选'), 'inline');
        clear.onclick = () => { search.value = school = ''; show(); search.focus(); };
        catalog.append(clear);
      }
      more.hidden = matches.length <= 6;
      more.textContent = expanded ? tr('收起题库 ↑') : tr('展开全部题库 ↓');
      more.setAttribute('aria-expanded', String(expanded));
      $('results').textContent = (en ? 'Showing ' : '显示 ') + catalog.querySelectorAll('a').length + ' / ' + matches.length + (en ? ' banks' : ' 个题库');
    }
    more.onclick = () => {
      expanded = !expanded;
      show();
      if (!expanded) $('courses').scrollIntoView();
    };
    search.oninput = () => { expanded = false; show(); };
    show();
  }

  // A small, local illustration. The Pages test checks the excerpt against
  // the actual PDE chart so the homepage need not download the full bank.
  function chartDemo() {
    const past = [
      {id:'PDE-2022-B-S2-Q6', topic:'变系数方程的标准形', ref:'2022 B · #09', points:5, years:[2008,2010,2011,2016,2019,2021,2022]},
      {id:'PDE-2021-A-S2-Q6', topic:'含混合导数的方程化简', ref:'2021 A · #09', points:5, years:[2009,2011,2015,2016,2021]},
      {id:'PDE-2020-A-S2-Q1', topic:'右行波的初始条件', ref:'2020 A · #04', points:5, years:[2010,2014,2017,2019,2020]}
    ];
    // The difficulty sample shares one item with the past-paper chart.
    // Counts here are illustrative. No votes, selections or sessions leave this page.
    const hard = [
      {id:'PDE-2020-B-S4-Q1', topic:'调和函数的最大值原理', ref:'2020 B · #12', points:10, votes:11},
      {...past[2],votes:6},
      {id:'PDE-2017-B-S2-Q4', topic:'圆心处的调和函数值', ref:'2017 B · #07', points:5, votes:3}
    ];
    const cart = new Map();
    const list = $('chartRows');
    const tabs = document.querySelectorAll('[data-chart]');
    const add = $('basketAdd');
    const reset = $('basketReset');
    let rows = past;

    function tally() {
      const total = [...cart.values()].reduce((sum,q) => sum + q.points, 0);
      $('basketTotal').textContent = en
        ? cart.size + (cart.size === 1 ? ' question' : ' questions') + ' · ' + total + ' pts'
        : cart.size + ' 题 · ' + total + ' 分';
      for (const button of list.querySelectorAll('button')) {
        const selected = cart.has(button.dataset.question);
        button.setAttribute('aria-pressed', String(selected));
        button.innerHTML = symbol(selected ? 'tick' : 'plus');
        button.title = tr(selected ? '移出模拟组卷篮' : '加入模拟组卷篮');
      }
      reset.disabled = !cart.size;
      add.disabled = rows.every(q => cart.has(q.id));
      add.textContent = tr(add.disabled ? '已全部加入' : '全部加入');
    }
    function draw(chart) {
      const archived = chart === 'past';
      rows = archived ? past : hard;
      for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.chart === chart));
      $('chartLegend').replaceChildren(
        make('span',tr(archived ? '历年榜节选 · 30 套真题' : '难题榜示例 · 模拟人数')),
        make('span',archived ? '2007 — 2024' : tr('按标记人数排序'))
      );
      list.replaceChildren();
      rows.forEach((q,i) => {
        const row = make('li');
        const label = make('div',tr(q.topic),'chart-topic');
        label.append(make('small',q.ref + ' · ' + q.points + (en ? ' pts' : ' 分')));
        const metric = make('div', undefined, 'chart-metric');
        const bars = make('div',undefined,'chart-bars');
        bars.setAttribute('aria-hidden','true');
        const n = archived ? q.years.length : q.votes;
        const count = n + (archived ? (en ? ' papers' : ' 套卷') : (en ? ' marks' : ' 人标记'));
        for (let j=0; j<(archived ? 18 : hard[0].votes); j++) {
          const on = archived ? q.years.includes(2007+j) : j < n;
          bars.append(make('i',undefined,on ? 'lit' : ''));
        }
        metric.append(make('span',count),bars);
        if (archived) metric.title = q.years.join(', ');
        const toggle = make('button',undefined,'icon');
        toggle.type = 'button';
        toggle.dataset.question = q.id;
        toggle.setAttribute('aria-label',tr('模拟组卷篮') + ' · ' + tr(q.topic));
        toggle.onclick = () => {
          if (cart.has(q.id)) cart.delete(q.id);
          else cart.set(q.id,q);
          tally();
        };
        row.append(make('span',String(i+1).padStart(2,'0'),'chart-rank'),label,metric,toggle);
        list.append(row);
      });
      tally();
    }
    for (const tab of tabs) tab.onclick = () => draw(tab.dataset.chart);
    add.onclick = () => {
      for (const q of rows) cart.set(q.id,q);
      tally();
    };
    reset.onclick = () => { cart.clear(); tally(); };
    draw('past');
  }

  function review() {
    let answers;
    function render() {
      const a = answers.length, c = answers.filter(Boolean).length;
      const rate = (a-c) / a * 100;
      const wrong = QL.store.isWrong({a,c});
      $('membership').textContent = wrong ? tr('仍在错题集') : tr('已移出错题集');
      $('attempts').textContent = en ? a + ' attempts, ' + (a-c) + ' incorrect' : '作答 ' + a + ' 次，答错 ' + (a-c) + ' 次';
      $('errorRate').textContent = Number(rate.toFixed(1)) + '%';
      const gauge = document.querySelector('.gauge');
      gauge.style.setProperty('--rate',rate+'%');
      gauge.classList.toggle('clear',!wrong);
      $('history').replaceChildren();
      for (const correct of answers.slice(-8)) {
        const entry = make('span', undefined, correct ? 'hit' : 'miss');
        entry.innerHTML = symbol(correct ? 'tick' : 'close');
        $('history').append(entry);
      }
    }
    const reset = () => { answers = [false,true]; render(); };
    $('reset').onclick = reset;
    $('hit').onclick = () => { answers.push(true); render(); };
    $('miss').onclick = () => { answers.push(false); render(); };
    reset();
  }

  document.addEventListener('DOMContentLoaded', () => {
    navigation();
    themes();
    courses();
    chartDemo();
    review();
    effects();
  });
})();
