/* Omni cloud workspace. Quiz Ledger supplies authentication, practice, appearance and navigation. */
(function (QL) {
  'use strict';
  const $=id=>document.getElementById(id), h=QL.esc;
  const tr=(zh,en)=>QL.lang==='en'?en:zh;
  const kinds=['calendar','blog','conference'];
  let identity,request,ask,generation=0,selection,homepage;
  const books=new Map();
  let researchModule;
  async function openResearch(ticket,root) {
    if (!identity()) {
      root.innerHTML='<section class="panel"><p>'+tr('登录后即可使用文献库、笔记和 Notebook。','Sign in to use your library, notes and notebooks.')+'</p>'+
        link('#account',tr('登录 / 注册','Sign in / Register'),'btn btn--solid')+'</section>';
      return;
    }
    try {
      const account = identity().uid;
      const mod = await import('/research/index.js');
      if (ticket!==generation || !root.isConnected || account!==identity()?.uid) return;
      researchModule=mod;
      window.omniUser={id:account};
      // Route segments are decoded exactly once here, as the local Omni shell does; the research
      // views (for example the search route) receive plain text and encode it again for requests.
      await mod.research(paths().map(part => { try { return decodeURIComponent(part); } catch { return ''; } }));
    } catch {
      if (root.isConnected) root.textContent=tr('科研工作区加载失败，请刷新重试。','Reload to retry the research workspace.');
    }
  }
  const labels={
    zh:{'app.tagline':'学习与记录','nav.research':'科研','nav.overview':'总览','nav.profile':'个人主页','nav.calendar':'日历','nav.learning':'学习记录','nav.account':'我的账户','nav.practice':'练习','nav.customize':'自定义','nav.history':'练习记录'},
    en:{'app.tagline':'Study & reflection','nav.research':'Research','nav.overview':'Overview','nav.profile':'Homepage','nav.calendar':'Calendar','nav.learning':'Learning log','nav.account':'My account','nav.practice':'Practice','nav.customize':'Customize','nav.quiz':'Answer'}
  };
  for (const lang of ['zh','en']) Object.assign(QL.langs[lang].dict,labels[lang]);

  const sections = {
    practice:['home','search','quiz','wrong','stats','history','rankings','contribute'],
    customize:['palette','fonts']
  };
  const sectionBars = new Map();
  function parentPage(page) {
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
    const sub=name==='research'?tr('文献、阅读与实验','Papers, reading and experiments'):name==='profile'?me.username:name==='overview'?fmtDate(new Date(),{dateStyle:'full'}):name==='calendar'?
      tr('日程、热力图与时间统计','Schedule, heatmap and time reports'):tr('随笔与会议笔记','Blog and conference notes');
    return {title:QL.t('nav.'+name),sub:h(sub),
      right:`<span id="omniSync" role="status" class="panel__note"></span>`+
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
    if (name!=='research') {
      $('view').classList.remove('rs-view');
      if (researchModule) void researchModule.exitResearch();
    }
    closeMail();
    if (calendarListener) { removeEventListener('message',calendarListener); calendarListener=null; }
    document.title=QL.t('nav.'+name)+' · Omni';
    if (name==='detail') document.title=QL.t('detail.title')+' · Omni';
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
    if (name==='research') return openResearch(ticket,root);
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
  for (const name of ['overview','profile','calendar','learning','research']) QL.views[name]=()=>stage(name);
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
      if (page==='profile' && !identity?.()) return 'account';
      return page;
    },
    flush,mounted
  };
})(window.QL);
