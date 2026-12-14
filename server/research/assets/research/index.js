// 科研 / Research: routes, sub-navigation and the hand-off between views. Each view
// returns {leave, dirty}; leave() flushes autosave before the next view opens.
import * as R from './api.js';
import { t, esc, el, toast, errorText, isolate } from './ui.js';
import { overviewView, libraryView, paperHeader, bindPaperHeader, infoView, filesView, importPdfs } from './library.js';
import { currentReader } from './reader.js';
import { hrefFor } from './editor.js';

const SECTIONS = [
  ['overview', '科研总览', 'Overview', ''], ['library', '文献库', 'Library', 'library'], ['notes', '阅读笔记', 'Notes', 'notes'],
  ['docs', 'Markdown 文档', 'Markdown', 'docs'], ['ink', '手写笔记', 'Handwriting', 'ink'], ['notebooks', 'Jupyter Notebook', 'Notebooks', 'notebooks'],
  ['manage', '管理', 'Manage', 'manage']
];
let current = null, version = 0;

export async function flushResearch() {
  await chain;
  return !current?.dirty?.();
}

export function exitResearch() {
  ++version;
  chain = chain.then(leaveResearch);
  return chain;
}

export async function leaveResearch() {
  const view = current;
  current = null;
  document.body.classList.remove('rs-focus');
  try { await view?.leave?.(); } catch (error) { console.warn(error); }
}

addEventListener('beforeunload', event => {
  if (current?.dirty?.()) { event.preventDefault(); event.returnValue = ''; }
});

// Links inside notes: jump within the open PDF when possible, otherwise navigate.
document.addEventListener('click', event => {
  const link = event.target.closest('a.omni-ref[data-ref]');
  if (!link) return;
  const item = R.item(link.dataset.ref);
  if (!item) { event.preventDefault(); toast(t('引用的条目不存在或已删除。', 'The referenced item no longer exists.'), true); return; }
  const reader = currentReader();
  if (item.kind === 'annotation' && reader && reader.attachment.id === item.body?.attachment) {
    event.preventDefault();
    reader.goToAnnotation(item.id);
  } else if (item.kind === 'attachment' && reader && reader.attachment.id === item.id && /^p\d+$/.test(link.dataset.frag || '')) {
    event.preventDefault();
    reader.goToPage(+link.dataset.frag.slice(1));
  } else if (link.getAttribute('href') === '#') {
    event.preventDefault();
    location.hash = hrefFor(item);
  }
});

function frame(section, title) {
  const view = document.getElementById('view');

  view.classList.add('rs-view');
  view.innerHTML = '';
  const root = isolate(el(`<div class="rs-root">
    <nav class="rs-subnav" aria-label="${t('科研', 'Research')}">
      <span class="rs-subnav__title">${t('科研', 'Research')}</span>
      ${SECTIONS.map(([key, zh, en, path]) => `<a href="#/research${path ? '/' + path : ''}" ${section === key ? 'aria-current="page"' : ''}>${t(zh, en)}</a>`).join('')}
      <span class="spacer"></span>
      <form class="rs-global-search" role="search"><input type="search" name="q" placeholder="${t('搜索全部科研资料', 'Search all research')}" aria-label="${t('搜索全部科研资料', 'Search all research')}"></form>
    </nav>
    <div class="rs-stage" tabindex="-1"></div>
  </div>`));
  view.append(root);
  root.querySelector('.rs-global-search').addEventListener('submit', e => {
    e.preventDefault();
    const q = e.target.q.value.trim();
    if (q) location.hash = '#/research/search/' + encodeURIComponent(q);
  });
  document.title = (title || t('科研', 'Research')) + ' · Omni';
  return root.querySelector('.rs-stage');
}

async function searchView(stage, q) {
  // q arrives decoded once by the shell (public/omni.js locally, cloud/workspace.js in the cloud);
  // R.search encodes it once for the request. Decoding it again here would corrupt queries with %.
  q = String(q || '');
  const box = document.querySelector('.rs-global-search [name=q]');
  if (box && !box.value) box.value = q;
  const hits = (await R.search(q).catch(() => [])).filter(h => R.item(h.id));
  const label = { paper: t('文献', 'Paper'), note: t('笔记', 'Note'), doc: 'Markdown', notebook: 'Notebook', annotation: t('标注', 'Annotation'),
    attachment: t('附件', 'File'), template: t('模板', 'Template'), ink: t('手写', 'Ink') };
  const gap = R.state.search?.missing || 0;
  stage.append(el(`<div class="rs-pad"><section class="panel"><header class="panel__head"><h4 class="panel__title">${t('搜索：', 'Search: ')}${esc(q)}</h4>
    <span class="panel__note">${hits.length}</span></header>
    ${gap ? `<p class="fb fb--ask rs-search-gap">${t(`科研库空间有限，${gap} 个条目的正文暂未编入搜索，只能按标题找到。资料本身完整，可正常打开和备份。`,
      `Storage is limited: the text of ${gap} item(s) is not in the search index yet, so they are found by title only. The items themselves are complete and can be opened and backed up.`)}
      <a class="linkbtn" href="#/research/manage">${t('管理搜索索引', 'Manage the search index')}</a></p>` : ''}
    ${hits.map(h => `<a class="read-row" href="${hrefFor(R.item(h.id))}"><span class="tag">${label[h.kind] || h.kind}</span>
      <span class="read-title">${esc(h.title || t('未命名', 'Untitled'))}<small>${esc(h.snippet || '')}</small></span></a>`).join('') ||
      `<p class="panel__note">${t('没有找到。', 'No matches.')}</p>`}</section></div>`));
}

// Routes run one at a time: a view that is still opening finishes (and is left) before
// the next one starts, so two readers never share the page. Superseded routes are skipped.
let chain = Promise.resolve();
export function research(parts) {
  const token = ++version;
  chain = chain.then(() => token === version ? show(parts, token) : null).catch(error => console.error(error));
  return chain;
}

async function show(parts, token) {
  await leaveResearch();
  if (token !== version) return;
  const [, sub = '', a = '', b = '', ...rest] = parts;
  const section = { '': 'overview', library: 'library', paper: 'library', notes: 'notes', note: 'notes', docs: 'docs', doc: 'docs',
    ink: 'ink', notebooks: 'notebooks', notebook: 'notebooks', manage: 'manage', search: 'overview' }[sub] || 'overview';
  const stage = frame(section);
  try {
    await R.load(true);
  } catch (error) {
    stage.append(el(`<div class="rs-pad"><p class="fb fb--bad" role="alert">${t('无法读取科研资料：', 'Could not load research data: ')}${esc(errorText(error))}</p></div>`));
    return;
  }
  if (token !== version) return;
  let view = null;
  try {
    if (!sub) await overviewView(stage);
    else if (sub === 'library') await libraryView(stage, a || 'all', b || '');  // the shell already decoded each segment
    else if (sub === 'search') await searchView(stage, a);
    else if (sub === 'paper') view = await paperView(stage, a, b || 'info', rest);
    else if (sub === 'notes') { const { notesList } = await import('./editor.js'); await notesList(stage, { kind: 'note' }); }
    else if (sub === 'docs') { const { notesList } = await import('./editor.js'); await notesList(stage, { kind: 'doc' }); }
    else if (sub === 'note' || sub === 'doc') { const { editorPage } = await import('./editor.js'); view = await editorPage(stage, a, { kind: sub }); }
    else if (sub === 'ink' && a) { const { inkPagesView } = await import('./ink.js'); view = await inkPagesView(stage, a, { paperId: b || null }); }
    else if (sub === 'ink') inkList(stage);
    else if (sub === 'notebooks') { const { notebooksList } = await import('./notebook.js'); notebooksList(stage); }
    else if (sub === 'notebook') { const { notebookView } = await import('./notebook.js'); view = await notebookView(stage, a || 'new', { paperId: b || null }); }
    else if (sub === 'manage') { const { manageView } = await import('./manage.js'); await manageView(stage); }
    else stage.append(el(`<p class="fb fb--bad">${t('页面不存在。', 'Page not found.')}</p>`));
  } catch (error) {
    console.error(error);
    stage.append(el(`<div class="rs-pad"><p class="fb fb--bad" role="alert">${esc(errorText(error))}</p></div>`));
  }
  if (token !== version) { await view?.leave?.(); return; }
  current = view;
}

async function paperView(stage, id, tab, rest) {
  const paper = R.item(id);
  if (!paper || paper.kind !== 'paper') {
    stage.append(el(`<div class="rs-pad"><div class="empty"><p>${t('找不到这篇文献，它可能已被删除。', 'This paper could not be found. It may have been deleted.')}</p>
      <a class="btn" href="#/research/library">${t('返回文献库', 'Back to the library')}</a></div></div>`));
    return null;
  }
  document.title = paper.title + ' · Omni';
  const head = el(paperHeader(paper, tab));
  stage.append(head);
  bindPaperHeader(head, paper, () => research(['research', 'paper', id, tab, ...rest]));
  const body = el('<div class="rs-paper-body"></div>');
  stage.append(body);
  stage.classList.toggle('rs-stage--fill', tab === 'read' || (tab === 'notes' && rest[0]) || (tab === 'ink' && rest[0]));
  if (tab === 'info') infoView(body, paper, rest[0] === 'edit');
  else if (tab === 'files') filesView(body, paper);
  else if (tab === 'read') { const { readerView } = await import('./reader.js'); return readerView(body, paper, rest[0], rest.slice(1)); }
  else if (tab === 'notes') {
    const { notesList, editorPage } = await import('./editor.js');
    if (rest[0]) return editorPage(body, rest[0] === 'new' ? 'new' : rest[0], { paperId: paper.id });
    await notesList(body, { paper });
  } else if (tab === 'ink') {
    const { inkPagesView } = await import('./ink.js');
    if (rest[0]) return inkPagesView(body, rest[0], { paperId: paper.id });
    inkList(body, paper);
  } else if (tab === 'notebooks') {
    const { notebooksList } = await import('./notebook.js');
    notebooksList(body, { paper });
  }
  return null;
}

function inkList(stage, paper = null) {
  const rows = (paper ? R.children(paper.id, 'ink') : R.items('ink')).sort((a, b) => b.updated - a.updated);
  const href = i => i.meta?.mode === 'pdf' && i.parent ? `#/research/paper/${i.parent}/read/${i.meta.attachment || ''}` :
    paper ? `#/research/paper/${paper.id}/ink/${i.id}` : '#/research/ink/' + i.id;
  stage.append(el(`<div class="rs-pad stack"><section class="panel">
    <header class="panel__head"><h4 class="panel__title">${paper ? t('手写批注', 'Handwriting') : t('手写笔记', 'Handwritten notes')}</h4><span class="spacer"></span>
      <a class="btn btn--sm btn--solid" href="${paper ? `#/research/paper/${paper.id}/ink/new` : '#/research/ink/new'}">${t('新建手写页', 'New page')}</a></header>
    ${rows.map(i => `<a class="read-row" href="${href(i)}"><span class="tag">${i.meta?.mode === 'pdf' ? 'PDF' : t('手写页', 'Pages')}</span>
      <span class="read-title">${esc(i.title)}${!paper && i.parent && R.item(i.parent) ? `<small>${esc(R.item(i.parent).title)}</small>` : ''}</span>
      <time class="when">${new Date(i.updated * 1000).toLocaleDateString()}</time></a>`).join('') ||
      `<div class="empty"><p>${t('可在 PDF 阅读器中直接书写，也可新建独立手写页。支持鼠标、触控和 Apple Pencil 压感。', 'Write directly on PDFs in the reader, or create standalone pages. Mouse, touch and Apple Pencil pressure are supported.')}</p></div>`}
  </section></div>`));
}

export { importPdfs };
