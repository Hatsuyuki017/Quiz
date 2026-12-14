/* Omni cloud workspace. Quiz Ledger supplies authentication, practice, appearance and navigation. */
(function (QL) {
  'use strict';
  const $=id=>document.getElementById(id), h=QL.esc;
  const tr=(zh,en)=>QL.lang==='en'?en:zh;
  const kinds=['calendar','blog','conference'];
  let identity,request,ask,generation=0,selection,homepage;
  const books=new Map();
  const labels={
    zh:{'app.tagline':'学习与记录','nav.experiments':'实验监控','nav.research':'科研','nav.overview':'总览','nav.profile':'个人主页','nav.calendar':'日历','nav.learning':'学习记录','nav.account':'我的账户','nav.practice':'练习','nav.customize':'自定义','nav.history':'练习记录'},
    en:{'app.tagline':'Study & reflection','nav.experiments':'Experiments','nav.research':'Research','nav.overview':'Overview','nav.profile':'Homepage','nav.calendar':'Calendar','nav.learning':'Learning log','nav.account':'My account','nav.practice':'Practice','nav.customize':'Customize','nav.quiz':'Answer'}
  };
  for (const lang of ['zh','en']) Object.assign(QL.langs[lang].dict,labels[lang]);

  const sections = {
    practice:['home','search','quiz','wrong','stats','history','rankings','contribute'],
    customize:['palette','fonts']
  };
  const sectionBars = new Map();
  function parentPage(page) {
    if (page==='experiments') return 'research';
    if (page==='profile' || page==='activate') return 'account';
    return Object.keys(sections).find(group=>sections[group].includes(page)) || page;
  }
  function installSections() {
    // The Quiz meter updates these two badges even on non-practice pages.
    // Create them before the first render and retain them when changing views.
    for (const [group,pages] of Object.entries(sections)) {
      const bar=document.createElement('nav');
      bar.className='om-sections';
      bar.dataset.section=group;
      bar.hidden=true;
      for (const page of pages) {
        if (page==='search' && !QL.search?.enabled()) continue;
        if (page==='rankings' && !QL.rankings) continue;
        const tab=document.createElement('a');
        tab.href='#'+page;
        tab.dataset.page=page;
        tab.append(document.createElement('span'));
        if (page==='quiz' || page==='wrong') {
          const count=document.createElement('span');
          count.className='om-count num';
          count.id='badge-'+page;
          tab.append(count);
        }
        bar.append(tab);
      }
      $('view').before(bar);
      sectionBars.set(group,bar);
    }
  }
  function selectSection(name) {
    const page=name==='detail' ? QL.ui.detail?.from || 'home' : name;
    const parent=parentPage(page);
    const nav=$('nav');
    for (const item of nav.children) {
      const active=item.dataset.view===parent;
      item.classList.toggle('is-on',active);
      if (!active) { item.removeAttribute('aria-current');continue; }
      item.setAttribute('aria-current','page');
      // Keep the current section visible on small screens without moving the page.
      if (nav.scrollWidth>nav.clientWidth) {
        const left=item.offsetLeft;
        if (left<nav.scrollLeft || left+item.offsetWidth>nav.scrollLeft+nav.clientWidth)
          nav.scrollLeft=left-(nav.clientWidth-item.offsetWidth)/2;
      }
    }
    for (const [group,bar] of sectionBars) {
      bar.hidden=group!==parent;
      if (bar.hidden) {
        bar.querySelector('[aria-current]')?.removeAttribute('aria-current');
        continue;
      }
      const title=QL.t('nav.'+group);
      bar.setAttribute('aria-label',title);
      if (name!=='detail') $('viewTitle').textContent=title;
      for (const tab of bar.children) {
        const key=tab.dataset.page;
        const label=QL.t('nav.'+key);
        if (tab.firstChild.textContent!==label) tab.firstChild.textContent=label;
        if (key===page) tab.setAttribute('aria-current','page');
        else tab.removeAttribute('aria-current');
      }
    }
    // The two appearance pages used to link to each other in the header.
    if (parent==='customize') $('viewRight').querySelector('a[href="#fonts"],a[href="#palette"]')?.remove();
  }

  // Both hosts replace #view on every route. Keep the bar next to it so focus,
// the active tab and the search field survive a switch, even on a slow load.
function createResearchNavigation(t, experimentsHref) {
  const sections = [
    ['overview', '科研总览', 'Overview'], ['library', '文献库', 'Library'], ['notes', '阅读笔记', 'Notes'],
    ['docs', 'Markdown 文档', 'Markdown'], ['ink', '手写笔记', 'Handwriting'], ['notebooks', 'Jupyter Notebook', 'Notebooks'],
    ['manage', '管理', 'Manage'], ['experiments', '实验监控', 'Experiments']
  ];
  let bar, owner, language;
  function build() {
    const nav = document.createElement('nav');
    nav.className = 'rs-subnav';
    nav.dataset.scope = 'research';  // the host's practice handlers ignore it (P0-2)
    nav.setAttribute('aria-label', t('科研', 'Research'));
    nav.innerHTML = `
      <span class="rs-subnav__title">${t('科研', 'Research')}</span>
      ${sections.map(([key, zh, en]) => `<a data-section="${key}" href="${key === 'experiments' ? experimentsHref : '#/research' + (key === 'overview' ? '' : '/' + key)}">${t(zh, en)}</a>`).join('')}
      <span class="spacer"></span>
      <form class="rs-global-search" role="search"><input type="search" name="q" placeholder="${t('搜索全部科研资料', 'Search all research')}" aria-label="${t('搜索全部科研资料', 'Search all research')}"></form>`;
    nav.querySelector('form').addEventListener('submit', event => {
      event.preventDefault();
      const q = event.target.elements.q.value.trim();
      if (q) location.hash = '#/research/search/' + encodeURIComponent(q);
    });
    document.getElementById('view').before(nav);
    return nav;
  }

  return (parts, uid) => {
    const [page, sub, id, project] = parts;
    const lang = t('zh', 'en');
    const visible = uid != null && (page === 'research' || page === 'experiments');
    if (!visible || owner !== uid || language !== lang) {
      bar?.remove();
      bar = null;
      if (!visible) return;
      owner = uid;
      language = lang;
    }
    bar ||= build();
    const section = page === 'experiments' ? page :
      ({paper:'library', note:'notes', doc:'docs', notebook:'notebooks', search:'overview'})[sub] || sub || 'overview';
    const ref = page !== 'research' ? '' : sub === 'library' && id === 'project' ? project :
      ['paper','doc','note','notebook','ink'].includes(sub) ? id : '';
    for (const tab of bar.querySelectorAll('a')) {
      if (tab.dataset.section === 'experiments') {
        const linked = ref && ref !== 'new';
        tab.href = experimentsHref + (linked ? '/' + encodeURIComponent(ref) : '');
        const title = linked ? t('关联实验', 'Linked runs') : t('实验监控', 'Experiments');
        if (tab.textContent !== title) tab.textContent = title;
      }
      if (tab.dataset.section === section) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    }
  };
}

  const researchNavigation=createResearchNavigation(tr,'#experiments');

  // Shared by the loopback research workspace and the Quiz-hosted dashboard.
// No run contents or credentials are persisted by the browser.
function mountExperiments(root, { t, request, overview, href, research, cloud = false, filterLink = '' }) {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
  const timestamp = ms => ms ? new Date(ms).toLocaleString(t('zh-CN', 'en-AU'),
    { dateStyle: 'medium', timeStyle: 'short' }) : '—';
  const fmt = n => Number.isFinite(n) ? String(+n.toPrecision(6)) : '—';
  const money = n => '¥' + n.toFixed(2);
  const messages = {
    invalid_viewer: t('只读令牌无效或已撤销。', 'Read-only token invalid or revoked.'),
    mirror_unavailable: t('暂时无法连接云端，请稍后重试。', 'Cloud unavailable. Try again later.'),
    device_limit: t('已达 32 台设备上限，请先撤销旧令牌。', '32 active tokens. Revoke an old token first.'),
    experiment_quota: t('实验存储已满，请清理旧记录。', 'Experiment storage is full. Remove old records.'),
    invalid_experiment: t('请核对输入的数据。', 'Check your input.')
  };
  const explain = err => Object.hasOwn(messages, err.message) ? messages[err.message] : err.message;
  const duration = seconds => {
    const s = Math.max(0, Math.round(seconds)), m = Math.floor(s / 60);
    if (m < 1) return s + t(' 秒', 's');
    return [m >= 60 && Math.floor(m / 60) + t(' 小时', 'h'), m % 60 && m % 60 + t(' 分钟', 'm')].filter(Boolean).join(' ');
  };
  const key = run => JSON.stringify([run.device, run.id]);
  const option = (id, label, selected) =>
    `<option value="${esc(id)}"${selected ? ' selected' : ''}>${esc(label)}</option>`;
  const choices = (items, value) => items.map(([id, title]) => option(id, title, id === value)).join('');
  const button = (action, label, cls = 'btn btn--sm', args = '') =>
    `<button type="button" data-ex="${action}" class="${cls}" ${args}>${label}</button>`;
  const states = {
    running: t('运行中', 'Running'), completed: t('已完成', 'Completed'), failed: t('失败', 'Failed'),
    cancelled: t('已取消', 'Cancelled'), ended: t('已结束 · 结果未知', 'Ended · outcome unknown'),
    offline: t('失联', 'Disconnected')
  };
  const kinds = { ssh: 'SSH', cloud: t('云 GPU', 'Cloud GPU'), local: t('本机', 'Local'),
    viewer: t('只读令牌', 'Read-only token') };
  const selected = new Set();
  let data, devices, runs, now, page = 'runs', expanded = '', metric = '';
  let project = '', device = '', status = '', linked = filterLink, refs = [], refsError = '';
  let disposed = false, epoch = 0, notifying = false, previous = new Set();
  const idleSince = new Map();
  root.innerHTML = `<div class="ex-shell">
    <div class="ex-error" role="alert"></div>
    <div class="ex-body"><p class="ex-meta">${t('正在读取实验…', 'Loading experiments…')}</p></div>
    <dialog aria-labelledby="ex-heading"></dialog></div>`;
  const shell = root.firstElementChild, body = shell.querySelector('.ex-body');
  const error = shell.querySelector('.ex-error'), modal = shell.querySelector('dialog');
  const online = d => !!d?.lastSeen && !d.revoked && now - d.lastSeen <= 90000;
  // A separate device heartbeat must not keep a crashed training process "running".
  const state = r => r.status === 'running' && (!online(devices.get(r.device)) ||
    now - r.updated > 90000) ? 'offline' : r.status;
  const eta = r => state(r) === 'running' && Number.isFinite(r.eta)
    ? r.updated + r.eta * 1000 : 0;
  const elapsed = r => duration(((state(r) === 'running' ? now : r.updated) - r.started) / 1000);
  const badge = (label, mode) => `<span class="pill pill--${mode}">${label}</span>`;
  const stateBadge = r => badge(states[state(r)], ['failed', 'offline'].includes(state(r)) ? 'bad' :
    state(r) === 'running' ? 'ok' : 'mid');

  function progress(r) {
    const known = Number.isFinite(r.step) && Number.isFinite(r.total) && r.total > 0;
    const pct = known ? Math.max(0, Math.min(100, r.step / r.total * 100)) : null;
    const value = known ? `${r.step} / ${r.total}` : Number.isFinite(r.step)
      ? `Step ${r.step}` : t('未上报进度', 'No progress data');
    const end = eta(r);
    return `<span class="ex-progress">
      <span class="ex-between"><span>${value}</span>${known ? '<b>' + fmt(pct) + '%</b>' : ''}</span>
      ${known ? `<progress max="100" value="${pct}" aria-label="${esc(r.name)}"></progress>` : ''}
      ${end > now ? `<span>${t('剩余 ', 'Left ')}${duration((end - now) / 1000)}</span>` : ''}</span>`;
  }

  function summary() {
    const active = runs.filter(r => state(r) === 'running').length;
    const issues = runs.filter(r => state(r) === 'offline' || state(r) === 'failed' ||
      (state(r) === 'running' && r.alerts?.length)).length;
    const rows = runs.slice(0, 3).map(r => `<a class="ex-line" href="${esc(href)}">
      <span><strong>${esc(r.name)}</strong><small>${esc(devices.get(r.device)?.name)} · ${elapsed(r)}</small></span>
      ${progress(r)}${stateBadge(r)}</a>`).join('');
    return `<section class="panel"><header class="panel__head">
      <h3 class="panel__title">${t('实验监控', 'Experiments')}</h3>
      <span class="ex-meta">${states.running} ${active} · ${t('需关注', 'Needs attention')} ${issues}</span>
      <a class="linkbtn" href="${esc(href)}">${t('查看全部', 'View all')} →</a></header>
      ${data.mirror === 'error' ? `<p class="ex-warn">${t('云端同步失败', 'Cloud sync failed')}</p>` : ''}
      ${rows || `<a href="${esc(href)}" class="ex-meta">${data.devices.length ?
        t('暂无实验，查看启动命令 →', 'No runs yet. View startup commands →') :
        t('连接第一台设备，开始记录实验 →', 'Connect your first device to track experiments →')}</a>`}
    </section>`;
  }

  function toolbar() {
    const warnings = data.devices.filter(d => deviceAlerts(d).length).length;
    const pages = [['runs', t('实验', 'Runs') + ' ' + runs.length],
      ['devices', t('设备', 'Devices') + (warnings ? ' · ' + warnings + ' !' : '')],
      ['compare', t('对比', 'Compare') + (selected.size ? ' ' + selected.size : '')]];
    return `<div class="ex-between"><div class="segmented">${pages.map(([id, name]) =>
      button(id, name, '', `aria-pressed="${page === id}"`)).join('')}</div>
      <div class="row"><span class="ex-meta">${t('每 20 秒更新', 'Updates every 20s')}</span>
      ${button('refresh', t('刷新', 'Refresh'))}
      ${'Notification' in window ? button('notify', notifying ? t('停止提醒', 'Mute') : t('本页通知', 'Notify me'),
        'btn btn--sm', `aria-pressed="${notifying}"`) : ''}
      ${button('create', t('＋ 添加设备', '＋ Add device'), 'btn btn--solid')}</div></div>`;
  }

  function setupGuide() {
    return `<div class="ex-stack"><p>${t('在实验机的 Python 环境中安装 Agent，登录时粘贴设备令牌。', 'Install the agent in the Python environment on your training machine. Paste the device token at login.')}</p>
      <p><a class="ex-ref" href="https://github.com/Hatsuyuki017/Omni/releases/tag/v1.1.1" target="_blank" rel="noopener noreferrer">${t('下载 Agent 和 Mac 小组件', 'Download the agent and Mac widget')} ↗</a></p>
      <pre>python3 -m pip install "https://github.com/Hatsuyuki017/Omni/releases/download/v1.1.1/omni_agent-0.1.0-py3-none-any.whl#sha256=2f289a8f81676e84855d3e02d7365266629087f648d9827826c67d433443310d"
omni login --url ${esc(location.origin)}
omni run --project Demo --name Baseline -- python train.py</pre>
      <p>${t('已有进程可用 omni ps 查找，再用 omni attach PID 跟踪。只有进程信息时，无法推算百分比。', 'Find existing processes with omni ps and track one with omni attach PID. Process data alone cannot measure progress.')}</p>
      <p>${t('在训练循环中记录进度和指标', 'Record steps and metrics in the training loop')}</p>
      <pre>import omni
for epoch in omni.track(range(100)):
    loss = train()
    omni.log(loss=loss)</pre>
      <p>${t('建议在实例上持续运行 omni monitor，定期上报设备状态并补传离线数据。', 'Keep omni monitor running on the instance for device heartbeats and offline retries.')}</p>
      ${!cloud ? `<p>${t('本机地址仅供这台电脑使用。远程机器请在云端绑定，再用只读令牌同步到此处。', 'Loopback addresses work on this computer only. Bind remote machines in the cloud, then sync them here with a read-only token.')}</p>` : ''}
    </div>`;
  }

  function runList() {
    if (!runs.length && !data.devices.length) return `<section class="panel ex-stack">
      <h3 class="panel__title">${t('开始记录第一个实验', 'Track your first experiment')}</h3>
      <p>${t('添加设备获得令牌，再用 Agent 启动训练或接入已有进程。', 'Add a device to get a token, then launch or attach to training with the agent.')}</p>
      ${!cloud ? mirror() : ''}${setupGuide()}</section>`;
    const matching = runs.filter(r => (!project || r.project === project) && (!device || r.device === device) &&
      (!linked || r.links?.includes(linked)));
    const visible = matching.filter(r => !status || state(r) === status);
    const filters = [['', t('全部', 'All')], ...Object.entries(states)].map(([id, label]) => {
      const count = matching.filter(r => !id || state(r) === id).length;
      if (!count && id && id !== status) return '';
      return button('filter', label + ' ' + count, '', `data-value="${id}" aria-pressed="${status === id}"`);
    }).join('');
    return `<section class="panel"><div class="panel__head">
      <div class="segmented">${filters}</div>
      <div class="row"><select data-filter="project" aria-label="${t('项目', 'Project')}">
        ${option('', t('所有项目', 'All projects'))}
        ${[...new Set(runs.map(r => r.project).filter(Boolean))].sort().map(p => option(p, p, p === project)).join('')}</select>
        <select data-filter="device" aria-label="${t('设备', 'Device')}">
          ${option('', t('所有设备', 'All devices'))}
          ${data.devices.filter(d => d.kind !== 'viewer').map(d => option(d.id, d.name, device === d.id)).join('')}</select>
      </div></div>
      ${linked ? `<p class="banner">${esc(refs.find(item => item.id === linked)?.title || linked)}
        ${button('clear-link', t('取消关联筛选', 'Clear link filter'))}</p>` : ''}
      ${visible.map(runRow).join('') || `<p class="ex-meta">${t('暂无符合条件的实验。', 'No matching experiments.')}</p>`}
      <div class="ex-between ex-footer"><span class="ex-meta">${t('勾选实验以对比指标', 'Select runs to compare metrics')}</span>
        ${selected.size ? button('compare', t('对比选中项', 'Compare selection') + ' (' + selected.size + ')') : ''}</div>
    </section>${!runs.length ? `<section class="panel">${setupGuide()}</section>` : ''}`;
  }

  function runRow(r) {
    const id = esc(key(r)), open = key(r) === expanded;
    return `<article class="ex-run" data-key="${id}">
      <div class="ex-summary"><input type="checkbox" data-ex-pick ${selected.has(key(r)) ? 'checked' : ''}
        aria-label="${t('对比', 'Compare')} ${esc(r.name)}">
      <button type="button" class="ex-line" data-ex="open" aria-expanded="${open}">
        <span><strong>${esc(r.name)}</strong><small>${esc([r.project, devices.get(r.device)?.name, elapsed(r)].filter(Boolean).join(' · '))}</small>
        ${!open && Object.keys(r.metrics || {}).length ? `<small>${Object.entries(r.metrics).slice(0, 3)
          .map(([k, v]) => esc(k) + ' ' + fmt(v)).join(' · ')}</small>` : ''}
        ${!open && r.alerts?.length ? `<small class="ex-warn">${esc(r.alerts[0])}</small>` : ''}</span>
        ${progress(r)}<span>${stateBadge(r)} <span aria-hidden="true">${open ? '−' : '+'}</span></span>
      </button></div>
      ${open ? detail(r) : ''}</article>`;
  }

  let fullRun;
  function detail(r) {
    const loaded = fullRun && key(fullRun) === key(r);
    const metrics = Object.entries(r.metrics || {});
    const end = eta(r);
    const facts = [[t('开始', 'Started'), timestamp(r.started)], [t('最近上报', 'Reported'), timestamp(r.updated)],
      ...(end > now ? [[t('预计结束', 'Expected finish'), timestamp(end)]] : []),
      ...(r.exitCode != null ? [[t('退出码', 'Exit code'), r.exitCode]] : []), ['Git', r.git || '—']];
    const links = refs.filter(item => r.links?.includes(item.id) && item.href?.startsWith('#'));
    return `<div class="ex-detail ex-stack">
      <div class="ex-facts">${facts.map(([k, v]) => `<span>${k}<b>${esc(v)}</b></span>`).join('')}</div>
      ${(r.alerts || []).map(a => `<p class="ex-warn">${esc(a)}</p>`).join('')}
      ${metrics.length ? `<div class="ex-facts">${metrics.map(([k, v]) =>
        `<span>${esc(k)}<b>${fmt(v)}</b></span>`).join('')}</div>` : ''}
      ${loaded ? `${chart(fullRun.history || [])}
        ${fullRun.command ? `<pre>${esc(fullRun.command)}</pre>` : ''}
        <div><h4>${t('最近日志', 'Recent output')}</h4>
        <pre class="ex-log" tabindex="0">${esc(fullRun.log || t('暂无输出', 'No output yet'))}</pre></div>`
        : `<span class="ex-meta">${t('正在获取日志和曲线…', 'Loading output and charts…')}</span>`}
      ${links.map(item => `<a class="ex-ref" href="${esc(item.href)}">${esc(item.title)} →</a>`).join('')}
      <div class="ex-between"><span>${research ? button('link', t('关联科研资料', 'Link research items')) : ''}</span>
        ${!r.remote ? button('remove', t('删除记录', 'Delete record'), 'btn btn--sm btn--danger') : ''}</div></div>`;
  }

  function chart(history) {
    const names = [...new Set(history.flatMap(p => Object.keys(p.metrics || {})))];
    if (!names.length) return '';
    if (!names.includes(metric)) metric = names[0];
    const points = history.filter(p => Number.isFinite(p.metrics?.[metric]) && Number.isFinite(p.step));
    if (!points.length) return '';
    const xs = points.map(p => p.step), ys = points.map(p => p.metrics[metric]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), low = Math.min(...ys), high = Math.max(...ys);
    const coords = points.map((p, i) => {
      const x = x0 === x1 ? 345 : 80 + 530 * (p.step - x0) / (x1 - x0);
      const y = high === low ? 80 : 143 - 126 * ((ys[i] - low) / (high - low));
      return [x, y];
    });
    return `<div><div class="ex-between"><h4>${t('指标曲线', 'Metric history')}</h4>
      <select data-filter="metric" aria-label="${t('指标', 'Metric')}">
        ${names.map(n => option(n, n, n === metric)).join('')}</select></div>
      <svg class="ex-plot" viewBox="0 0 620 174" role="img" aria-label="${esc(metric)} · ${fmt(low)} – ${fmt(high)}">
        <path d="M80 17H610M80 80H610M80 143H610" fill="none" stroke="var(--rule)"/>
        <text x="0" y="21">${fmt(high)}</text><text x="0" y="147">${fmt(low)}</text>
        <text x="80" y="168">Step ${fmt(x0)}</text>
        <text x="610" y="168" text-anchor="end">${fmt(x1)}</text>
        <polyline points="${coords.join(' ')}" fill="none" stroke="var(--accent)" stroke-width="2"/>
        ${coords.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="3" fill="var(--accent)">
          <title>Step ${fmt(xs[i])} · ${fmt(ys[i])}</title></circle>`).join('')}
      </svg></div>`;
  }

  function costs(d) {
    const active = !!d.billingStart && d.billingStart <= now && (!d.billingEnd || d.billingEnd > now);
    const until = Math.min(d.billingEnd || now, now);
    const cost = d.billingStart ? d.rate * Math.max(0, until - d.billingStart) / 3600000 : 0;
    const jobs = runs.filter(r => r.device === d.id && state(r) === 'running');
    // Concurrent jobs share a single clock on the instance. A missing ETA prevents
    // us from presenting an incomplete end-of-training estimate as the total.
    const end = jobs.length && jobs.every(r => eta(r) > now) ? Math.max(...jobs.map(eta)) : 0;
    const projected = active && end ? cost + d.rate * (Math.min(end, d.billingEnd || end) - now) / 3600000 : null;
    return { active, cost, projected };
  }

  function deviceAlerts(d) {
    const { active, cost, projected } = costs(d), warnings = [];
    if (d.budget && cost >= d.budget) warnings.push(t('费用已达预算', 'Budget reached'));
    else if (d.budget && projected > d.budget) warnings.push(t('预计超出预算', 'Likely over budget'));
    if (d.expires && d.expires - now < 3600000 && (!d.billingEnd || d.billingEnd > now))
      warnings.push(d.expires <= now ? t('已到期', 'Expired') : t('一小时内到期', 'Expires within an hour'));
    if (active && online(d) && !runs.some(r => r.device === d.id && state(r) === 'running'))
      warnings.push(t('计费中，未检测到运行中的实验', 'Billing continues with no tracked run active'));
    if (online(d) && d.gpu?.length && d.gpu.every(g => Number.isFinite(g.util) && g.util < 5)) {
      if (!idleSince.has(d.id)) idleSince.set(d.id, now);
      if (now - idleSince.get(d.id) >= 600000) warnings.push(t('GPU 已空闲 10 分钟', 'GPU idle for 10 min'));
    } else idleSince.delete(d.id);
    return warnings;
  }

  function notifications() {
    const events = new Map();
    for (const r of runs) {
      if (state(r) !== 'running') events.set(key(r) + state(r), [r.name, states[state(r)]]);
      for (const alert of r.alerts || []) events.set(key(r) + ':' + alert, [r.name, alert]);
    }
    for (const d of data.devices) {
      if (d.revoked || d.kind === 'viewer') continue;
      const warnings = deviceAlerts(d);
      if (d.lastSeen && !online(d)) warnings.push(t('设备失联', 'Device disconnected'));
      for (const msg of warnings) events.set(d.id + ':' + msg, [d.name, msg]);
    }
    if (notifying) {
      for (const [id, [name, message]] of events) {
        if (previous.has(id)) continue;
        try { new Notification('Omni · ' + name, { body: message, tag: id }); }
        catch { notifying = false; error.textContent = t('无法显示通知', 'Notifications unavailable'); break; }
      }
    }
    previous = new Set(events.keys());
  }

  function mirror() {
    const state = data.mirror === 'connected' ? t('已连接', 'Connected') :
      data.mirror === 'error' ? t('同步失败', 'Sync failed') : t('未连接', 'Not connected');
    return `<div class="ex-between"><div><strong>${t('云端实验', 'Cloud experiments')}</strong>
      <small>${state}${data.mirrorUpdated ? ' · ' + timestamp(data.mirrorUpdated) : ''}</small></div>
      <div class="row">${data.mirror ? button('disconnect', t('断开', 'Disconnect')) : ''}
      ${button('mirror', data.mirror ? t('更新只读令牌', 'Replace read-only token') : t('连接云端', 'Connect cloud'))}</div></div>`;
  }

  function deviceList() {
    const total = data.devices.reduce((sum, d) => sum + costs(d).cost, 0);
    return `${!cloud ? `<section class="panel">${mirror()}</section>` : ''}
      <section class="panel"><div class="panel__head">
        <h3 class="panel__title">${t('设备与算力', 'Devices & compute')}</h3>
        <span class="ex-meta">${t('按实例估算合计', 'Estimated across instances')} · ${money(total)}</span></div>
        ${data.devices.map(deviceRow).join('') || `<p class="ex-meta">${t('暂无设备', 'No devices yet')}</p>`}
      </section><section class="panel">${setupGuide()}</section>`;
  }

  function deviceRow(d) {
    const { cost, active, projected } = costs(d);
    const viewer = d.kind === 'viewer';
    const conn = d.revoked ? t('已撤销', 'Revoked') : viewer ? t('已启用', 'Enabled') :
      online(d) ? t('在线', 'Online') : d.lastSeen ? t('离线', 'Offline') : t('等待首次上报', 'Waiting for data');
    const usage = [['CPU', d.cpu], [t('内存', 'RAM'), d.ram]].filter(([,v]) => Number.isFinite(v));
    return `<article class="ex-device ex-stack" data-device="${esc(d.id)}">
      <div class="ex-between"><div><strong>${esc(d.name)}</strong> ${badge(conn, online(d) ? 'ok' : 'mid')}
        <small>${kinds[d.kind]}${d.remote ? ' · ' + t('云端只读', 'Cloud mirror') : ''}
        ${d.lastSeen ? ' · ' + timestamp(d.lastSeen) : ''}</small></div>
      <div class="row">${!d.remote && !viewer ? button('billing', t('计费设置', 'Billing')) : ''}
        ${!d.remote && !d.revoked ? button('revoke', t('撤销令牌', 'Revoke'), 'btn btn--danger btn--sm') : ''}</div></div>
      ${usage.length ? `<span class="ex-meta">${usage.map(([k, v]) => k + ' ' + fmt(v) + '%').join(' · ')}</span>` : ''}
      ${(d.gpu || []).map(g => `<div class="ex-between"><strong>${esc(g.name)}</strong><span class="ex-meta">
        ${Number.isFinite(g.util) ? fmt(g.util) + '% · ' : ''}${fmt(g.used)} / ${fmt(g.total)} MiB</span></div>`).join('')}
      ${d.billingStart ? `<div class="ex-facts">
        <span>${active ? t('计费中', 'Billing') : t('费用', 'Cost')}<b>${money(cost)}</b></span>
        <span>${t('每小时', 'Per hour')}<b>¥${fmt(d.rate)}</b></span>
        ${projected !== null ? `<span>${t('预计合计', 'Projected')}<b>${money(projected)}</b></span>` : ''}
        ${d.budget ? `<span>${t('预算', 'Budget')}<b>${money(d.budget)}</b></span>` : ''}
        <span>${t('开始', 'Start')}<b>${timestamp(d.billingStart)}</b></span>
        ${d.billingEnd ? `<span>${t('结束', 'Stop')}<b>${timestamp(d.billingEnd)}</b></span>` : ''}
        </div>` : ''}
      ${d.expires ? `<small>${t('到期', 'Expires')} · ${timestamp(d.expires)}</small>` : ''}
      ${deviceAlerts(d).map(a => `<p class="ex-warn">${a}</p>`).join('')}</article>`;
  }

  function comparisonRows() {
    const chosen = runs.filter(r => selected.has(key(r)));
    const names = [...new Set(chosen.flatMap(r => Object.keys(r.metrics || {})))].sort();
    return [
      [t('实验', 'Run'), t('项目', 'Project'), t('设备', 'Device'), t('状态', 'State'), t('时长', 'Duration'), ...names],
      ...chosen.map(r => [r.name, r.project, devices.get(r.device)?.name || '', states[state(r)], elapsed(r),
        ...names.map(k => fmt(r.metrics?.[k]))])
    ];
  }

  function compare() {
    const [header, ...rows] = comparisonRows();
    if (!rows.length) return `<section class="panel ex-stack"><p>
      ${t('请先在实验列表中勾选要对比的实验。', 'Select experiments from the run list first.')}</p>
      <div>${button('runs', t('选择实验', 'Select runs'))}</div></section>`;
    return `<section class="panel"><div class="panel__head">
      <h3 class="panel__title">${t('最新上报指标', 'Latest reported metrics')}</h3>
      <div class="row">${button('clear', t('清空选择', 'Clear selection'))}
      ${button('latex', t('导出 LaTeX', 'Export LaTeX'), 'btn btn--solid')}</div></div>
      <div class="ex-table" tabindex="0"><table><thead><tr>
        ${header.map(n => `<th scope="col">${esc(n)}</th>`).join('')}</tr></thead>
        <tbody>${rows.map(([name, ...cells]) => `<tr><th scope="row">${esc(name)}</th>
          ${cells.map(cell => `<td>${esc(cell)}</td>`).join('')}</tr>`).join('')}</tbody>
      </table></div></section>`;
  }

  function downloadTex() {
    const substitutions = { '\\': '\\textbackslash{}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}' };
    const protect = value => String(value ?? '').replace(/[\x00-\x1f\x7f]/g, ' ')
      .replace(/[\\{}$&#%_~^]/g, c => substitutions[c] || '\\' + c);
    const [header, ...rows] = comparisonRows();
    const line = row => row.map(protect).join(' & ') + ' \\\\';
    const text = ['% UTF-8', '\\begin{tabular}{llll' + 'r'.repeat(header.length - 4) + '}',
      '\\hline', line(header), '\\hline', ...rows.map(line), '\\hline', '\\end{tabular}', ''].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    a.download = 'omni-experiments.tex';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // Dialog contents are independent of the polling view so refreshes preserve drafts.
  function dialog(title, html, ok, submit) {
    modal.innerHTML = `<form class="ex-stack"><h3 id="ex-heading">${title}</h3>${html}
      <div class="ex-warn" role="alert"></div>
      <div class="row">${button('dismiss', ok ? t('取消', 'Cancel') : t('关闭', 'Close'), 'btn')}
      ${ok ? `<button class="btn btn--solid" type="submit">${ok}</button>` : ''}</div></form>`;
    const form = modal.querySelector('form');
    if (submit) form.onsubmit = async event => {
      event.preventDefault();
      if (form.hasAttribute('aria-busy')) return;
      form.setAttribute('aria-busy', 'true');
      form.querySelectorAll('button').forEach(b => { b.disabled = true; });
      try {
        const result = await request(submit(new FormData(form)));
        if (disposed) return;
        if (result?.token) {
          page = 'devices';
          dialog(t('保存令牌', 'Save your token'), `
            <p>${t('令牌只显示一次。请妥善保管，勿粘贴到命令行参数或训练日志。', 'Shown once. Keep this token private and out of command arguments and training logs.')}</p>
            <code class="ex-token">${esc(result.token)}</code><div>${button('copy', t('复制令牌', 'Copy token'))}</div>
            ${new FormData(form).get('kind') === 'viewer'
              ? t('在本机 Omni 的设备页选择「连接云端」，粘贴此令牌。', 'In local Omni, choose Connect cloud on the Devices tab and paste this token.')
              : setupGuide()}`);
        } else modal.close();
        await refresh();
      } catch (err) {
        form.querySelector('[role=alert]').textContent = explain(err);
      } finally {
        form.removeAttribute('aria-busy');
        form.querySelectorAll('button').forEach(b => { b.disabled = false; });
      }
    };
    if (!modal.open) modal.showModal();
    modal.scrollTop = 0;
  }

  function createDevice() {
    const options = Object.entries(kinds).filter(([k]) => cloud || k !== 'viewer');
    dialog(t('添加设备', 'Add device'), `
      <label>${t('设备名称', 'Name')}<input type="text" name="name" maxlength="80" required autofocus></label>
      <label>${t('环境', 'Environment')}<select name="kind">${choices(options, cloud ? 'ssh' : 'local')}</select></label>
      <p>${cloud ? t('每台机器使用独立令牌。如需将云端实验同步到本机 Omni，请选择只读令牌。', 'Use one token per machine. Choose a read-only token to sync cloud experiments into local Omni.')
        : t('本机服务只接受这台电脑的上报。远程机器请使用云端 Omni。', 'This service accepts local reports only. Use cloud Omni on remote machines.')}</p>`,
    t('生成令牌', 'Generate token'), values => ({
      action: 'create', name: values.get('name').trim(), kind: values.get('kind')
    }));
  }

  function billing(d) {
    const field = (key, label, value, type) => `<label>${label}
      <input name="${key}" type="${type}" value="${value}" ${type === 'number'
        ? 'min="0" max="1000000000" step="any"' : 'step="1"'}></label>`;
    const local = ms => ms ? new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 19) : '';
    dialog(t('计费设置', 'Billing') + ' · ' + esc(d.name), `
      <p>${t('按实例估算费用，时间使用本机时区。留空结束时间将持续计费，设备失联或撤销令牌也会继续估算。', 'Estimated per instance in local time. With no end time the estimate keeps growing, even offline or after revocation.')}</p>
      ${field('rate', t('每小时费用（元）', 'CNY per hour'), d.rate || '', 'number')}
      ${field('budget', t('预算（元）', 'Budget in CNY'), d.budget || '', 'number')}
      ${field('billingStart', t('计费开始', 'Billing start'), local(d.billingStart || now), 'datetime-local')}
      ${field('billingEnd', t('计费结束', 'Billing end'), local(d.billingEnd), 'datetime-local')}
      ${field('expires', t('实例到期', 'Instance expiry'), local(d.expires), 'datetime-local')}`,
    t('保存', 'Save'), values => {
      const date = name => values.get(name) ? Date.parse(values.get(name)) : 0;
      const billingStart = date('billingStart'), billingEnd = date('billingEnd'), rate = +values.get('rate');
      if ((billingEnd && billingEnd < billingStart) || (!billingStart && (billingEnd || rate)))
        throw new Error(t('请核对开始和结束时间', 'Check start and end times'));
      return { action: 'billing', device: d.id, rate, budget: +values.get('budget'),
        billingStart, billingEnd, expires: date('expires') };
    });
  }

  function linkResearch(r) {
    const labels = { paper: t('文献', 'Paper'), project: t('项目', 'Project'), note: t('笔记', 'Note'),
      doc: t('文档', 'Document'), notebook: 'Notebook', ink: t('手写', 'Ink') };
    const items = refs.map(ref => `<label><input type="checkbox" name="links" value="${esc(ref.id)}"
      ${r.links?.includes(ref.id) ? 'checked' : ''}> ${esc(labels[ref.kind] || ref.kind)} · ${esc(ref.title)}</label>`).join('');
    dialog(t('关联科研资料', 'Link research items'),
      `<div class="ex-refs">${items || esc(refsError || t('尚无科研资料', 'No research items available'))}</div>`,
      items ? t('保存', 'Save') : '', values => {
        const links = values.getAll('links');
        if (links.length > 32) throw new Error(t('最多关联 32 项', 'Select up to 32 items'));
        return { action: 'link', device: r.device, id: r.id, links };
      });
  }

  function render() {
    if (disposed || !data) return;
    const log = body.querySelector('.ex-log');
    const position = log && log.scrollTop + log.clientHeight < log.scrollHeight - 3 ? log.scrollTop : null;
    const focused = body.contains(document.activeElement) ? document.activeElement : null;
    const controls = 'button, select, input, [tabindex]';
    const index = focused ? [...body.querySelectorAll(controls)].indexOf(focused) : -1;
    const tableX = body.querySelector('.ex-table')?.scrollLeft;
    body.innerHTML = overview ? summary() :
      `${toolbar()}${data.mirror === 'error' ? `<p class="ex-warn">${t('云端同步失败，请检查只读令牌或网络。', 'Cloud sync failed. Check your read-only token and network.')}</p>` : ''}
       ${page === 'devices' ? deviceList() : page === 'compare' ? compare() : runList()}`;
    const nextLog = body.querySelector('.ex-log');
    if (nextLog) nextLog.scrollTop = position ?? nextLog.scrollHeight;
    const table = body.querySelector('.ex-table');
    if (table) table.scrollLeft = tableX || 0;
    const target = body.querySelectorAll(controls)[index];
    if (target && target.dataset.ex === focused?.dataset.ex && target.tagName === focused?.tagName)
      target.focus({ preventScroll: true });
  }

  async function loadDetail(r, stamp) {
    const result = await request({ action: 'detail', device: r.device, id: r.id });
    if (!disposed && stamp === epoch && key(r) === expanded) {
      fullRun = result.run;
      render();
    }
  }

  async function refresh() {
    const stamp = ++epoch;
    try {
      const result = await request();
      if (disposed || stamp !== epoch) return;
      now = Date.now();
      data = result;
      devices = new Map(data.devices.map(d => [d.id, d]));
      if (device && !devices.has(device)) device = '';
      if (project && !data.runs.some(r => r.project === project)) project = '';
      const priority = r => r.status === 'running' ? 0 : 1;
      runs = data.runs.slice().sort((a, b) => priority(a) - priority(b) || b.updated - a.updated);
      const ids = new Set(runs.map(key));
      for (const id of selected) if (!ids.has(id)) selected.delete(id);
      if (!ids.has(expanded)) { expanded = ''; fullRun = null; }
      error.textContent = '';
      if (!overview) notifications();
      render();
      if (expanded && page === 'runs') await loadDetail(runs.find(r => key(r) === expanded), stamp);
    } catch (err) {
      if (!disposed && stamp === epoch) {
        error.textContent = t('实验数据更新失败 · ', 'Experiment refresh failed · ') + explain(err);
        if (!data) body.innerHTML = button('refresh', t('重试', 'Retry'));
        else { now = Date.now(); render(); }
      }
    }
  }

  function change(event) {
    const field = event.target;
    if (field.hasAttribute('data-ex-pick')) {
      const id = field.closest('[data-key]').dataset.key;
      if (field.checked) selected.add(id); else selected.delete(id);
    } else if (field.dataset.filter === 'metric') metric = field.value;
    else if (field.dataset.filter === 'project') project = field.value;
    else if (field.dataset.filter === 'device') device = field.value;
    else return;
    render();
  }

  async function click(event) {
    const b = event.target.closest('[data-ex]');
    if (!b || b.disabled) return;
    const action = b.dataset.ex, deviceId = b.closest('[data-device]')?.dataset.device;
    const id = b.closest('[data-key]')?.dataset.key;
    const r = id && runs.find(item => key(item) === id);
    try {
      switch (action) {
        case 'refresh': return refresh();
        case 'runs': case 'devices': case 'compare': page = action; break;
        case 'create': return createDevice();
        case 'dismiss': return modal.close();
        case 'billing': return billing(devices.get(deviceId));
        case 'copy':
          try { await navigator.clipboard.writeText(modal.querySelector('.ex-token').textContent); b.textContent = t('已复制', 'Copied'); }
          catch { b.textContent = t('请手动复制', 'Please copy manually'); }
          return;
        case 'filter': status = b.dataset.value; break;
        case 'clear-link': linked = ''; break;
        case 'clear': selected.clear(); page = 'runs'; break;
        case 'latex': return downloadTex();
        case 'notify':
          if (notifying) notifying = false;
          else {
            notifying = await Notification.requestPermission() === 'granted';
            if (!notifying && !disposed) error.textContent = t('未获得通知权限', 'Notifications unavailable');
          }
          break;
        case 'open':
          expanded = expanded === id ? '' : id;
          metric = ''; fullRun = null;
          render();
          if (expanded) await loadDetail(r, epoch);
          return;
        case 'link': return linkResearch(r);
        case 'revoke':
          return dialog(t('撤销令牌', 'Revoke token'), `<p>${esc(devices.get(deviceId).name)} ·
            ${t('此令牌将立即失效，历史数据保留。', 'This token will stop working immediately. Historical data is retained.')}</p>`,
          t('确认撤销', 'Revoke'), () => ({ action, device: deviceId }));
        case 'remove':
          return dialog(t('删除记录', 'Delete record'), `<p>${esc(r.name)} ·
            ${t('将永久删除此记录和日志。训练进程不会停止。', 'This permanently removes the record and logs. Training will continue.')}</p>`,
          t('确认删除', 'Delete'), () => ({ action: 'delete', device: r.device, id: r.id }));
        case 'mirror':
          return dialog(t('连接云端', 'Connect cloud'), `
            <p>${t('登录云端 Omni，在实验页添加设备，选择只读令牌。同步后，本机账户可查看云端实验内容和日志。', 'Sign in to cloud Omni and add a device with a read-only token. This local account will see your experiments and logs.')}</p>
            <a class="ex-ref" href="https://omnii.dev/omni/#experiments" target="_blank" rel="noopener noreferrer">omnii.dev ↗</a>
            <label>${t('只读令牌', 'Read-only token')}<input type="password" name="token" required autocomplete="off"></label>`,
          t('连接', 'Connect'), v => ({ action, token: v.get('token').trim() }));
        case 'disconnect':
          return dialog(t('断开云端同步', 'Disconnect cloud sync'),
            `<p>${t('此操作不会撤销云端令牌。', 'The cloud token will remain active.')}</p>`,
            t('断开', 'Disconnect'), () => ({ action: 'mirror', token: '' }));
      }
      render();
    } catch (err) {
      if (!disposed) error.textContent = explain(err);
    }
  }

  modal.addEventListener('cancel', event => {
    if (modal.querySelector('[aria-busy]')) event.preventDefault();
  });
  modal.addEventListener('close', () => { if (!modal.open) modal.replaceChildren(); });
  shell.addEventListener('click', click);
  shell.addEventListener('change', change);
  if (!overview && research) {
    Promise.resolve().then(research).then(list => {
      if (!disposed) { refs = list; render(); }
    }).catch(err => { refsError = err.message; });
  }
  let poll;
  async function tick() {
    await refresh();
    if (!disposed) poll = setTimeout(tick, 20000);
  }
  tick();
  return () => {
    disposed = true;
    clearTimeout(poll);
    if (modal.open) modal.close();
    shell.remove();
  };
}

  let closeExperiments, researchModule;
  function showExperiments(root,overview) {
    closeExperiments?.();
    const uid=identity()?.uid;
    if (!uid) return;
    window.omniUser={id:uid};
    closeExperiments=mountExperiments(root,{
      t:tr,overview,href:'#experiments',cloud:true,filterLink:overview?'':paths()[1],
      request:body=>{
        if (uid!==identity()?.uid) throw Error(tr('账号已切换','Account changed'));
        return request('experiments',body);
      },
      async research() {
        const [R,{hrefFor}]=await Promise.all([import('/research/api.js'),import('/research/editor.js')]);
        if (uid!==identity()?.uid) return [];
        await R.load(true);
        return R.items().filter(i=>['paper','project','note','doc','ink','notebook'].includes(i.kind))
          .map(i=>({id:i.id,kind:i.kind,title:i.title,href:hrefFor(i)}));
      }
    });
  }

  // The account host serves the research modules separately from the Omni bundle.
  async function showResearch(root,ticket) {
    if (!identity()) {
      root.innerHTML='<section class="panel"><p>'+tr('登录后即可使用文献库、笔记和 Notebook。','Sign in to use your library, notes and notebooks.')+'</p>'+
        link('#account',tr('登录 / 注册','Sign in / Register'),'btn btn--solid')+'</section>';
      return;
    }
    const uid=identity()?.uid;
    try {
      const mod=await import('/research/index.js');
      if (generation!==ticket || !root.isConnected || uid!==identity()?.uid) return;
      window.omniUser={id:uid};
      researchModule=mod;
      // Route segments are decoded exactly once here, as the local Omni shell does; the research
      // views (for example the search route) receive plain text and encode it again for requests.
      await mod.research(paths().map(part => { try { return decodeURIComponent(part); } catch { return ''; } }));
    } catch {
      if (root.isConnected) root.textContent=tr('此服务器未启用科研资料库。','Research library unavailable on this server.');
    }
  }

  // Blog uses the same Markdown renderer, KaTeX and paper styles as Quiz Ledger.
// Drafts are separate so reopening a post never replaces its last saved text.
const KEY = 'omni.blog.v1';

function parseBook(text) {
  const book = JSON.parse(text);
  const validText = p => typeof p?.title === 'string' && typeof p.body === 'string';
  const validPost = p => validText(p) && p.title.trim() && p.body.trim() &&
    typeof p.id === 'string' && /^[a-z0-9-]{1,80}$/i.test(p.id) && p.id !== 'new' &&
    typeof p.updated === 'string' && new Date(p.updated).toISOString() === p.updated;
  if (book?.app !== 'omni-blog' || book.version !== 1 || !Array.isArray(book.posts) ||
      !book.posts.every(validPost) || !Array.isArray(book.drafts)) throw new Error('Invalid blog backup');
  const ids = new Set(book.posts.map(p => p.id));
  if (ids.size !== book.posts.length || !book.drafts.every(d => validText(d) && (d.id === 'new' || ids.has(d.id))) ||
      new Set(book.drafts.map(d => d.id)).size !== book.drafts.length) throw new Error('Invalid draft or duplicate ID');
  return book;
}

function readBook(raw) {
  return raw === null ? { app: 'omni-blog', version: 1, posts: [], drafts: [] } : parseBook(raw);
}

const newestFirst = (a, b) => b.updated.localeCompare(a.updated);

function listPosts() {
  try {
    return readBook((window.omniStorage || localStorage).getItem(KEY)).posts.sort(newestFirst)
      .map(({ id, title, updated }) => ({ id, title, updated }));
  } catch {
    // Don't break the overview if storage has been disabled. The Blog shows the error.
    return [];
  }
}

function download(name, content, type) {
  const link = document.createElement('a');
  link.download = name;
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function renderBlog(container, { lang = 'zh', id = '', adapter = null }) {
  const storage = adapter || window.omniStorage || localStorage;
  const ROOT = adapter?.root || '#/learning/blog';
  const t = (zh, en) => lang === 'en' ? en : zh;
  const h = window.QL.esc;
  const root = document.createElement('div');
  root.className = 'pad stack blog';
  container.replaceChildren(root);
  container.scrollTop = 0;
  const find = selector => root.querySelector(selector);
  const back = `<a class="btn btn--ghost" href="${ROOT}">← ${t('文章列表', 'All posts')}</a>`;
  const date = value => new Date(value).toLocaleDateString(lang === 'en' ? 'en-AU' : 'zh-CN', {
    year: 'numeric', month: 'short', day: 'numeric'
  });

  let book, snapshot;
  try {
    snapshot = storage.getItem(KEY);
    book = readBook(snapshot);
  } catch {
    root.innerHTML = `<p class="fb fb--bad" role="alert">${t('无法读取 Blog，请检查浏览器的网站存储权限和本地数据。', 'Could not read Blog. Check your browser storage permissions and local data.')}</p>`;
    return;
  }

  function notice(text, error = false) {
    const el = find('[role="status"]');
    el.className = error ? 'fb fb--bad' : 'panel__note';
    el.textContent = text;
    el.hidden = !text;
  }

  function write(next) {
    try {
      if (storage.getItem(KEY) !== snapshot) {
        notice(t('其他窗口已修改 Blog。请先复制未保存的文字，再刷新页面。', 'Blog changed in another window. Copy any unsaved text before refreshing.'), true);
        return false;
      }
      const raw = JSON.stringify(next);
      storage.setItem(KEY, raw);
      snapshot = raw;
      book = next;
      return true;
    } catch {
      notice(t('保存失败，请复制未保存的文字并检查浏览器的存储空间。', 'Could not save. Copy your unsaved text and check browser storage.'), true);
      return false;
    }
  }

  function confirmChange(message, action, proceed) {
    const dialog = document.createElement('dialog');
    dialog.className = 'sheet';
    dialog.setAttribute('aria-labelledby', 'blog-question');
    dialog.innerHTML = `<form class="sheet__form" method="dialog">
      <p class="sheet__body" id="blog-question">${h(message)}</p>
      <footer class="sheet__foot"><span class="spacer"></span>
        <button autofocus class="btn btn--ghost" value="cancel">${t('取消', 'Cancel')}</button>
        <button class="btn btn--solid" value="yes">${action}</button>
      </footer></form>`;
    root.append(dialog);
    dialog.onclose = () => {
      dialog.remove();
      if (dialog.returnValue === 'yes') proceed();
    };
    dialog.showModal();
  }

  function showList() {
    const drafts = new Set(book.drafts.map(d => d.id));
    const posts = book.posts.slice().sort(newestFirst);
    const rows = posts.map(p => `<a class="blog-item" href="${ROOT}/${p.id}">
        <span>${h(p.title)} ${drafts.has(p.id) ? `<span class="tag">${t('有草稿', 'Draft')}</span>` : ''}</span>
        <time class="panel__note" datetime="${p.updated}">${date(p.updated)}</time></a>`).join('');
    root.innerHTML = `<section class="panel">
      <header class="panel__head"><h3 class="panel__title">${t('文章', 'Posts')}</h3>
        <a class="btn btn--solid" href="${ROOT}/new">${drafts.has('new') ? t('继续草稿', 'Resume draft') : t('＋ 写文章', '+ Write a post')}</a>
      </header>
      ${rows || `<div class="empty"><p>${t('还没有保存的文章。', 'No saved posts yet.')}</p></div>`}
      <footer class="qnav">
        <span class="panel__note">${adapter ? h(adapter.note) : window.omniStorage ? t('文章和草稿保存在本机账户中。','Posts and drafts are stored in your local account.') : t('文章和草稿仅保存在当前浏览器中。', 'Posts and drafts are stored in this browser only.')}</span>
        <span class="spacer"></span>
        <button class="btn btn--sm" type="button" data-export ${posts.length || drafts.size ? '' : 'disabled'}>${t('导出备份', 'Export backup')}</button>
        <button class="btn btn--sm" type="button" data-import>${t('导入备份', 'Import backup')}</button>
        <input type="file" accept=".json,application/json" hidden>
      </footer><p role="status" hidden></p>
    </section>`;
    find('[data-export]').onclick = () => download('omni-blog.json', JSON.stringify(book, null, 2), 'application/json');
    const file = find('input');
    find('[data-import]').onclick = () => file.click();
    file.onchange = async () => {
      const selected = file.files[0];
      if (!selected) return;
      file.value = '';
      let incoming;
      try {
        incoming = parseBook(await selected.text());
      } catch {
        notice(t('文件不是有效的 Omni Blog 备份。', 'This file is not a valid Omni Blog backup.'), true);
        return;
      }
      if (!root.isConnected) return;
      const ids = new Set(posts.map(p => p.id));
      const added = incoming.posts.filter(p => !ids.has(p.id));
      const extra = incoming.drafts.filter(d => !drafts.has(d.id));
      if (!added.length && !extra.length) {
        notice(t('没有可新增的文章或草稿。', 'No new posts or drafts to add.'));
        return;
      }
      confirmChange(t(`导入 ${added.length} 篇文章和 ${extra.length} 份草稿？已存在的文章和草稿将保留。`,
        `Import ${added.length} posts and ${extra.length} drafts? Existing posts and drafts will be kept.`),
      t('导入', 'Import'), () => {
        if (write({ ...book, posts: posts.concat(added), drafts: book.drafts.concat(extra) })) {
          showList();
          notice(t('已导入备份。', 'Backup imported.'));
        }
      });
    };
  }

  if (!id) return showList();
  const post = book.posts.find(p => p.id === id);
  if (id !== 'new' && !post) {
    root.innerHTML = `<div class="row">${back} <p>${t('没有找到这篇文章。', 'This post could not be found.')}</p></div>`;
    return;
  }

  const draft = () => book.drafts.find(d => d.id === id);
  const otherDrafts = () => book.drafts.filter(d => d.id !== id);
  const remove = t('删除', 'Delete');

  function readPost() {
    root.innerHTML = `<div class="row">${back}<span class="spacer"></span>
        <button class="btn btn--danger" data-delete>${remove}</button>
        <button class="btn" data-md>${t('下载 Markdown', 'Download Markdown')}</button>
        <button class="btn btn--solid" data-edit>${draft() ? t('继续编辑草稿', 'Resume draft') : t('编辑', 'Edit')}</button></div>
      <p role="status" hidden></p>
      <article class="panel"><header class="panel__head">
        <h3 class="panel__title">${h(post.title)}</h3>
        <time class="panel__note" datetime="${post.updated}">${date(post.updated)}</time>
      </header><div class="notes__view rich"></div></article>`;
    find('.notes__view').innerHTML = window.QL.md(post.body);
    find('[data-md]').onclick = () => download(post.title.slice(0, 80).replace(/[\\/:*?"<>|]/g, '_') + '.md',
      '# ' + post.title + '\n\n' + post.body + '\n', 'text/markdown');
    find('[data-edit]').onclick = edit;
    find('[data-delete]').onclick = () => confirmChange(t(`删除《${post.title}》及其草稿？`, `Delete “${post.title}” and its draft?`), remove, () => {
      if (write({ ...book, posts: book.posts.filter(p => p.id !== id), drafts: otherDrafts() })) location.hash = ROOT;
    });
  }

  function edit() {
    const initial = draft() || post;
    const discard = t('放弃草稿', 'Discard draft');
    root.innerHTML = `<form class="panel notes">
      <header class="panel__head"><h3 class="panel__title">${post ? t('编辑文章', 'Edit post') : t('写文章', 'Write a post')}</h3>
        <span class="panel__note" role="status">${draft() ? t('已恢复草稿', 'Draft restored') : ''}</span>
      </header>
      <input type="text" name="title" required aria-label="${t('标题', 'Title')}" placeholder="${t('标题', 'Title')}">
      <textarea rows="12" required aria-label="${t('正文', 'Body')}" placeholder="${t('正文，支持 Markdown 和 LaTeX 公式', 'Write in Markdown with LaTeX math')}"></textarea>
      <div class="row">${back}
        <button class="btn btn--ghost" type="button" data-discard>${discard}</button><span class="spacer"></span>
        <button class="btn btn--solid" type="submit">${t('保存文章', 'Save post')}</button>
      </div>
      <section data-preview-area><div class="eyebrow">${t('预览', 'Preview')}</div><div class="notes__view rich"></div></section>
    </form>`;
    const title = find('input'), body = find('textarea'), form = find('form');
    title.value = initial?.title || '';
    body.value = initial?.body || '';
    function preview() {
      find('[data-preview-area]').hidden = !body.value.trim();
      find('.notes__view').innerHTML = window.QL.md(body.value);
    }
    preview();
    if (post) body.focus();
    else title.focus();
    let timer;
    form.oninput = event => {
      event.target.setCustomValidity('');
      const drafts = otherDrafts();
      const changed = title.value !== (post?.title || '') || body.value !== (post?.body || '');
      if (changed) drafts.push({ id, title: title.value, body: body.value });
      if (write({ ...book, drafts })) notice(changed ? (adapter ? t('草稿已更新','Draft updated') : t('草稿已自动保存', 'Draft saved')) : '');
      clearTimeout(timer);
      timer = setTimeout(() => { if (form.isConnected) preview(); }, 120);
    };
    find('[data-discard]').onclick = () => {
      const leave = () => post ? readPost() : location.hash = ROOT;
      if (!draft()) return leave();
      confirmChange(t('放弃本次编辑的内容？', 'Discard your unsaved edits?'), discard, () => {
        if (write({ ...book, drafts: otherDrafts() })) leave();
      });
    };
    form.onsubmit = event => {
      event.preventDefault();
      for (const field of [title, body]) {
        if (!field.value.trim()) {
          field.setCustomValidity(t('请填写此项。', 'This field is required.'));
          field.reportValidity();
          return;
        }
      }
      const saved = { id: post?.id || crypto.randomUUID(), title: title.value.trim(),
        body: body.value, updated: new Date().toISOString() };
      const posts = [saved, ...book.posts.filter(p => p.id !== id)];
      if (!write({ ...book, posts, drafts: otherDrafts() })) return;
      if (post) renderBlog(container, { lang, id, adapter });
      else location.hash = ROOT + '/' + saved.id;
    };
  }

  if (post) readPost();
  else edit();
}

  // Shared by both browsers and the cloud API. An empty value removes the link.
function validHomepageUrl(value) {
  if (value === '') return true;
  if (typeof value !== 'string' || value.length > 2048 ||
      /[\s\\\x00-\x1f\x7f-\x9f\ud800-\udfff]/u.test(value)) return false;
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || /[@%]|:$/.test(authority)) return false;
  try {
    const {hostname} = new URL(value);
    if (hostname.startsWith('[')) return true; // URL has parsed an IPv6 literal.
    const host = hostname.replace(/\.$/, '');
    // Browsers expand abbreviated, octal and hexadecimal IPv4 literals.
    if (/^[\d.]+$/.test(host) && authority.split(':')[0].replace(/\.$/, '') !== host) return false;
    return host.length <= 253 && host.split('.').every(label =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
  } catch { return false; }
}


// Keep the confirmed link in memory for this session only.
function createHomepage({ t, uid, route, read, write }) {
  const accountId = uid();
  let record, reading, saving = false;
  const current = () => accountId && accountId === uid();
  const panel = () => document.getElementById('homepage-panel');

  function links() {
    const url = current() && record?.url;
    for (const link of document.querySelectorAll('[data-homepage-link]')) {
      link.setAttribute('href', url || route);
      if (url) {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.title = t('在新标签页打开个人主页','Open homepage in a new tab');
      } else {
        for (const attr of ['target','rel','title']) link.removeAttribute(attr);
      }
    }
  }

  function render(message = '') {
    const host = panel();
    if (!host || !current()) return;
    if (!record) {
      host.innerHTML = `<p class="hint account-note" role="status">${t('正在读取主页链接…','Loading homepage…')}</p>`;
      return;
    }
    host.innerHTML = `<div class="panel__head">
      <h3 class="panel__title">${t('个人主页链接','Homepage link')}</h3>
      ${record.url ? `<a class="linkbtn" data-homepage-link>${t('打开主页','Open homepage')} ↗</a>` : ''}
      </div>
      <form id="homepage" class="account-form stack" novalidate autocomplete="off">
        <label class="account-field">${t('网址（选填）','URL (optional)')}
          <input type="url" name="url" placeholder="https://example.com" maxlength="2048"
            autocomplete="off" autocapitalize="none" spellcheck="false" dir="ltr" aria-describedby="homepage-note"></label>
        <p id="homepage-note" class="hint account-note">${t('链接仅自己可见。保存后，点击「个人主页」即可在新标签页打开。','Only you can see this link. Once saved, select Homepage to open it in a new tab.')}</p>
        <div class="row">
          <button type="submit" class="btn btn--solid">${t('保存链接','Save link')}</button>
          ${record.url ? `<button type="button" data-clear-homepage class="btn">${t('清除链接','Clear link')}</button>` : ''}
          <span class="account-note" role="status"></span>
        </div>
      </form>`;
    const form = host.querySelector('form');
    const input = form.querySelector('input');
    const status = form.querySelector('[role=status]');
    const {version} = record;
    input.value = record.url;
    status.textContent = message;
    const disable = flag => {
      for (const el of form.querySelectorAll('input,button')) el.disabled = flag;
    };
    disable(saving);
    input.oninput = () => {
      status.textContent = '';
      input.removeAttribute('aria-invalid');
    };
    form.onsubmit = event => {
      event.preventDefault();
      save(input.value.trim());
    };
    const clear = form.querySelector('[data-clear-homepage]');
    if (clear) clear.onclick = () => save('');
    async function save(url) {
      if (saving || !current() || !form.isConnected) return;
      if (!validHomepageUrl(url)) {
        status.textContent = t('请输入以 https:// 或 http:// 开头且不含用户名或密码的完整网址。','Enter a full https:// or http:// URL without a username or password.');
        input.setAttribute('aria-invalid','true');
        input.focus();
        return;
      }
      saving = true;
      disable(true);
      status.textContent = t('保存中…','Saving…');
      let failure;
      try {
        const nextVersion = await write(url, version);
        if (!current()) return;
        record = {url, version:nextVersion};
      } catch (error) {
        failure = error.message === 'conflict'
          ? t('其他窗口已更新链接，请刷新后重试。','The link changed in another window. Reload and try again.')
          : t('链接未保存，请检查网址和网络连接后重试。','Could not save the link. Check the URL and connection and try again.');
      } finally {
        saving = false;
        disable(false);
      }
      if (!current()) return;
      if (failure && form.isConnected) {
        status.textContent = failure;
        return;
      }
      // Navigation during the write may have mounted a different copy of the form.
      render(failure || (url ? t('已保存','Saved') : t('已清除','Cleared')));
      links();
    }
  }

  async function refresh() {
    if (!current() || reading || saving) return;
    reading = true;
    try {
      const next = await read();
      if (!current() || saving || (record && record.version >= next.version)) return;
      if (!validHomepageUrl(next.url) || !Number.isSafeInteger(next.version)) throw Error();
      const input = panel()?.querySelector('input');
      const editing = input && input.value !== record?.url;
      record = next;
      // Leave a draft and its original version intact, but update the navigation.
      if (!editing) render();
      links();
    } catch {
      const host = panel();
      if (current() && host && !record) {
        host.innerHTML = `<div class="row"><span role="alert">${t('无法读取主页链接。','Could not load your homepage.')}</span>
          <button class="btn" type="button">${t('重试','Retry')}</button></div>`;
        host.querySelector('button').onclick = mount;
      }
    } finally { reading = false; }
  }

  function mount() {
    render();
    links();
    refresh();
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });
  refresh();
  return { links, mount };
}


  function setupHomepage() {
    return createHomepage({
      t:tr, uid:()=>identity()?.uid, route:'#profile',
      async read() {
        const {revision,data}=await request('homepage');
        return {version:revision,url:data?.url||''};
      },
      async write(url,revision) {
        return (await request('homepage',{revision,data:{url}})).revision;
      }
    });
  }

  const pending=()=>[...books.values()].filter(item=>item.dirty);
  function showStatus() {
    const status=$('omniSync'),busy=pending(),failed=busy.find(item=>item.error);
    if (status) status.textContent=!identity()?tr('访客 · 仅当前页面','Guest · this page only'):
      failed?tr('同步失败','Not synced'):busy.length?tr('保存中…','Saving…'):tr('已同步','Synced');
    let warning=$('omniWarning');
    if (!failed) { warning?.remove();return; }
    if (!warning) {
      warning=document.createElement('div');
      warning.id='omniWarning';
      warning.className='banner';
      warning.setAttribute('role','alert');
      $('main').insertBefore(warning,$('view'));
    }
    warning.innerHTML=`<p>${h(failed.error)}</p><button class="btn btn--sm" data-backup>${tr('导出未保存的内容','Export unsaved data')}</button><button class="btn btn--sm" data-retry>${tr('重试','Retry')}</button>`;
    warning.querySelector('[data-backup]').onclick=()=>download('omni-'+failed.kind+'.json',failed.raw,'application/json');
    warning.querySelector('[data-retry]').onclick=()=>save(failed);
  }
  function save(item) {
    clearTimeout(item.timer);
    if (item.saving || !item.dirty) return item.saving;
    item.error='';
    item.saving=(async()=>{
      try {
        while (item.dirty) {
          const raw=item.raw;
          const result=await request(item.kind,{revision:item.revision,data:JSON.parse(raw)});
          item.revision=result.revision;
          item.dirty=item.raw!==raw;
        }
      } catch (e) {
        item.error=tr('未同步，请先导出再刷新。','Not synced. Export before reloading. ')+e.message;
      } finally {
        item.saving=null;
        showStatus();
      }
    })();
    return item.saving;
  }
  async function flush() {
    if (researchModule && !await researchModule.flushResearch()) return false;
    await Promise.all(pending().map(save));
    return !pending().length;
  }
  async function load(kind) {
    let item=books.get(kind);
    if (!item) {
      item={kind,revision:0,raw:null};
      books.set(kind,item);
    }
    if (!identity() || item.dirty) return item;
    if (!item.reading) {
      item.reading=request(kind).then(result=>{
        if (!item.dirty && result.revision>=item.revision) {
          item.revision=result.revision;
          item.raw=result.data===null?null:JSON.stringify(result.data);
        }
      }).finally(()=>{item.reading=null;});
    }
    await item.reading;
    return item;
  }
  function write(item,raw) {
    if (item.raw===raw) return;
    item.raw=raw;
    if (!identity()) return;
    item.dirty=true;
    clearTimeout(item.timer);
    if (!item.error) item.timer=setTimeout(()=>save(item),450);
    showStatus();
  }
  addEventListener('beforeunload',e=>{
    if (pending().length) {e.preventDefault();e.returnValue=true;}
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden && pending().length) flush();});
  const pad=n=>String(n).padStart(2,'0');
  const dayKey=d=>d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
  const clock=n=>pad(Math.floor(n/60))+':'+pad(n%60);
  const fmtDate=(d,options)=>d.toLocaleDateString(tr('zh-CN','en-AU'),options);
  const link=(href,label,cls='btn')=>`<a class="${cls}" href="${h(href)}">${h(label)}</a>`;
  const outside=(href,label)=>`<a class="linkbtn" href="${h(href)}" target="_blank" rel="noopener noreferrer">${h(label)} ↗</a>`;
  function paths() {return location.hash.replace(/^#\/?/,'').split('/');}
  const title=kind=>kind==='blog'?tr('学习随笔','Blog'):tr('会议笔记','Conference notes');
  const privateNote=()=>identity()?tr('仅自己可见，保存在你的账号中。','Private to your account.'):
    tr('访客内容仅在本页保留，刷新或登录前请导出。','Temporary guest session. Export before reloading or signing in.');
  const banner=()=>identity()?'':`<div class="banner"><p>${privateNote()}</p>${link('#account',tr('登录 / 注册','Sign in / Register'),'btn btn--solid')}</div>`;

  const outlookHosts=new Set(['outlook.office.com','outlook.office365.com','outlook.live.com','outlook.cloud.microsoft']);
  function originalMessage(value) {
    try {
      const url=new URL(value);
      if (url.protocol==='https:' && outlookHosts.has(url.hostname) && !url.username && !url.password && !url.port) return url.href;
    } catch { /* A message can arrive without an Outlook link. */ }
  }
  function mailTime(value) {
    const date=new Date(value);
    if (!value || !Number.isFinite(date.getTime())) return '';
    const label=date.toLocaleString(tr('zh-CN','en-AU'),{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
    return `<time datetime="${date.toISOString()}">${h(label)}</time>`;
  }
  function mailEntry(item) {
    const href=originalMessage(item.webLink), subject=h(item.subject||tr('（无主题）','(No subject)'));
    const title=href?`<a href="${h(href)}" target="_blank" rel="noopener noreferrer">${subject} ↗</a>`:subject;
    return `<article class="om-mail-entry">
      <div class="account-note"><span>${h(item.sender||'Outlook')}</span>${mailTime(item.receivedDateTime)}</div>
      <div><h4>${title}</h4><p class="account-note">${h(item.summary||'')}</p></div></article>`;
  }
  function mailCallback() {
    if (!location.search) return;
    const url=new URL(location.href), result=url.searchParams.get('outlook');
    if (!result) return;
    url.searchParams.delete('outlook');
    history.replaceState(null,'',url.pathname+url.search+url.hash);
    // Show success only after the current account's server status confirms it.
    if (result==='denied') return tr('未授予 Outlook 访问权限。你可以重新绑定。','Outlook permission was declined. You can try again.');
    if (result==='expired') return tr('授权请求已过期，请确认登录账号后重新绑定 Outlook。','Authorization expired. Check your sign-in and connect Outlook again.');
    if (result==='failed') return tr('绑定 Outlook 失败，请重试。工作或学校邮箱可能需要管理员批准。','Could not connect Outlook. Try again. Work or school accounts may need admin approval.');
  }
  function outlookSetup(mfa) {
    return `<details class="om-mail-setup"><summary>${tr('启用全站 Outlook','Enable Outlook for all users')}</summary>
      <form id="omniMailConfigure" method="post" autocomplete="off" class="stack">
        <p class="account-note">1. ${tr('按上方绑定说明在 Microsoft Entra 注册 Web 应用。','Follow the setup guide above to register a web app in Microsoft Entra. ')}
          <a class="linkbtn" href="/api/omni/outlook/certificate.cer" download>${tr('下载公钥证书','Download the public certificate')}</a>${tr('，上传到应用的「证书和密码 → 证书」。',', then upload it under Certificates & secrets → Certificates.')}</p>
        <p class="account-note">2. ${tr('输入应用 ID 和站长验证信息。保存后绑定你自己的 Outlook 即可开放全站使用。','Enter the app ID and verify your owner account. Save and connect your own Outlook to enable access for everyone.')}</p>
        <label class="account-field">${tr('应用程序（客户端）ID','Application (client) ID')}
          <input type="text" name="clientId" maxlength="36" required spellcheck="false" autocapitalize="none"
            pattern="[A-Fa-f0-9]{8}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{12}"></label>
        <div class="account-fields">
          <label class="account-field">${tr('当前 Omni 密码','Current Omni password')}
            <input type="password" name="password" autocomplete="current-password" maxlength="128" required></label>
          ${mfa?`<label class="account-field">${tr('动态码或备用码','Authenticator or recovery code')}
            <input type="text" name="otp" autocomplete="one-time-code" maxlength="24" spellcheck="false" required></label>`:''}
        </div>
        <div class="row"><button type="submit" class="btn btn--solid">${tr('保存应用 ID','Save app ID')}</button></div>
      </form></details>`;
  }
  function mailBody(mail,overview) {
    const {configured,connected,status,items}=mail;
    const user=identity(), setup=user.owner && (!configured || mail.pending);
    const legacy=status==='legacy', reauth=status==='reauth', syncing=status==='syncing';
    const connect=configured && (!connected || reauth || legacy);
    const stamp=mailTime(mail.updatedAt), notes=[];
    if (legacy) notes.push(tr('旧版同步已停用。','Previous sync method retired.'));
    if (setup && mail.pending) notes.push(tr('请绑定自己的 Outlook，验证成功后将向全站开放。','Connect your own Outlook to verify setup and enable access for everyone.'));
    else if (setup) notes.push(tr('尚未启用 Outlook 同步。','Outlook sync has not been enabled yet.'));
    else if (!configured) notes.push(tr('管理员尚未启用 Outlook 同步。','The administrator has not enabled Outlook sync yet.'));
    else if (reauth) notes.push(tr('请重新授权 Outlook 以恢复同步。','Reconnect Outlook to resume sync.'));
    else if (syncing) notes.push(tr('正在同步 Outlook…','Syncing Outlook…'));
    else if (status==='retry') notes.push(tr('同步暂时失败，稍后会自动重试。','Sync failed temporarily. Omni will retry automatically.'));
    else if (connected) notes.push(tr('Outlook 已绑定，每 15 分钟自动同步','Outlook connected, syncs every 15 minutes'));
    if (stamp) notes.push(tr('上次更新 ','Last updated ')+stamp);
    if (configured && status==='ready' && stamp && Date.now()-mail.updatedAt>45*60000)
      notes.push(tr('同步延迟，请尝试立即同步。','Updates are delayed. Try syncing now.'));
    const controls=[];
    if (overview && setup && !configured) controls.push(link('#account',tr('前往设置','Go to setup'),'btn btn--sm'));
    if (connect) controls.push(`<button type="button" id="omniMailConnect" class="btn btn--solid">${reauth?tr('重新授权 Outlook','Reconnect Outlook'):tr('绑定 Outlook','Connect Outlook')}</button>`);
    else if (configured && connected && status==='ready') controls.push(`<button type="button" id="omniMailSync" class="btn btn--sm">${tr('立即同步','Sync now')}</button>`);
    if (connected || legacy || reauth) controls.push(`<button type="button" id="omniMailDisconnect" class="btn btn--sm btn--danger">${tr('断开连接','Disconnect')}</button>`);
    const notice=connect?tr('在 Microsoft 授予只读邮件和离线访问权限。Omni 云端每 15 分钟从收件箱预览中提取中文要点，展示近 7 天最多 12 封重要邮件。','Grant read-only mail and offline access at Microsoft. Every 15 minutes, Omni summarizes inbox previews in Chinese and shows up to 12 important messages from the past week.'):'';
    const info=`<div class="row om-mail-status">
      <div class="account-note" role="status">${notes.join(' · ')}${notice?`<p>${notice}</p>`:''}</div>
      ${controls.length?`<div class="row">${controls.join('')}</div>`:''}</div>`;
    if (!overview) return info+(setup?outlookSetup(user.mfa):'');
    if (!items.length) return info+(status==='ready'?`<p class="account-note">${tr('近 7 天暂无重要邮件。','No important mail in the past week.')}</p>`:'');
    return info+items.slice(0,4).map(mailEntry).join('')+(items.length>4?
      `<details><summary>${tr('更多邮件','More messages')} · ${items.length-4}</summary>${items.slice(4).map(mailEntry).join('')}</details>`:'');
  }

  // The current view owns the summaries. Never keep them in the document
  // cache, browser storage, or a previous account's pending callbacks.
  let mailView;
  function closeMail() {
    if (!mailView) return;
    clearTimeout(mailView.timer);
    mailView.panel.remove();
    mailView=null;
  }
  function refreshMail() {
    if (!mailView) return;
    if (!mailView.panel.isConnected || mailView.uid!==identity()?.uid) return closeMail();
    if (!document.hidden) mailView.refresh();
  }
  addEventListener('pagehide',closeMail);
  addEventListener('pageshow',()=>{
    if (mailView) return refreshMail();
    // A restored page has no mail DOM or timer left from its prior session.
    if (!identity?.()) return;
    const agenda=document.querySelector('#omniContent .om-panels');
    if (agenda) return mountMail(agenda,true);
    const account=document.querySelector('#view .account .panel');
    if (account && paths()[0]==='account') mountMail(account,false);
  });
  document.addEventListener('visibilitychange',refreshMail);

  function mountMail(anchor,overview) {
    const uid=identity()?.uid;
    // Selecting another day redraws the agenda. Keep the same mail panel,
    // expanded messages and in-flight request.
    if (mailView && overview && mailView.uid===uid) return anchor.before(mailView.panel);
    closeMail();
    if (!uid) return;
    const panel=document.createElement('section');
    panel.id='omniMail';
    panel.className='panel';
    panel.innerHTML=`<div class="panel__head"><h3 class="panel__title">${tr('重要邮件','Important mail')}${overview?'':' · Outlook'}</h3>
      <div class="row"><button type="button" class="btn btn--sm" id="omniMailRefresh" hidden>${tr('重试','Retry')}</button>
        ${overview?'':outside('https://github.com/Hatsuyuki017/Omni/blob/main/docs/Outlook.md',tr('绑定说明','Setup guide'))}</div></div>
      <div class="om-mail-body"><p class="account-note">${tr('正在读取…','Loading…')}</p></div>
      <p class="account-error" role="alert"></p>`;
    if (overview) anchor.before(panel);
    else anchor.after(panel);
    const body=panel.querySelector('.om-mail-body'), error=panel.querySelector('[role=alert]'), button=$('omniMailRefresh');
    let last='',busy=false;
    const view=mailView={uid,panel,refresh:()=>update()};
    function current() {
      if (mailView!==view) return false;
      if (panel.isConnected && uid===identity()?.uid) return true;
      closeMail();
      return false;
    }
    async function update(action,fields) {
      if (busy || !current()) return;
      if (!action && body.querySelector('.om-mail-setup')?.open) return;
      busy=true;
      clearTimeout(view.timer);
      let delay=60000;
      error.textContent='';
      button.hidden=true;
      panel.setAttribute('aria-busy','true');
      for (const control of panel.querySelectorAll('button')) control.disabled=true;
      try {
        if (action==='connect' && !await flush()) {
          error.textContent=tr('请先保存或导出尚未同步的更改。','Save or export pending changes before continuing.');
          return;
        }
        if (!current()) return;
        const mail=await request('mail',action?{action,...fields}:undefined);
        if (!current()) return;
        if (action==='connect') {
          const url=new URL(mail.authorizeUrl);
          if (url.origin!=='https://login.microsoftonline.com' || url.pathname!=='/common/oauth2/v2.0/authorize' ||
              url.username || url.password || url.hash) throw Error();
          location.assign(url.href);
          return;
        }
        if (mail.status==='syncing') delay=2000;
        const html=mailBody(mail,overview);
        if (action==='configure' || html!==last) {
          const expanded=overview && body.querySelector('details')?.open;
          body.innerHTML=last=html;
          if (expanded) body.querySelector('details')?.setAttribute('open','');
        }
      } catch {
        if (!current()) return;
        if (!action) {
          body.innerHTML=last='';
          button.hidden=false;
        }
        error.textContent=action==='connect'?tr('无法开始授权，请稍后重试。','Could not start authorization. Please try again.'):
          action==='configure'?tr('保存失败。请先下载公钥证书，再核对应用 ID 和站长验证信息后重试。','Could not save. Download the certificate first, then check your app ID and owner credentials and retry.'):
          action==='disconnect'?tr('断开失败，请稍后重试。','Could not disconnect. Please try again.'):
          action==='sync'?tr('暂时无法同步，请稍后重试。','Could not sync now. Try again later.'):
          tr('暂时无法读取邮件摘要。','Could not load mail summaries.');
      } finally {
        busy=false;
        panel.removeAttribute('aria-busy');
        for (const control of panel.querySelectorAll('button')) control.disabled=false;
        if (current()) view.timer=setTimeout(refreshMail,delay);
      }
    }
    button.onclick=view.refresh;
    panel.onsubmit=event=>{
      event.preventDefault();
      if (event.target.id!=='omniMailConfigure' || !identity()?.owner || busy || !current()) return;
      const field=name=>event.target.elements.namedItem(name);
      const password=field('password'), otp=field('otp');
      const values={clientId:field('clientId').value.trim(),password:password.value,otp:otp?.value.trim()||''};
      password.value='';
      if (otp) otp.value='';
      return update('configure',values);
    };
    panel.onclick=async event=>{
      if (event.target.id==='omniMailConnect') return update('connect');
      if (event.target.id==='omniMailSync') return update('sync');
      if (event.target.id==='omniMailDisconnect' && await ask(tr('断开 Outlook 并删除 Omni 保存的授权凭据和邮件摘要？Outlook 原信会保留。','Disconnect Outlook and delete the credentials and summaries saved in Omni? Your messages in Outlook will be kept.')))
        return update('disconnect');
    };
    view.refresh();
  }

  function stage(name) {
    const me=identity();
    const sub=name==='experiments'?tr('运行进度、设备与指标','Progress, devices and metrics'):
      name==='research'?tr('文献、笔记与实验','Papers, notes and experiments'):name==='profile'?me.username:name==='overview'?fmtDate(new Date(),{dateStyle:'full'}):name==='calendar'?
      tr('日程、热力图与时间统计','Schedule, heatmap and time reports'):tr('随笔与会议笔记','Blog and conference notes');
    return {title:QL.t('nav.'+name),sub:h(sub),
      right:(name==='research' && !me?link('#experiments',tr('实验监控','Experiments'),'btn'):'')+
        `<span id="omniSync" role="status" class="panel__note"></span>`+
        (me && name!=='profile'?`<a class="btn" data-homepage-link href="#profile">${QL.t('nav.profile')}</a>`:'')+
        link('#account',me?me.username:tr('登录 / 注册','Sign in / Register'),me?'btn':'btn btn--solid'),
      body:`<div id="omniContent" class="pad stack"><p class="account-note">${tr('正在读取…','Loading…')}</p></div>`};
  }
  function overview(root) {
    const cal=JSON.parse(books.get('calendar').raw);
    const now=new Date(),today=dayKey(now);
    selection=selection||today;
    const start=new Date(selection+'T12:00:00');
    start.setDate(start.getDate()-(start.getDay()+7-(cal?.settings?.weekStart===0?0:1))%7);
    const entries=cal?.entries||[];
    const days=Array.from({length:7},(_,index)=>{
      const date=new Date(start);
      date.setDate(start.getDate()+index);
      const day=dayKey(date);
      return `<button class="om-day" data-day="${day}" aria-pressed="${selection===day}" aria-label="${day}" ${day===today?'aria-current="date"':''}><span>${fmtDate(date,{weekday:'short'})}</span><b>${date.getDate()}</b><i class="${entries.some(e=>e.day===day)?'marked':''}"></i></button>`;
    }).join('');
    const rows=entries.filter(e=>e.day===selection).sort((a,b)=>a.start-b.start);
    const minutes=rows.reduce((n,e)=>n+e.end-e.start,0);
    const schedule=rows.map(e=>`<a class="om-line" href="#calendar/edit/${selection}/${encodeURIComponent(e.id)}"><span class="num">${clock(e.start)}–${clock(e.end)}</span><span>${h(e.itemName||e.activityName||tr('日程','Event'))}</span><small>${h(e.note||'')}</small></a>`).join('');
    const notes=['blog','conference'].flatMap(kind=>{
      const book=readBook(books.get(kind).raw);
      return book.posts.map(p=>({...p,kind}));
    }).sort(newestFirst);
    const list=notes.slice(0,4).map(p=>`<a class="om-line" href="#learning/${p.kind}/${p.id}"><small>${title(p.kind)}</small><span>${h(p.title)}</span><time>${h(p.updated.slice(0,10))}</time></a>`).join('');
    const courses=QL.catalog.semester(QL.ui.semester).courses;
    const summary=QL.agg(courses.map(c=>c.id));
    const tile=(key,value,detail,href)=>`<a href="${href}" class="tile"><div class="tile__k">${key}</div><div class="tile__v num">${value}</div><div class="tile__d">${detail}</div></a>`;
    const add='#calendar/new/'+selection;
    const stringDate=new Date(selection+'T12:00:00');
    root.innerHTML=`<div class="tiles">
       ${tile(tr('当日安排','Scheduled'),rows.length,selection,'#calendar/day/'+selection)}
       ${tile(tr('安排时长','Duration'),Math.floor(minutes/60)+'<small> h </small>'+pad(minutes%60)+'<small> min</small>',tr('按所选日期','On selected day'),'#calendar')}
       ${tile(tr('学习记录','Learning log'),notes.length,tr('随笔与会议笔记','Posts and notes'),'#learning')}
       ${tile(tr('已做题目','Questions tried'),summary.attempted,tr('共 ','Across ')+courses.length+tr(' 门课程',' courses'),'#home')}
     </div>
     <section class="panel"><div class="panel__head">
       <h3 class="panel__title">${selection===today?tr('今日计划','Today'):fmtDate(stringDate,{month:'long',day:'numeric'})}</h3>
       <div class="row"><div class="segmented"><button aria-label="${tr('上周','Previous week')}" data-shift="-7">‹</button><button data-shift="0">${tr('今天','Today')}</button><button aria-label="${tr('下周','Next week')}" data-shift="7">›</button></div>
       ${link(add,tr('＋ 新建日程','+ New event'),'btn btn--solid btn--sm')}</div></div>
       <div class="om-week">${days}</div>
       <div class="om-agenda">${schedule||`<p class="account-note">${tr('当天暂无安排。','No events scheduled.')}</p>`}</div>
     </section>
     ${identity()?'<div id="experiment-summary"></div>':''}
     <div class="om-panels">
       <section class="panel"><div class="panel__head"><h3 class="panel__title">${tr('学习记录','Learning log')}</h3>${link('#learning/blog/new',tr('＋ 写随笔','+ Write'),'linkbtn')}</div>
       ${list||`<p class="account-note">${tr('记下今天的思考，也可以单独整理会议笔记。','Capture an idea or write up a meeting.')}</p>`}
       <div class="row">${link('#learning/blog',tr('全部随笔','All posts'),'btn btn--sm')+link('#learning/conference',title('conference'),'btn btn--sm')}</div></section>
       <section class="panel"><div class="panel__head"><h3 class="panel__title">Quiz Ledger</h3>${link('#home',tr('去刷题 →','Practice →'),'linkbtn')}</div>
       <p class="account-note">${h(QL.ui.semester==='private'?tr('私有题库','Private banks'):tr('公共题库','Public banks'))} · ${courses.length}${tr(' 门课程',' courses')} · ${summary.total}${tr(' 道题',' questions')}</p>
       <div class="row">${link('#quiz',tr('本轮作答','Current round'),'btn btn--sm')+link('#wrong',tr('复习错题','Mistakes'),'btn btn--sm')+link('#stats',tr('统计','Stats'),'btn btn--sm')}</div></section>
     </div>
     <div class="row om-links">${outside('https://outlook.office.com/mail/','Outlook')}${link('/#home','Quiz Ledger ↗','linkbtn')}
     <span class="account-note">${identity()?tr('日历与学习记录仅自己可见。','Your calendar and writing are private.'):tr('使用 Quiz Ledger 账号登录后，可跨设备同步。','Sign in with Quiz Ledger to sync across devices.')}</span></div>`;
    mountMail(root.querySelector('.om-panels'),true);
    if (identity()) showExperiments($('experiment-summary'),true);
    root.onclick=event=>{
      const button=event.target.closest('button');
      if (!button) return;
      if (button.dataset.day) selection=button.dataset.day;
      else if (button.hasAttribute('data-shift')) {
        const shift=Number(button.dataset.shift);
        stringDate.setDate(stringDate.getDate()+shift);
        selection=shift?dayKey(stringDate):today;
      } else return;
      overview(root);
    };
  }

  function learning(root,kind,item) {
    const id=paths()[2]||'';
    root.innerHTML=banner()+`<div class="segmented om-tabs">${['blog','conference'].map(k=>`<button aria-pressed="${k===kind}" data-kind="${k}">${title(k)}</button>`).join('')}</div>
      <div id="omniEditor"></div>`;
    for(const button of root.querySelectorAll('[data-kind]')) button.onclick=()=>{ location.hash='#learning/'+button.dataset.kind; };
    const adapter={root:'#learning/'+kind,note:privateNote(),getItem:()=>item.raw,setItem:(_,raw)=>write(item,raw)};
    renderBlog($('omniEditor'),{lang:QL.lang,id,adapter});
  }
  let calendarListener;
  function calendar(root,item) {
    const [,action,day,key]=paths();
    root.className='om-calendar';
    root.innerHTML=banner()+`<iframe title="${tr('学习日历','Study calendar')}" sandbox="allow-scripts allow-downloads allow-modals allow-forms"></iframe>`;
    const frame=root.querySelector('iframe');
    calendarListener=e=>{
      if (e.source!==frame.contentWindow || e.origin!=='null' || !frame.isConnected) return;
      if (e.data?.type==='calendar-ready') {
        const html=document.documentElement,css=html.style,colors={},fonts={};
        const dark=html.getAttribute('data-paper')==='dark';
        for (const prop of ['display','body','mono']) fonts['--'+prop]=css.getPropertyValue('--'+prop);
        for (const prop of ['bg','ink','a','b','c','d','e']) colors['--p-'+prop]=css.getPropertyValue('--p-'+prop);
        let entry='';
        try {entry=decodeURIComponent(key||'');} catch {}
        frame.contentWindow.postMessage({type:'calendar-init',lang:QL.lang,colors,dark,fonts,action,day,entry,value:JSON.parse(item.raw)},'*');
      }
      if (e.data?.type==='calendar-palette') location.hash='#palette';
      if (e.data?.type==='calendar-open' && action) history.replaceState(null,'','#calendar');
      if (e.data?.type==='calendar-save' && typeof e.data.text==='string') {
        try {
          const v=JSON.parse(e.data.text);
          if (v.v!==2 || !Array.isArray(v.entries) || !Array.isArray(v.categories)) return;
          write(item,e.data.text);
        } catch {}
      }
    };
    addEventListener('message',calendarListener);
    frame.src='calendar.html';
  }
  async function mounted(name) {
    const ticket=++generation;
    selectSection(name);
    researchNavigation(paths(),identity()?.uid);
    closeExperiments?.();
    closeExperiments=null;
    if (name!=='research') {
      $('view').classList.remove('rs-view');
      if (researchModule) void researchModule.exitResearch();
    }
    closeMail();
    if (calendarListener) { removeEventListener('message',calendarListener); calendarListener=null; }
    document.title=QL.t(name==='detail'?'detail.title':'nav.'+name)+' · Omni';
    if (identity()) {
      homepage ||= setupHomepage();
      homepage.links();
    }
    if (name==='account') {
      const host=document.querySelector('#view .account');
      if (host) {
        const note=document.createElement('p');
        note.className='account-note';
        note.textContent=tr('Omni 与 Quiz Ledger 共用账号、密码、UID 和练习进度。','Omni and Quiz Ledger share your account, password, UID and practice history.');
        host.prepend(note);
        const message=mailCallback();
        if (message) {
          const warning=document.createElement('p');
          warning.className='account-error';
          warning.setAttribute('role','alert');
          warning.textContent=message;
          note.after(warning);
        }
        const anchor=host.querySelector('.panel')||note;
        mountMail(anchor,false);
        if (identity()) {
          const panel=document.createElement('section');
          panel.className='panel';
          panel.id='homepage-panel';
          anchor.after(panel);
          homepage.mount();
        }
      }
    }
    const root=$('omniContent');
    if (!root) { showStatus();return; }
    if (name==='experiments') {
      showExperiments(root,false);
      showStatus();
      return;
    }
    if (name==='research') { showStatus();return showResearch(root,ticket); }
    if (name==='profile') {
      root.classList.add('account');
      root.innerHTML='<section class="panel" id="homepage-panel"></section>';
      homepage.mount();
      showStatus();
      return;
    }
    const kind=paths()[1]==='conference'?'conference':'blog';
    try {
      const items=await Promise.all((name==='overview'?kinds:[name==='calendar'?'calendar':kind]).map(load));
      if (ticket!==generation || !root.isConnected) return;
      if (name==='overview') overview(root);
      if (name==='learning') learning(root,kind,items[0]);
      if (name==='calendar') calendar(root,items[0]);
      showStatus();
    } catch (error) {
      if (ticket!==generation) return;
      root.innerHTML=`<div class="banner" role="alert"><p>${tr('读取失败，未覆盖现有记录。','Unable to load. Your records are unchanged. ')}${h(error.message)}</p><button class="btn">${tr('重试','Retry')}</button></div>`;
      root.querySelector('button').onclick=()=>QL.render(true);
    }
  }
  for (const name of ['overview','profile','calendar','learning','experiments','research']) QL.views[name]=()=>stage(name);
  QL.omni={
    navigation:['overview','calendar','learning','research','practice','customize','account'],
    parentPage,
    connect(getUser,api,confirmAction) {
      identity=getUser;request=api;ask=confirmAction||((message)=>window.confirm(message));
      installSections();
    },
    route(hash) {
      if (hash==='/quiz' || hash.startsWith('/quiz/')) return 'home';
      const page=hash.replace(/^\//,'').split('/')[0]||'overview';
      if (Object.hasOwn(sections,page)) return sections[page][0];
      if (['profile','experiments'].includes(page) && !identity?.()) return 'account';
      return page;
    },
    flush,mounted
  };
})(window.QL);
