// Markdown editor for reading notes and standalone documents: source, split, preview
// and reading modes, KaTeX, code, tables, task lists, images, internal links and
// citations, autosave with local drafts, conflict handling, history and export.
import * as R from './api.js';
import { t, esc, el, toast, errorText, dialog, confirmAction, pickFiles, saveState, when, fullscreen } from './ui.js';
import { render, outline } from './markdown.js';
import { citekey, shortCite } from './bibtex.js';
import { makeZip, readZip } from './zip.js';

export function defaultTemplate() {
  return t(`## 1. 研究背景与动机

## 2. 核心研究问题

## 3. 相关工作

## 4. 方法与理论推导

$$
% 关键公式
$$

## 5. 实验设计

## 6. 主要结果

| 指标 | 结果 | 对照 |
| --- | --- | --- |
|  |  |  |

## 7. 创新点与贡献

## 8. 局限性

## 9. 个人思考

## 10. 可复现内容与后续研究方向

- [ ] 复现关键实验
- [ ] 核对数据与代码
`, `## 1. Background and motivation

## 2. Core research question

## 3. Related work

## 4. Method and derivations

$$
% key equation
$$

## 5. Experimental design

## 6. Main results

| Metric | Result | Baseline |
| --- | --- | --- |
|  |  |  |

## 7. Contributions

## 8. Limitations

## 9. My thoughts

## 10. Reproducibility and next steps

- [ ] Reproduce the key experiment
- [ ] Check data and code
`);
}

function fill(text, paper) {
  const b = paper?.body || {};
  return text.replace(/\{\{(\w+)\}\}/g, (all, key) => ({
    title: paper?.title || '', authors: (b.authors || []).join(', '), year: b.year || '', venue: b.venue || '',
    doi: b.doi || '', date: new Date().toISOString().slice(0, 10), cite: paper ? shortCite(paper) : ''
  }[key] ?? all));
}

export const paperNotes = R.paperNotes;

export async function createNote(paperId, { ask = false } = {}) {
  const paper = R.item(paperId);
  const templates = R.items('template');
  let title = t('阅读笔记', 'Reading note'), template = 'default';
  if (ask) {
    const answer = await dialog({ title: t('新建阅读笔记', 'New reading note'),
      body: `<label class="rs-field">${t('标题', 'Title')}<input name="title" required value="${esc(t('精读笔记', 'Close reading'))}"></label>
        <label class="rs-field">${t('模板', 'Template')}<select name="template">
          <option value="default">${t('科研阅读笔记（默认）', 'Research reading note (default)')}</option>
          ${templates.map(x => `<option value="${x.id}" ${x.body?.isDefault ? 'selected' : ''}>${esc(x.title)}</option>`).join('')}
          <option value="blank">${t('空白笔记', 'Blank note')}</option></select></label>
        <p class="panel__note">${t('同一篇文献可以有多篇笔记，例如精读笔记、组会问题和复现记录。', 'A paper can have several notes, e.g. close reading, group meeting questions and a replication log.')}</p>` });
    if (!answer) return null;
    title = answer.title;
    template = answer.template;
  } else {
    const preferred = templates.find(x => x.body?.isDefault);
    if (preferred) template = preferred.id;
  }
  const text = template === 'blank' ? '' : template === 'default' ? defaultTemplate() : fill(R.item(template)?.body?.text || '', paper);
  return R.create('note', { title, parent: paperId || null,
    body: { text: `# ${fill('{{title}}', paper) || title}\n\n> ${fill('{{cite}}', paper)}\n\n` + text, template, links: paperId ? [paperId] : [] } });
}

// Turns references into links. Annotations open the PDF at their page.
export function resolver(context = {}) {
  return (kind, value, frag) => {
    if (kind === 'id') {
      const item = R.item(value);
      if (!item) return null;
      return { href: hrefFor(item, frag), title: item.title, id: item.id };
    }
    if (kind === 'wiki') {
      const lower = value.toLowerCase();
      const item = R.item(value) || R.items().find(i => ['note', 'doc', 'paper', 'notebook'].includes(i.kind) && i.title.toLowerCase() === lower);
      return item ? { href: hrefFor(item), id: item.id, title: item.title } : null;
    }
    if (kind === 'cite') {
      const paper = R.items('paper').find(p => p.body?.citekey === value);
      return paper ? { href: hrefFor(paper), id: paper.id, label: shortCite(paper), title: paper.title } : null;
    }
    return null;
  };
}

export function hrefFor(item, frag) {
  if (!item) return '#';
  if (item.kind === 'paper') return '#/research/paper/' + item.id;
  if (item.kind === 'ink' && (item.meta?.mode || item.body?.mode) === 'pdf') return `#/research/paper/${item.parent}/read/${item.meta?.attachment || item.body?.attachment || ''}`;
  if (item.kind === 'ink' && item.parent) return `#/research/paper/${item.parent}/ink/${item.id}`;
  if (item.kind === 'annotation') return `#/research/paper/${item.parent}/read/${item.body?.attachment || ''}/${item.id}`;
  if (item.kind === 'attachment') return item.body?.mime === 'application/pdf'
    ? `#/research/paper/${item.parent}/read/${item.id}${frag ? '/' + frag : ''}` : '#/research/paper/' + item.parent + '/files';
  if (item.kind === 'note' && item.parent) return `#/research/paper/${item.parent}/notes/${item.id}`;
  if (item.kind === 'project') return '#/research/library/project/' + item.id;
  return `#/research/${item.kind}/${item.id}`;
}

export function preview(node, text, assets = {}) {
  node.innerHTML = render(text, { resolve: resolver(), assets });
  return outline(node);
}

function wrap(area, before, after = before, placeholder = '') {
  const { selectionStart: s, selectionEnd: e, value } = area;
  const inner = value.slice(s, e) || placeholder;
  area.setRangeText(before + inner + after, s, e, 'end');
  area.selectionStart = s + before.length;
  area.selectionEnd = s + before.length + inner.length;
  area.focus();
  area.dispatchEvent(new Event('input', { bubbles: true }));
}

function linePrefix(area, prefix) {
  const { selectionStart: s, value } = area;
  const start = value.lastIndexOf('\n', s - 1) + 1;
  area.setRangeText(prefix, start, start, 'end');
  area.focus();
  area.dispatchEvent(new Event('input', { bubbles: true }));
}

const MODES = [['source', '源码', 'Source'], ['split', '分屏', 'Split'], ['preview', '预览', 'Preview'], ['read', '阅读', 'Read']];

export async function mountEditor(host, id, { compact = false, paperId = null, kind = 'note' } = {}) {
  let item;
  try { item = await R.get(id); }
  catch (error) { host.innerHTML = `<p class="fb fb--bad">${errorText(error)}</p>`; return null; }
  const draft = R.readDraft(id);
  const restored = draft && draft.base === item.version && draft.body?.text !== undefined && draft.body.text !== item.body.text;
  // A draft made on an older version (a conflict left open, then the window closed) is
  // never applied silently: the user can keep it as a copy or discard it.
  let stale = !restored && draft && draft.base < item.version && draft.body?.text !== undefined && draft.body.text !== item.body.text ? draft : null;
  if (stale) stale = R.parkDraft(id, stale);
  else if (draft && !restored) R.clearDraft(id, undefined, draft.key);  // identical to the saved text: nothing to keep
  const saver = R.autosaver(item, { onStatus: status => { saveState(node.querySelector('[data-save]'), status); conflictBanner(status); } });
  let mode = localStorage.getItem('omni.research.mode.' + (compact ? 'pane' : 'page')) || (compact ? 'source' : 'split');
  const linkedPapers = () => (saver.current.body.links || []).map(R.item).filter(x => x?.kind === 'paper');
  const node = el(`<div class="rs-editor ${compact ? 'rs-editor--compact' : ''}" data-mode="${mode}">
    <header class="rs-editor__head">
      <input class="rs-title-input" aria-label="${t('标题', 'Title')}" value="${esc(item.title)}">
      <span class="panel__note rs-save" data-save role="status"></span>
    </header>
    <div class="rs-editor__bar" role="toolbar" aria-label="${t('格式', 'Formatting')}">
      <div class="segmented rs-modes">${MODES.map(([key, zh, en]) => `<button data-mode="${key}" aria-pressed="${mode === key}">${t(zh, en)}</button>`).join('')}</div>
      <span class="rs-sep"></span>
      <button class="rs-tool" data-md="bold" title="${t('加粗', 'Bold')} (⌘B)"><b>B</b></button>
      <button class="rs-tool" data-md="italic" title="${t('斜体', 'Italic')} (⌘I)"><i>I</i></button>
      <button class="rs-tool" data-md="h" title="${t('标题', 'Heading')}">H</button>
      <button class="rs-tool" data-md="list" title="${t('列表', 'List')}">•</button>
      <button class="rs-tool" data-md="task" title="${t('任务', 'Task')}">☐</button>
      <button class="rs-tool" data-md="quote" title="${t('引用', 'Quote')}">❝</button>
      <button class="rs-tool" data-md="code" title="${t('代码块', 'Code block')}">{ }</button>
      <button class="rs-tool" data-md="math" title="${t('公式', 'Math')}">∑</button>
      <button class="rs-tool" data-md="table" title="${t('表格', 'Table')}">▦</button>
      <button class="rs-tool" data-md="image" title="${t('插入图片', 'Insert image')}">🖼</button>
      <button class="rs-tool" data-md="ref" title="${t('插入内部链接', 'Link to an item')}">⇄</button>
      <button class="rs-tool" data-md="cite" title="${t('引用文献', 'Cite a paper')}">@</button>
      <span class="spacer"></span>
      <button class="rs-tool" data-act="toc" title="${t('目录', 'Contents')}">${t('目录', 'TOC')}</button>
      <button class="rs-tool" data-act="history" title="${t('历史版本', 'History')}">${t('历史', 'History')}</button>
      <button class="rs-tool" data-act="export" title="${t('导出', 'Export')}">${t('导出', 'Export')}</button>
      ${compact ? `<a class="rs-tool" href="${hrefFor(item)}" title="${t('在完整页面中打开', 'Open full page')}">↗</a>` :
        `<button class="rs-tool" data-act="full" title="${t('全屏', 'Full screen')}">⤢</button>
         <button class="rs-tool rs-danger" data-act="trash" title="${t('删除', 'Delete')}">🗑</button>`}
    </div>
    <div class="rs-conflict fb fb--ask" hidden><p>${t('这份笔记已在其他窗口或设备中保存了新版本。本页修改尚未保存。', 'A newer version was saved elsewhere. Your changes here are not saved yet.')}</p>
      <button class="btn btn--sm" data-act="copy">${t('另存为副本', 'Save mine as a copy')}</button>
      <button class="btn btn--sm" data-act="theirs">${t('载入新版本', 'Load the newer version')}</button>
      <button class="btn btn--sm btn--danger" data-act="mine">${t('用本页内容覆盖', 'Overwrite with mine')}</button></div>
    ${stale ? `<div class="fb fb--ask rs-stale-draft"><p>${t('发现一份基于旧版本的未保存修改（' + new Date(stale.at).toLocaleString() + '），其他窗口或设备随后保存了新版本。当前显示的是新版本。', 'Found unsaved changes from ' + new Date(stale.at).toLocaleString() + ' made on an older version; a newer version was saved elsewhere. The newer version is shown.')}</p>
      <button class="btn btn--sm" data-act="stale-copy">${t('把旧修改另存为副本', 'Save those changes as a copy')}</button>
      <button class="btn btn--sm" data-act="stale-drop">${t('放弃旧修改', 'Discard them')}</button></div>` : ''}
    ${restored ? `<div class="fb fb--ask rs-restored"><p>${t('已恢复上次未保存的草稿（' + new Date(draft.at).toLocaleString() + '）。', 'Restored an unsaved draft from ' + new Date(draft.at).toLocaleString() + '.')}</p>
      <button class="btn btn--sm" data-act="drop-draft">${t('放弃草稿', 'Discard draft')}</button></div>` : ''}
    ${!compact ? `<div class="rs-links-row"><span class="eyebrow">${t('关联', 'Linked')}</span><span data-linked></span>
      <button class="linkbtn" data-act="link-paper">＋ ${t('关联文献', 'Link a paper')}</button></div>` : ''}
    <div class="rs-editor__body">
      <nav class="rs-toc" hidden aria-label="${t('目录', 'Contents')}"></nav>
      <textarea class="rs-source" spellcheck="false" aria-label="${t('Markdown 源码', 'Markdown source')}"></textarea>
      <article class="rs-preview notes__view rich" aria-label="${t('预览', 'Preview')}"></article>
    </div>
  </div>`);
  host.replaceChildren(node);
  const area = node.querySelector('textarea'), view = node.querySelector('.rs-preview'), toc = node.querySelector('.rs-toc');
  area.value = restored ? draft.body.text : item.body.text || '';
  if (restored) {
    saver.update({ body: { ...item.body, ...draft.body }, ...(draft.title ? { title: draft.title } : {}) });
    // The draft now lives on as this window's draft: remove the one it came from (perhaps a
    // closed window's), then write this window's copy again in case that was the same slot.
    R.clearDraft(id, undefined, draft.key);
    saver.update({});
    if (draft.title) node.querySelector('.rs-title-input').value = draft.title;
  }
  saveState(node.querySelector('[data-save]'), restored ? 'restored' : 'saved');

  let timer;
  const refresh = () => {
    const heads = preview(view, area.value, saver.current.body.assets || {});
    toc.innerHTML = heads.length ? heads.map(h => `<a href="#${h.id}" data-heading="${h.id}" style="--lvl:${h.level}">${esc(h.text)}</a>`).join('') :
      `<p class="panel__note">${t('用 # 标题生成目录。', 'Headings appear here.')}</p>`;
  };
  refresh();
  const renderLinked = () => {
    const slot = node.querySelector('[data-linked]');
    if (slot) slot.innerHTML = linkedPapers().map(p => `<a class="chip" href="#/research/paper/${p.id}">${esc(p.title.slice(0, 50))}</a>`).join(' ') ||
      `<span class="panel__note">${t('无', 'None')}</span>`;
  };
  renderLinked();
  const changed = () => {
    saver.update({ body: { ...saver.current.body, ...(pendingBody || {}), text: area.value } });
    pendingBody = null;
    clearTimeout(timer);
    timer = setTimeout(refresh, 150);
  };
  let pendingBody = null;
  area.addEventListener('input', changed);
  node.querySelector('.rs-title-input').addEventListener('input', e => saver.update({ title: e.target.value }));
  toc.addEventListener('click', e => {
    const a = e.target.closest('[data-heading]');
    if (!a) return;
    e.preventDefault();
    view.querySelector('#' + CSS.escape(a.dataset.heading))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const index = [...toc.querySelectorAll('[data-heading]')].indexOf(a);
    const lines = area.value.split('\n');
    let seen = -1, fence = false;
    for (let i = 0, offset = 0; i < lines.length; offset += lines[i].length + 1, i++) {
      if (/^```/.test(lines[i])) fence = !fence;
      if (!fence && /^ {0,3}#{1,6}\s/.test(lines[i]) && ++seen === index) {
        area.setSelectionRange(offset, offset);
        area.scrollTop = (i / lines.length) * area.scrollHeight - 30;
        break;
      }
    }
  });

  // Keep the preview roughly in step with the source in split mode.
  area.addEventListener('scroll', () => {
    if (mode !== 'split') return;
    const ratio = area.scrollTop / Math.max(1, area.scrollHeight - area.clientHeight);
    view.scrollTop = ratio * (view.scrollHeight - view.clientHeight);
  });

  area.addEventListener('keydown', e => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); wrap(area, '**'); }
    if (mod && e.key.toLowerCase() === 'i') { e.preventDefault(); wrap(area, '*'); }
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saver.flush(); }
    if (e.key === 'Tab') { e.preventDefault(); area.setRangeText('  ', area.selectionStart, area.selectionEnd, 'end'); changed(); }
  });

  async function insertImages(files) {
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue;
      try {
        const stored = await R.upload(file);
        area.setRangeText(`![${file.name.replace(/[\[\]]/g, '')}](omni-file:${stored.sha256})`, area.selectionStart, area.selectionEnd, 'end');
        changed();
      } catch (error) { toast(errorText(error), true); }
    }
  }
  area.addEventListener('paste', e => {
    const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); insertImages(files); }
  });
  area.addEventListener('drop', e => {
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) { e.preventDefault(); insertImages(files); }
  });

  function setMode(next) {
    mode = next;
    node.dataset.mode = mode;
    for (const b of node.querySelectorAll('.rs-modes [data-mode]')) b.setAttribute('aria-pressed', b.dataset.mode === mode);
    try { localStorage.setItem('omni.research.mode.' + (compact ? 'pane' : 'page'), mode); } catch { /* ignore */ }
    if (mode !== 'source') refresh();
  }

  async function pickItem(kinds, title) {
    const answer = await dialog({ title, wide: true,
      body: `<input type="search" name="q" placeholder="${t('搜索标题…', 'Search titles…')}" autocomplete="off">
        <div class="rs-pick" role="listbox"></div><input type="hidden" name="id">`,
      onOpen: dlg => {
        const list = dlg.querySelector('.rs-pick'), q = dlg.querySelector('[name=q]'), hidden = dlg.querySelector('[name=id]');
        const draw = () => {
          const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
          const rows = R.items().filter(i => kinds.includes(i.kind) && i.id !== item.id &&
            words.every(w => (i.title + ' ' + (i.body?.authors || []).join(' ')).toLowerCase().includes(w))).slice(0, 60);
          list.innerHTML = rows.map(i => `<button type="button" class="rs-mini" data-pick="${i.id}"><span>${esc(i.title || t('未命名', 'Untitled'))}</span>
            <small>${{ paper: t('文献', 'Paper'), note: t('笔记', 'Note'), doc: 'Markdown', notebook: 'Notebook', ink: t('手写', 'Ink'), annotation: t('标注', 'Annotation') }[i.kind]}</small></button>`).join('') ||
            `<p class="panel__note">${t('没有匹配项。', 'No matches.')}</p>`;
        };
        draw();
        q.addEventListener('input', draw);
        list.addEventListener('click', e => {
          const b = e.target.closest('[data-pick]');
          if (!b) return;
          hidden.value = b.dataset.pick;
          dlg.querySelector('[value=ok]').click();
        });
      } });
    return answer?.id ? R.item(answer.id) : null;
  }

  function addLinks(ids) {
    const links = [...new Set([...(saver.current.body.links || []), ...ids])];
    pendingBody = { ...(pendingBody || {}), links };
    saver.update({ body: { ...saver.current.body, links, text: area.value } });
    saver.current.body.links = links;
    renderLinked();
  }

  node.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b || !node.contains(b)) return;
    if (b.dataset.mode && b.closest('.rs-modes')) return setMode(b.dataset.mode);
    const md = b.dataset.md, act = b.dataset.act;
    if (md === 'bold') wrap(area, '**', '**', t('加粗', 'bold'));
    if (md === 'italic') wrap(area, '*', '*', t('斜体', 'italic'));
    if (md === 'h') linePrefix(area, '## ');
    if (md === 'list') linePrefix(area, '- ');
    if (md === 'task') linePrefix(area, '- [ ] ');
    if (md === 'quote') linePrefix(area, '> ');
    if (md === 'code') wrap(area, '\n```python\n', '\n```\n', 'print("hello")');
    if (md === 'math') wrap(area, '\n$$\n', '\n$$\n', 'E = mc^2');
    if (md === 'table') wrap(area, '\n| A | B |\n| --- | --- |\n| ', ' |  |\n', '1');
    if (md === 'image') insertImages(await pickFiles({ accept: 'image/*', multiple: true }));
    if (md === 'ref') {
      const target = await pickItem(['paper', 'note', 'doc', 'notebook', 'ink', 'annotation'], t('插入内部链接', 'Link to an item'));
      if (target) { wrap(area, `[${target.title.replace(/[\[\]]/g, '').slice(0, 80) || target.kind}](omni://${target.id}`, ')', ''); addLinks([target.id]); }
    }
    if (md === 'cite') {
      const paper = await pickItem(['paper'], t('引用文献', 'Cite a paper'));
      if (paper) {
        let key = paper.body?.citekey;
        if (!key) {
          key = citekey(paper, new Set(R.items('paper').map(p => p.body?.citekey).filter(Boolean)));
          await R.save({ ...paper, body: { ...paper.body, citekey: key } }).catch(() => {});
        }
        wrap(area, `[@${key}`, ']', '');
        addLinks([paper.id]);
      }
    }
    if (act === 'toc') toc.hidden = !toc.hidden;
    if (act === 'full') fullscreen(node);
    if (act === 'drop-draft') {
      const fresh = await saver.reload();
      area.value = fresh.body.text || '';
      node.querySelector('.rs-title-input').value = fresh.title;
      refresh(); node.querySelector('.rs-restored')?.remove();
    }
    if (act === 'stale-drop') { R.clearDraft(id, undefined, stale.key); node.querySelector('.rs-stale-draft')?.remove(); }
    if (act === 'stale-copy') {
      const copy = await R.create(item.kind, { title: (stale.title || item.title) + t('（未保存的修改）', ' (unsaved changes)'), parent: item.parent,
        body: { ...item.body, ...stale.body } });
      R.clearDraft(id, undefined, stale.key);
      node.querySelector('.rs-stale-draft')?.remove();
      toast(t('已另存为副本：', 'Saved as a copy: ') + copy.title);
    }
    if (act === 'history') showHistory();
    if (act === 'export') exportDoc();
    if (act === 'link-paper') { const p = await pickItem(['paper'], t('关联文献', 'Link a paper')); if (p) addLinks([p.id]); }
    if (act === 'trash' && await confirmAction(t('将此文档移到回收站？', 'Move this document to the trash?'), t('删除', 'Delete'))) {
      await saver.flush(); await R.trash(id); location.hash = item.kind === 'note' && item.parent ? `#/research/paper/${item.parent}/notes` : '#/research/' + (item.kind === 'doc' ? 'docs' : 'notes');
    }
    if (act === 'theirs') {
      if (!await confirmAction(t('载入新版本会丢弃本页未保存的修改。确定？', 'Loading the newer version discards your unsaved changes here. Continue?'), t('载入', 'Load'))) return;
      clearTimeout(timer);
      const fresh = await saver.reload();
      pendingBody = null;
      area.value = fresh.body.text || '';
      node.querySelector('.rs-title-input').value = fresh.title;
      refresh();
      conflictBanner('saved');
    }
    if (act === 'mine') {
      if (!await confirmAction(t('用本页内容覆盖其他窗口保存的新版本？被覆盖的版本仍可在「历史」中找回。', 'Overwrite the newer version with this page? The overwritten version stays in History.'), t('覆盖', 'Overwrite'), true)) return;
      await saver.overwrite();
    }
    if (act === 'copy') {
      const copy = await R.create(item.kind, { title: saver.current.title + t('（副本）', ' (copy)'), parent: item.parent,
        body: { ...saver.current.body, text: area.value } });
      // The copy now holds these edits; the original keeps the newer version untouched.
      await saver.discard();
      toast(t('已另存为副本', 'Saved as a copy'));
      location.hash = hrefFor(copy);
    }
  });

  function conflictBanner(status) {
    node.querySelector('.rs-conflict').hidden = status !== 'conflict';
  }

  async function showHistory() {
    await saver.flush();
    const versions = await R.history(id).catch(() => []);
    const answer = await dialog({ title: t('历史版本', 'Version history'), wide: true,
      body: versions.length ? `<p class="panel__note">${t('每次保存都会留下上一版本，最多保留 40 个。', 'Each save keeps the previous version, up to 40.')}</p>
        <div class="rs-history"><div class="rs-history__list">${versions.map(v => `<label class="rs-radio"><input type="radio" name="version" value="${v.version}">
          <span><b>v${v.version}</b><small>${when(v.saved)} · ${esc(v.title)}</small></span></label>`).join('')}</div>
          <article class="rs-history__view notes__view rich"><p class="panel__note">${t('选择一个版本预览。', 'Choose a version to preview.')}</p></article></div>`
        : `<p>${t('还没有历史版本。', 'No earlier versions yet.')}</p>`,
      ok: versions.length ? t('恢复所选版本', 'Restore this version') : t('关闭', 'Close'), cancel: versions.length ? t('关闭', 'Close') : '',
      onOpen: dlg => dlg.querySelector('.rs-history__list')?.addEventListener('change', async e => {
        const v = await R.history(id, e.target.value);
        preview(dlg.querySelector('.rs-history__view'), v.body.text || '', v.body.assets || {});
      }) });
    if (!answer?.version) return;
    const v = await R.history(id, answer.version);
    area.value = v.body.text || '';
    saver.update({ body: { ...saver.current.body, ...v.body } });
    refresh();
    toast(t('已恢复 v' + answer.version + '，当前内容已存入历史。', 'Restored v' + answer.version + '; the current text is kept in history.'));
  }

  async function exportDoc() {
    await saver.flush();
    const text = area.value;
    const shas = [...new Set([...text.matchAll(/omni-file:([0-9a-f]{64})/g)].map(m => m[1]))];
    const assets = saver.current.body.assets || {};
    const named = Object.entries(assets).filter(([name]) => text.includes(name));
    const base = R.safeName(saver.current.title);
    if (!shas.length && !named.length) return R.download(base + '.md', text, 'text/markdown');
    const files = [];
    let body = text;
    for (const sha of shas) {
      const data = new Uint8Array(await R.readFile(sha));
      const ext = data[0] === 0x89 ? 'png' : data[0] === 0xff ? 'jpg' : data[0] === 0x47 ? 'gif' : 'webp';
      const name = 'images/' + sha.slice(0, 12) + '.' + ext;
      body = body.split('omni-file:' + sha).join(name);
      files.push({ name, data });
    }
    for (const [name, sha] of named) files.push({ name, data: new Uint8Array(await R.readFile(sha)) });
    files.unshift({ name: base + '.md', data: body });
    R.download(base + '.zip', makeZip(files));
    toast(t('已导出 Markdown 与图片（.zip）', 'Exported Markdown with images (.zip)'));
  }

  return {
    get item() { return saver.current; },
    insert(text) {
      if (mode === 'read' || mode === 'preview') setMode(compact ? 'source' : 'split');
      const at = area.selectionStart ?? area.value.length;
      area.setRangeText(text, at, area.selectionEnd ?? at, 'end');
      changed();
      area.focus();
    },
    links: () => saver.current.body.links || [],
    setLinks(list) { addLinks(list); },
    dirty: () => saver.dirty,
    leave: () => { clearTimeout(timer); return saver.flush(); }
  };
}

// ---------- pages ----------

export async function editorPage(root, id, { paperId = null, kind = 'note' } = {}) {
  if (id === 'new') {
    const created = kind === 'doc'
      ? await R.create('doc', { title: t('未命名文档', 'Untitled document'), body: { text: '# ' + t('未命名文档', 'Untitled document') + '\n\n', links: paperId ? [paperId] : [] } })
      : await createNote(paperId);
    history.replaceState(null, '', hrefFor(created));
    id = created.id;
  }
  root.classList.add('rs-editor-page');
  const editor = await mountEditor(root, id, { kind });
  return { leave: () => editor?.leave(), dirty: () => editor?.dirty() };
}

export async function importMarkdown(files, { paperId = null } = {}) {
  const created = [];
  for (const file of files) {
    try {
      if (/\.zip$/i.test(file.name)) {
        const entries = await readZip(await file.arrayBuffer());
        const md = entries.find(e => /\.(md|markdown)$/i.test(e.name));
        if (!md) throw new Error('no_markdown');
        const assets = {};
        for (const entry of entries.filter(e => /\.(png|jpe?g|gif|webp|svg)$/i.test(e.name))) {
          const type = R.guessType(entry.name);
          const stored = await R.upload(new File([entry.data], entry.name, { type }), type);
          assets[entry.name] = stored.sha256;
        }
        const text = new TextDecoder().decode(md.data);
        created.push(await R.create('doc', { title: titleOf(text, md.name), body: { text, assets, source: file.name, links: paperId ? [paperId] : [] } }));
      } else {
        const text = await file.text();
        created.push(await R.create('doc', { title: titleOf(text, file.name), body: { text, source: file.name, links: paperId ? [paperId] : [] } }));
      }
    } catch (error) { toast(file.name + ': ' + errorText(error), true); }
  }
  return created;
}

const titleOf = (text, name) => (/^#\s+(.+)$/m.exec(text)?.[1] || name.replace(/\.(md|markdown|zip)$/i, '').split('/').pop()).slice(0, 200);

export async function notesList(root, { kind = 'note', paper = null } = {}) {
  const isDoc = kind === 'doc';
  let rows = isDoc ? R.items('doc') : paper ? paperNotes(paper.id) : R.items('note');
  rows = rows.sort((a, b) => b.updated - a.updated);
  const pane = el(`<div class="rs-pad stack"><section class="panel">
    <header class="panel__head"><h4 class="panel__title">${isDoc ? t('Markdown 文档', 'Markdown documents') : paper ? t('这篇文献的笔记', 'Notes for this paper') : t('全部阅读笔记', 'All reading notes')}</h4>
      <span class="spacer"></span>
      <input type="search" data-q placeholder="${t('全文搜索笔记…', 'Search note text…')}" aria-label="${t('搜索笔记', 'Search notes')}">
      ${isDoc || paper ? `<button class="btn btn--sm" data-act="import">${t('导入 .md / .zip', 'Import .md / .zip')}</button>` : ''}
      ${isDoc ? `<a class="btn btn--sm btn--solid" href="#/research/doc/new">${t('新建文档', 'New document')}</a>` : ''}
      ${paper ? `<button class="btn btn--sm btn--solid" data-act="new">${t('新建笔记', 'New note')}</button>` : ''}
    </header>
    <div class="rs-list" data-rows>${rows.map(n => `<a class="read-row" href="${hrefFor(n)}">
      <span class="tag">${n.kind === 'doc' ? 'MD' : t('笔记', 'Note')}</span>
      <span class="read-title">${esc(n.title || t('未命名', 'Untitled'))}<small>${esc((n.excerpt || '').slice(0, 120))}${!paper && n.parent && R.item(n.parent) ? ' · ' + esc(R.item(n.parent).title) : ''}</small></span>
      <time class="when">${when(n.updated)}</time></a>`).join('') || `<div class="empty"><p>${isDoc
        ? t('新建或导入 Markdown 文档。文档可通过「关联文献」成为某篇论文的阅读笔记。', 'Create or import Markdown documents. Link one to a paper to use it as a reading note.')
        : t('还没有笔记。打开文献，在「阅读笔记」中新建。', 'No notes yet. Open a paper and add one under Notes.')}</p></div>`}</div>
  </section></div>`);
  root.append(pane);
  let timer;
  const initial = pane.querySelector('[data-rows]').innerHTML;
  pane.querySelector('[data-q]').addEventListener('input', e => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = e.target.value.trim();
      const box = pane.querySelector('[data-rows]');
      if (!q) { box.innerHTML = initial; return; }
      const hits = await R.search(q, isDoc ? ['doc'] : ['note', 'doc']).catch(() => []);
      const allowed = new Set(rows.map(r => r.id));
      box.innerHTML = hits.filter(h => allowed.has(h.id)).map(h => `<a class="read-row" href="${hrefFor(R.item(h.id))}">
        <span class="tag">${h.kind === 'doc' ? 'MD' : t('笔记', 'Note')}</span>
        <span class="read-title">${esc(h.title)}<small>${esc(h.snippet || '')}</small></span></a>`).join('') ||
        `<p class="panel__note">${t('没有找到。', 'No matches.')}</p>`;
    }, 250);
  });
  pane.addEventListener('click', async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'new') { const note = await createNote(paper.id, { ask: true }); if (note) location.hash = hrefFor(note); }
    if (act === 'import') {
      const files = await pickFiles({ accept: '.md,.markdown,.zip,text/markdown', multiple: true });
      const created = await importMarkdown(files, { paperId: paper?.id });
      if (created.length) location.hash = hrefFor(created[0]);
    }
  });
}
