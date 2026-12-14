// PDF reader: continuous pages, thumbnails, outline, search, zoom, highlights,
// underlines, comments, ink on the page, saved reading position and a resizable
// notes pane. The PDF file itself is never changed.
import * as R from './api.js';
import { t, esc, el, toast, errorText, splitter, fullscreen, dialog } from './ui.js';
import { open, pdfjs, pageText } from './pdf.js';
import { InkLayer, inkToolbar, tools, resolveInkConflict, annotatedPdf } from './ink.js';
import { mountEditor, createNote, paperNotes } from './editor.js';
import { roleLabel } from './library.js';

const COLORS = { yellow: 'rgba(255, 214, 10, .42)', green: 'rgba(76, 175, 80, .35)', blue: 'rgba(66, 133, 244, .32)',
  pink: 'rgba(233, 30, 99, .3)', purple: 'rgba(156, 39, 176, .3)' };

let active = null; // the reader currently on screen, for links clicked in notes
export const currentReader = () => active;

class PdfPane {
  constructor(host, attachment, { annotate = true, zoom = 0, onPage = () => {}, onSelect = () => {}, onAnnotation = () => {} } = {}) {
    this.host = host;
    this.attachment = attachment;
    this.annotate = annotate;
    this.onPage = onPage;
    this.onSelect = onSelect;
    this.onAnnotation = onAnnotation;
    this.scale = zoom; // 0: fit the width once the first page is known
    this.pages = [];
    this.texts = new Map();
    this.annotations = [];
    this.inkItem = null;
    this.inkLayers = new Map();
    this.renderQueue = new Set();
    this.version = 0;
  }

  async open() {
    this.host.innerHTML = `<div class="rs-pdf__pages" tabindex="0"><p class="panel__note rs-loading">${t('正在打开 PDF…', 'Opening PDF…')}</p></div>`;
    this.scroller = this.host.querySelector('.rs-pdf__pages');
    this.task = open(R.fileUrl(this.attachment.body.sha256));
    try {
      this.doc = await this.task.promise;
    } catch (error) {
      this.scroller.innerHTML = `<div class="fb fb--bad" role="alert">${t('无法打开此 PDF：文件可能已损坏或受密码保护。原文件仍可下载。', 'This PDF cannot be opened: it may be damaged or password-protected. You can still download the file.')}
        <a class="linkbtn" href="${R.fileUrl(this.attachment.body.sha256, this.attachment.body.name)}" download>${t('下载', 'Download')}</a></div>`;
      throw error;
    }
    const first = await this.doc.getPage(1);
    this.base = first.getViewport({ scale: 1 });
    const fit = Math.min(1.6, Math.max(0.4, (this.scroller.clientWidth - 36) / this.base.width));
    // A zoom saved on a larger screen would overflow a phone: fit the width there.
    // Judge by the screen, not by the PDF pane: a narrow split pane on a desktop keeps the user's zoom.
    if (!this.scale || (matchMedia('(max-width: 860px)').matches && this.scale > fit)) this.scale = fit;
    this.scroller.innerHTML = '';
    for (let n = 1; n <= this.doc.numPages; n++) {
      const page = el(`<div class="rs-page" data-page="${n}" aria-label="${t('第 ' + n + ' 页', 'Page ' + n)}">
        <canvas class="rs-page__canvas"></canvas><div class="textLayer"></div><div class="rs-hl-layer"></div>
        <canvas class="rs-ink-layer"></canvas><span class="rs-pageno">${n}</span></div>`);
      page.size = { width: this.base.width, height: this.base.height };
      this.pages.push(page);
      this.scroller.append(page);
    }
    this.layout();
    this.observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) this.render(+entry.target.dataset.page);
    }, { root: this.scroller, rootMargin: '600px 0px' });
    for (const page of this.pages) this.observer.observe(page);
    let ticking;
    this.scroller.addEventListener('scroll', () => {
      if (ticking) return;
      ticking = requestAnimationFrame(() => { ticking = null; this.onPage(this.current()); });
    });
    if (this.annotate) this.bindSelection();
    return this.doc;
  }

  layout() {
    this.version++; // renders still running at the old scale are dropped
    for (const page of this.pages) {
      page.style.width = page.size.width * this.scale + 'px';
      page.style.height = page.size.height * this.scale + 'px';
      page.style.setProperty('--total-scale-factor', this.scale);
      page.style.setProperty('--scale-factor', this.scale);
      page.style.setProperty('--scale-round-x', '1px');
      page.style.setProperty('--scale-round-y', '1px');
      page.rendered = null;
    }
  }

  async render(n) {
    const page = this.pages[n - 1];
    const version = this.version, scale = this.scale, key = n + ':' + version;
    if (!page || page.rendered === scale || this.renderQueue.has(key)) return;
    this.renderQueue.add(key);
    try {
      const pdfPage = await this.doc.getPage(n);
      if (version !== this.version) return;
      const viewport = pdfPage.getViewport({ scale });
      const raw = pdfPage.getViewport({ scale: 1 });
      if (raw.width !== page.size.width || raw.height !== page.size.height) {
        page.size = { width: raw.width, height: raw.height };
        page.style.width = viewport.width + 'px';
        page.style.height = viewport.height + 'px';
      }
      const canvas = page.querySelector('.rs-page__canvas');
      const ratio = window.devicePixelRatio || 1;
      const scratch = document.createElement('canvas');
      scratch.width = Math.floor(viewport.width * ratio);
      scratch.height = Math.floor(viewport.height * ratio);
      await pdfPage.render({ canvas: scratch, canvasContext: scratch.getContext('2d'), viewport,
        transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null, annotationMode: pdfjs.AnnotationMode.ENABLE }).promise;
      if (version !== this.version) return;
      canvas.width = scratch.width;
      canvas.height = scratch.height;
      canvas.style.width = viewport.width + 'px';
      canvas.style.height = viewport.height + 'px';
      canvas.getContext('2d').drawImage(scratch, 0, 0);
      const textLayer = page.querySelector('.textLayer');
      textLayer.replaceChildren();
      const layer = new pdfjs.TextLayer({ textContentSource: pdfPage.streamTextContent(), container: textLayer, viewport });
      await layer.render();
      if (version !== this.version) return;
      page.rendered = scale;
      this.drawAnnotations(n);
      this.mountInk(n);
      if (this.query) this.markMatches(page);
      page.dispatchEvent(new CustomEvent('rendered'));
    } catch (error) {
      if (error?.name !== 'RenderingCancelledException') console.warn(error);
    } finally {
      this.renderQueue.delete(key);
    }
  }

  setScale(scale) {
    const { page, top } = this.current();
    this.scale = Math.min(4, Math.max(0.4, scale));
    this.layout();
    for (const layer of this.inkLayers.values()) layer.setScale(this.scale);
    this.goTo(page, top);
    for (const p of this.pages) {
      const box = p.getBoundingClientRect(), host = this.scroller.getBoundingClientRect();
      if (box.bottom > host.top - 600 && box.top < host.bottom + 600) this.render(+p.dataset.page);
    }
  }

  fitWidth() { this.setScale((this.scroller.clientWidth - 36) / this.base.width); }

  current() {
    const top = this.scroller.scrollTop;
    for (const page of this.pages) {
      if (page.offsetTop + page.offsetHeight > top + 8) {
        return { page: +page.dataset.page, top: Math.max(0, (top - page.offsetTop) / page.offsetHeight) };
      }
    }
    return { page: 1, top: 0 };
  }

  goTo(n, top = 0) {
    const page = this.pages[Math.min(this.pages.length, Math.max(1, n)) - 1];
    if (!page) return;
    this.scroller.scrollTop = page.offsetTop + top * page.offsetHeight - (top ? 0 : 8);
    this.render(+page.dataset.page);
  }

  // ---------- annotations ----------

  drawAnnotations(n) {
    const page = this.pages[n - 1];
    const layer = page?.querySelector('.rs-hl-layer');
    if (!layer) return;
    layer.replaceChildren(...this.annotations.filter(a => a.body.page === n).flatMap(a => {
      const parts = (a.body.rects || []).map(([x, y, w, h]) => {
        const div = el(`<div class="rs-hl rs-hl--${a.body.type || 'highlight'}" data-ann="${a.id}" title="${esc(a.body.comment || a.body.quote || '')}"></div>`);
        Object.assign(div.style, { left: x * this.scale + 'px', top: y * this.scale + 'px', width: w * this.scale + 'px', height: h * this.scale + 'px',
          '--hl': COLORS[a.body.color] || COLORS.yellow });
        return div;
      });
      if (a.body.comment || a.body.type === 'note') {
        const [x, y] = a.body.rects?.[0] || [a.body.x || 20, a.body.y || 20];
        const pin = el(`<button class="rs-pin" data-ann="${a.id}" aria-label="${t('批注', 'Comment')}" title="${esc(a.body.comment || '')}">✎</button>`);
        Object.assign(pin.style, { left: Math.max(0, x * this.scale - 18) + 'px', top: y * this.scale + 'px' });
        parts.push(pin);
      }
      return parts;
    }));
  }

  flash(annotationId) {
    for (const node of this.host.querySelectorAll(`[data-ann="${CSS.escape(annotationId)}"]`)) {
      node.classList.remove('is-flash');
      void node.offsetWidth;
      node.classList.add('is-flash');
    }
  }

  async goToAnnotation(id) {
    const a = this.annotations.find(x => x.id === id);
    if (!a) return false;
    const page = this.pages[a.body.page - 1];
    const y = (a.body.rects?.[0]?.[1] || 0) / page.size.height;
    this.goTo(a.body.page, Math.max(0, y - 0.08));
    const done = () => this.flash(id);
    if (page.rendered === this.scale) done();
    else page.addEventListener('rendered', done, { once: true });
    return true;
  }

  selectionInfo() {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    const node = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
    const page = node?.closest?.('.rs-page');
    if (!page || !this.host.contains(page)) return null;
    const box = page.getBoundingClientRect();
    const rects = [...range.getClientRects()].filter(r => r.width > 1 && r.height > 1)
      .map(r => [(r.left - box.left) / this.scale, (r.top - box.top) / this.scale, r.width / this.scale, r.height / this.scale]);
    // Merge rectangles on the same line so a highlight is one band per line.
    const lines = [];
    for (const r of rects.sort((a, b) => a[1] - b[1] || a[0] - b[0])) {
      const line = lines.find(l => Math.abs(l[1] - r[1]) < r[3] * 0.5 && r[0] <= l[0] + l[2] + 6);
      if (line) { const right = Math.max(line[0] + line[2], r[0] + r[2]); line[0] = Math.min(line[0], r[0]); line[2] = right - line[0]; line[3] = Math.max(line[3], r[3]); }
      else lines.push([...r]);
    }
    const quote = selection.toString().replace(/\s+/g, ' ').trim();
    if (!quote || !lines.length) return null;
    const last = range.getBoundingClientRect();
    return { page: +page.dataset.page, rects: lines.map(r => r.map(v => +v.toFixed(2))), quote, anchor: last };
  }

  bindSelection() {
    let timer;
    const check = () => {
      clearTimeout(timer);
      timer = setTimeout(() => this.onSelect(this.selectionInfo()), 120);
    };
    this.scroller.addEventListener('mouseup', check);
    this.scroller.addEventListener('keyup', check);
    this.scroller.addEventListener('touchend', check);
    document.addEventListener('selectionchange', this.selectionHandler = () => {
      if (document.getSelection()?.isCollapsed) this.onSelect(null);
      else check();
    });
    this.scroller.addEventListener('click', e => {
      const hit = e.target.closest('[data-ann]');
      if (hit && document.getSelection()?.isCollapsed) this.onAnnotation(hit.dataset.ann, hit);
    });
  }

  // ---------- ink ----------

  mountInk(n) {
    const page = this.pages[n - 1];
    if (!this.annotate || !page) return;
    let layer = this.inkLayers.get(n);
    if (!layer) {
      const strokes = this.inkItem?.body?.pages?.[n] || [];
      layer = new InkLayer(page.querySelector('.rs-ink-layer'), { width: page.size.width, height: page.size.height, strokes,
        onChange: s => this.onInk(n, s) });
      this.inkLayers.set(n, layer);
      page.querySelector('.rs-ink-layer').addEventListener('pointerdown', () => { this.activeInk = layer; }, true);
    }
    layer.setScale(this.scale);
  }

  // ---------- search ----------

  async text(n) {
    if (!this.texts.has(n)) this.texts.set(n, pageText(await this.doc.getPage(n)).catch(() => ''));
    return this.texts.get(n);
  }

  async search(query, onHit) {
    this.query = query.trim().toLowerCase();
    for (const page of this.pages) this.markMatches(page);
    if (!this.query) return [];
    const hits = [];
    const token = ++this.searchToken || (this.searchToken = 1);
    for (let n = 1; n <= this.doc.numPages; n++) {
      if (token !== this.searchToken) return hits;
      const text = (await this.text(n)).replace(/\s+/g, ' ');
      const lower = text.toLowerCase();
      let i = lower.indexOf(this.query);
      while (i !== -1 && hits.length < 500) {
        const hit = { page: n, snippet: text.slice(Math.max(0, i - 40), i + this.query.length + 60), at: i };
        hits.push(hit);
        onHit?.(hit);
        i = lower.indexOf(this.query, i + this.query.length);
      }
    }
    return hits;
  }

  markMatches(page) {
    for (const span of page.querySelectorAll('.textLayer span')) {
      span.classList.toggle('rs-match', !!this.query && span.textContent.toLowerCase().includes(this.query));
    }
  }

  destroy() {
    this.observer?.disconnect();
    document.removeEventListener('selectionchange', this.selectionHandler);
    for (const layer of this.inkLayers.values()) layer.destroy();
    this.task?.destroy();
  }
}

// ---------- reader view ----------

export async function readerView(root, paper, attachmentId, extra = []) {
  const files = R.children(paper.id, 'attachment').filter(a => a.body?.mime === 'application/pdf');
  const attachment = files.find(a => a.id === attachmentId) || files.find(a => a.id === paper.body?.primary) || files[0];
  if (!attachment) {
    root.append(el(`<div class="rs-pad"><div class="empty"><p>${t('这篇文献还没有 PDF。', 'This paper has no PDF yet.')}</p>
      <a class="btn btn--solid" href="#/research/paper/${paper.id}/files">${t('上传 PDF', 'Upload a PDF')}</a></div></div>`));
    return {};
  }
  if (extra[0] === 'compare') return compareView(root, paper, attachment, R.item(extra[1]));
  const target = extra[0] || '';
  const view = el(`<div class="rs-reader">
    <div class="rs-reader__bar" role="toolbar" aria-label="${t('阅读工具', 'Reader tools')}">
      <button class="rs-tool" data-act="side" title="${t('侧栏', 'Sidebar')}" aria-label="${t('侧栏', 'Sidebar')}">☰</button>
      ${files.length > 1 ? `<select data-file aria-label="${t('选择 PDF', 'Choose PDF')}">${files.map(f => `<option value="${f.id}" ${f.id === attachment.id ? 'selected' : ''}>${esc(f.body.label || roleLabel(f.body.role))} · ${esc(f.body.name.slice(0, 30))}</option>`).join('')}</select>` : ''}
      <span class="rs-pager"><button class="rs-tool" data-act="prev" aria-label="${t('上一页', 'Previous page')}">‹</button>
        <input data-page inputmode="numeric" aria-label="${t('页码', 'Page')}" value="1"><span data-total>/ …</span>
        <button class="rs-tool" data-act="next" aria-label="${t('下一页', 'Next page')}">›</button></span>
      <span class="rs-zoom"><button class="rs-tool" data-act="out" aria-label="${t('缩小', 'Zoom out')}">−</button>
        <button class="rs-tool rs-zoom__value" data-act="fit" title="${t('适合宽度', 'Fit width')}">100%</button>
        <button class="rs-tool" data-act="in" aria-label="${t('放大', 'Zoom in')}">+</button></span>
      <span class="rs-ink-slot"></span>
      <span class="spacer"></span>
      <input type="search" data-search placeholder="${t('在 PDF 中搜索', 'Search in PDF')}" aria-label="${t('在 PDF 中搜索', 'Search in PDF')}">
      <button class="rs-tool" data-act="notes" aria-pressed="true" title="${t('笔记分屏', 'Notes pane')}">${t('笔记', 'Notes')}</button>
      <button class="rs-tool" data-act="export-pdf" title="${t('导出带批注的 PDF（高亮、下划线和笔迹写成标准 PDF 批注，原文件不变）', 'Export a PDF with highlights, underlines and ink as standard annotations; the original is unchanged')}">${t('导出批注版', 'Export annotated')}</button>
      <button class="rs-tool" data-act="focus" title="${t('专注模式', 'Focus mode')}">${t('专注', 'Focus')}</button>
      <button class="rs-tool" data-act="full" title="${t('全屏', 'Full screen')}">⤢</button>
    </div>
    <div class="rs-reader__body rs-split">
      <div class="rs-pdf">
        <aside class="rs-pdf__side">
          <div class="segmented rs-side-tabs">
            <button data-side="thumbs" aria-pressed="true">${t('缩略图', 'Pages')}</button>
            <button data-side="outline" aria-pressed="false">${t('目录', 'Outline')}</button>
            <button data-side="marks" aria-pressed="false">${t('批注', 'Marks')}</button>
            <button data-side="results" aria-pressed="false">${t('搜索', 'Search')}</button>
          </div>
          <div class="rs-side-body"></div>
        </aside>
        <div class="rs-pdf__main"></div>
      </div>
      <div class="rs-split__handle"></div>
      <div class="rs-notes-pane"></div>
    </div>
    <div class="rs-selmenu" hidden role="menu">
      ${Object.keys(COLORS).map(c => `<button class="rs-swatch" data-hl="${c}" style="--sw:${COLORS[c]}" aria-label="${t('高亮', 'Highlight')} ${c}"></button>`).join('')}
      <button class="rs-tool" data-sel="underline">${t('下划线', 'Underline')}</button>
      <button class="rs-tool" data-sel="comment">${t('批注', 'Comment')}</button>
      <button class="rs-tool" data-sel="quote">${t('插入笔记', 'Quote in note')}</button>
      <button class="rs-tool" data-sel="copy">${t('复制', 'Copy')}</button>
    </div>
  </div>`);
  root.append(view);
  // On narrow screens the PDF gets the whole height until a note is opened.
  if (matchMedia('(max-width: 860px)').matches) {
    view.classList.add('no-notes');
    view.querySelector('[data-act=notes]').setAttribute('aria-pressed', 'false');
  }
  const body = view.querySelector('.rs-reader__body');
  const split = splitter(body, 'reader', { initial: 0.6, min: 0.25, max: 0.85 });
  const notesPane = view.querySelector('.rs-notes-pane');
  const menu = view.querySelector('.rs-selmenu');
  let selection = null, editor = null, saveTimer = null, inkSaver = null, sideMode = 'thumbs', last = null;

  const saved = await R.position(attachment.id);
  const pane = new PdfPane(view.querySelector('.rs-pdf__main'), attachment, {
    zoom: saved.zoom || 0,
    onPage: ({ page, top }) => {
      last = { page, top };
      const input = view.querySelector('[data-page]');
      if (document.activeElement !== input) input.value = page;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => R.savePosition(attachment.id, { page, top: +top.toFixed(4), zoom: +pane.scale.toFixed(3) }).catch(() => {}), 700);
      highlightThumb(page);
    },
    onSelect: info => {
      selection = info;
      if (!info) { menu.hidden = true; return; }
      const box = view.getBoundingClientRect();
      menu.hidden = false;
      menu.style.left = Math.min(box.width - menu.offsetWidth - 8, Math.max(8, info.anchor.left - box.left)) + 'px';
      menu.style.top = Math.max(48, info.anchor.bottom - box.top + 8) + 'px';
    },
    onAnnotation: (id, node) => annotationMenu(id, node)
  });

  // Ink lives in one item per PDF, keyed by page. It is created on the first stroke.
  const inkItem = R.children(paper.id, 'ink').find(i => i.meta?.attachment === attachment.id || i.body?.attachment === attachment.id);
  if (inkItem) pane.inkItem = await R.get(inkItem.id);
  let creatingInk = null;
  pane.onInk = async (page, strokes) => {
    if (!inkSaver) {
      if (!pane.inkItem) {
        // Strokes drawn while the item is being created wait for the same item.
        creatingInk ||= R.create('ink', { title: t('PDF 笔迹 · ', 'PDF ink · ') + (attachment.body.name || ''), parent: paper.id,
          body: { mode: 'pdf', attachment: attachment.id, pages: {}, links: [attachment.id] } });
        pane.inkItem = await creatingInk;
      }
      if (inkSaver) return pane.onInk(page, strokes);
      inkSaver = R.autosaver(pane.inkItem, { delay: 800, onStatus: s => {
        if (s !== 'conflict') return;
        setTimeout(() => resolveInkConflict(inkSaver, merged => {
          pane.inkItem = { ...pane.inkItem, body: merged };
          for (const [n, layer] of pane.inkLayers) layer.replaceStrokes(merged.pages[n] || []);
        }).catch(error => toast(errorText(error), true)));
      } });
    }
    const pages = { ...inkSaver.current.body.pages, [page]: strokes };
    if (!strokes.length) delete pages[page];
    inkSaver.update({ body: { ...inkSaver.current.body, pages } });
  };

  const annotations = async () => {
    const list = R.children(paper.id, 'annotation').filter(a => a.body?.attachment === attachment.id);
    pane.annotations = list;
    for (const page of pane.pages) if (page.rendered) pane.drawAnnotations(+page.dataset.page);
    if (sideMode === 'marks') showSide('marks');
  };

  try {
    await pane.open();
  } catch (error) {
    return { leave: () => {} };
  }
  active = { pane, paper, attachment, goToAnnotation: id => pane.goToAnnotation(id), goToPage: n => pane.goTo(n) };
  view.querySelector('[data-total]').textContent = '/ ' + pane.doc.numPages;
  await annotations();

  // Restore the last position, or open at the requested annotation or page.
  view.querySelector('.rs-zoom__value').textContent = Math.round(pane.scale * 100) + '%';
  if (/^p\d+$/.test(target)) pane.goTo(+target.slice(1));
  else if (target && pane.annotations.some(a => a.id === target)) pane.goToAnnotation(target);
  else if (saved.page) pane.goTo(saved.page, saved.top || 0);
  else pane.goTo(1);

  const paperNow = R.item(paper.id);
  if ((paperNow.body?.status || 'unread') === 'unread') R.save({ ...paperNow, body: { ...paperNow.body, status: 'reading' } }).catch(() => {});

  // ---------- sidebar ----------
  const side = view.querySelector('.rs-side-body');
  let thumbObserver;
  function highlightThumb(page) {
    for (const node of side.querySelectorAll('[data-thumb]')) node.classList.toggle('is-current', +node.dataset.thumb === page);
  }
  async function showSide(mode) {
    sideMode = mode;
    for (const b of view.querySelectorAll('[data-side]')) b.setAttribute('aria-pressed', b.dataset.side === mode);
    thumbObserver?.disconnect();
    if (mode === 'thumbs') {
      side.innerHTML = pane.pages.map(p => `<button class="rs-thumb" data-thumb="${p.dataset.page}" aria-label="${t('第 ' + p.dataset.page + ' 页', 'Page ' + p.dataset.page)}">
        <canvas width="${Math.round(p.size.width * 0.18)}" height="${Math.round(p.size.height * 0.18)}"></canvas><span>${p.dataset.page}</span></button>`).join('');
      thumbObserver = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting || entry.target.done) continue;
          entry.target.done = true;
          const canvas = entry.target.querySelector('canvas');
          pane.doc.getPage(+entry.target.dataset.thumb).then(page =>
            page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: page.getViewport({ scale: 0.18 }) }).promise).catch(() => {});
        }
      }, { root: side });
      for (const node of side.querySelectorAll('.rs-thumb')) thumbObserver.observe(node);
      highlightThumb(pane.current().page);
    }
    if (mode === 'outline') {
      const outline = await pane.doc.getOutline().catch(() => null);
      const tree = items => `<ul>${items.map((item, i) => `<li><button class="rs-outline" data-dest='${esc(JSON.stringify(item.dest))}'>${esc(item.title)}</button>${item.items?.length ? tree(item.items) : ''}</li>`).join('')}</ul>`;
      side.innerHTML = outline?.length ? tree(outline) : `<p class="panel__note">${t('此 PDF 没有目录。', 'This PDF has no outline.')}</p>`;
    }
    if (mode === 'marks') {
      const list = pane.annotations.slice().sort((a, b) => a.body.page - b.body.page);
      side.innerHTML = list.map(a => `<button class="rs-mark" data-goto-ann="${a.id}">
        <span class="rs-mark__swatch" style="--sw:${COLORS[a.body.color] || COLORS.yellow}"></span>
        <span><small>${t('第 ' + a.body.page + ' 页', 'p. ' + a.body.page)}</small>${esc((a.body.quote || '').slice(0, 140))}
        ${a.body.comment ? `<em>${esc(a.body.comment)}</em>` : ''}</span></button>`).join('') ||
        `<p class="panel__note">${t('选中文字即可高亮、划线或批注。', 'Select text to highlight, underline or comment.')}</p>`;
    }
    if (mode === 'results') {
      side.innerHTML = `<p class="panel__note">${pane.query ? t('正在搜索…', 'Searching…') : t('在上方输入要查找的文字。', 'Type in the search box above.')}</p>`;
    }
  }
  showSide('thumbs');
  view.querySelector('.rs-side-tabs').addEventListener('click', e => { const b = e.target.closest('[data-side]'); if (b) showSide(b.dataset.side); });
  side.addEventListener('click', async e => {
    const thumb = e.target.closest('[data-thumb]');
    if (thumb) pane.goTo(+thumb.dataset.thumb);
    const mark = e.target.closest('[data-goto-ann]');
    if (mark) pane.goToAnnotation(mark.dataset.gotoAnn);
    const hit = e.target.closest('[data-hit]');
    if (hit) pane.goTo(+hit.dataset.hit);
    const out = e.target.closest('[data-dest]');
    if (out) {
      try {
        let dest = JSON.parse(out.dataset.dest);
        if (typeof dest === 'string') dest = await pane.doc.getDestination(dest);
        if (Array.isArray(dest)) {
          const index = typeof dest[0] === 'object' ? await pane.doc.getPageIndex(dest[0]) : dest[0];
          const top = dest[1]?.name === 'XYZ' && dest[3] != null ? Math.max(0, 1 - dest[3] / pane.pages[index].size.height) : 0;
          pane.goTo(index + 1, top);
        }
      } catch { toast(t('无法跳转到该目录项。', 'Could not open this outline entry.'), true); }
    }
  });

  // ---------- toolbar ----------
  view.querySelector('.rs-ink-slot').append(inkToolbar(() => pane.activeInk || pane.inkLayers.get(pane.current().page), { compact: true }));
  const pageInput = view.querySelector('[data-page]');
  pageInput.addEventListener('change', () => { pane.goTo(parseInt(pageInput.value, 10) || 1); pageInput.blur(); });
  let searchTimer;
  view.querySelector('[data-search]').addEventListener('input', e => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      await showSide('results');
      side.innerHTML = '';
      const hits = await pane.search(e.target.value, hit => {
        if (side.children.length < 300) side.append(el(`<button class="rs-mark" data-hit="${hit.page}"><span><small>${t('第 ' + hit.page + ' 页', 'p. ' + hit.page)}</small>${esc(hit.snippet)}</span></button>`));
      });
      if (!hits.length) side.innerHTML = `<p class="panel__note">${e.target.value.trim() ? t('没有找到。扫描件没有文字层时无法搜索。', 'No matches. Scanned pages without a text layer cannot be searched.') : ''}</p>`;
      else pane.goTo(hits[0].page);
    }, 300);
  });
  view.querySelector('.rs-reader__bar').addEventListener('click', e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const zoom = s => { pane.setScale(s); view.querySelector('.rs-zoom__value').textContent = Math.round(pane.scale * 100) + '%'; };
    if (act === 'prev') pane.goTo(pane.current().page - 1);
    if (act === 'next') pane.goTo(pane.current().page + 1);
    if (act === 'in') zoom(pane.scale * 1.15);
    if (act === 'out') zoom(pane.scale / 1.15);
    if (act === 'fit') { pane.fitWidth(); view.querySelector('.rs-zoom__value').textContent = Math.round(pane.scale * 100) + '%'; }
    if (act === 'side') view.classList.toggle('no-side');
    if (act === 'notes') {
      const off = view.classList.toggle('no-notes');
      e.target.setAttribute('aria-pressed', !off);
    }
    if (act === 'focus') document.body.classList.toggle('rs-focus');
    if (act === 'full') fullscreen(view);
    if (act === 'export-pdf') exportAnnotated(e.target.closest('[data-act]'));
  });
  view.querySelector('[data-file]')?.addEventListener('change', e => { location.hash = `#/research/paper/${paper.id}/read/${e.target.value}`; });
  view.querySelector('.rs-pdf__pages').addEventListener('keydown', e => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) return;
    if (e.key === 'ArrowRight') pane.goTo(pane.current().page + 1);
    if (e.key === 'ArrowLeft') pane.goTo(pane.current().page - 1);
  });

  async function exportAnnotated(button) {
    button.disabled = true;
    try {
      await inkSaver?.flush();
      const ink = (inkSaver?.current || pane.inkItem)?.body?.pages || {};
      const bytes = await annotatedPdf(await R.readFile(attachment.body.sha256), { ink, marks: pane.annotations.map(a => a.body), colors: COLORS });
      const name = (attachment.body.name || 'paper.pdf').replace(/\.pdf$/i, '');
      R.download(R.safeName(name) + t('-批注版', '-annotated') + '.pdf', bytes, 'application/pdf');
      toast(t('已导出批注版 PDF', 'Exported the annotated PDF'));
    } catch (error) { toast(errorText(error), true); }
    finally { button.disabled = false; }
  }

  // ---------- selection actions ----------
  async function annotate(type, color = 'yellow', comment = '') {
    if (!selection) return null;
    const info = selection;
    menu.hidden = true;
    document.getSelection()?.removeAllRanges();
    try {
      const a = await R.create('annotation', { parent: paper.id, title: info.quote.slice(0, 120),
        body: { attachment: attachment.id, page: info.page, rects: info.rects, quote: info.quote, type, color, comment, created: Date.now() } });
      await annotations();
      return a;
    } catch (error) { toast(errorText(error), true); return null; }
  }
  menu.addEventListener('mousedown', e => e.preventDefault());
  menu.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.hl) await annotate('highlight', b.dataset.hl);
    if (b.dataset.sel === 'underline') await annotate('underline', 'blue');
    if (b.dataset.sel === 'copy') { await navigator.clipboard?.writeText(selection?.quote || '').catch(() => {}); menu.hidden = true; }
    if (b.dataset.sel === 'comment') {
      const info = selection;
      const answer = await dialog({ title: t('添加批注', 'Add comment'), body: `<blockquote class="rs-quote">${esc(info.quote)}</blockquote>
        <label class="rs-field">${t('批注', 'Comment')}<textarea name="comment" rows="4" required></textarea></label>` });
      if (answer) { selection = info; await annotate('highlight', 'yellow', answer.comment); }
    }
    if (b.dataset.sel === 'quote') {
      const info = selection;
      const a = await annotate('highlight', 'yellow');
      if (a) await insertQuote(a, info);
    }
  });

  async function ensureEditor() {
    view.classList.remove('no-notes');
    view.querySelector('[data-act=notes]').setAttribute('aria-pressed', 'true');
    if (editor?.item) return editor;
    const note = await createNote(paper.id);
    await showNote(note.id);
    return editor;
  }

  async function insertQuote(annotation, info) {
    const ed = await ensureEditor();
    const quote = info.quote.length > 1200 ? info.quote.slice(0, 1200) + '…' : info.quote;
    ed.insert(`\n> ${quote.replace(/\n/g, ' ')}\n> — [${t('原文第 ' + info.page + ' 页', 'p. ' + info.page)}](omni://${annotation.id})\n\n`);
    const links = new Set(ed.links());
    links.add(annotation.id);
    links.add(paper.id);
    ed.setLinks([...links]);
    toast(t('已插入笔记', 'Quoted in the note'));
  }

  async function annotationMenu(id) {
    const a = R.item(id);
    if (!a) return;
    const answer = await dialog({ title: t('第 ' + a.body.page + ' 页的标注', 'Annotation on page ' + a.body.page),
      body: `<blockquote class="rs-quote">${esc(a.body.quote || '')}</blockquote>
        <label class="rs-field">${t('批注', 'Comment')}<textarea name="comment" rows="4">${esc(a.body.comment || '')}</textarea></label>
        <label class="rs-field">${t('颜色', 'Color')}<select name="color">${Object.keys(COLORS).map(c => `<option ${a.body.color === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
        <label class="rs-field">${t('样式', 'Style')}<select name="type"><option value="highlight" ${a.body.type !== 'underline' ? 'selected' : ''}>${t('高亮', 'Highlight')}</option>
          <option value="underline" ${a.body.type === 'underline' ? 'selected' : ''}>${t('下划线', 'Underline')}</option></select></label>
        <label class="rs-check"><input type="checkbox" name="quote"> ${t('插入当前笔记', 'Quote in the current note')}</label>
        <label class="rs-check"><input type="checkbox" name="remove"> ${t('删除此标注', 'Delete this annotation')}</label>`,
      ok: t('保存', 'Save') });
    if (!answer) return;
    try {
      if (answer.remove) { await R.trash(id); await annotations(); return; }
      await R.save({ ...a, body: { ...a.body, comment: answer.comment, color: answer.color, type: answer.type } });
      await annotations();
      if (answer.quote) await insertQuote(R.item(id), { quote: a.body.quote, page: a.body.page });
    } catch (error) { toast(errorText(error), true); }
  }

  // ---------- notes pane ----------
  async function showNote(id) {
    await editor?.leave?.();
    editor = null;
    const all = paperNotes(paper.id), notes = all.filter(n => n.kind === 'note'), docs = all.filter(n => n.kind === 'doc');
    const option = n => `<option value="${n.id}" ${n.id === id ? 'selected' : ''}>${esc(n.title || t('未命名', 'Untitled'))}</option>`;
    notesPane.innerHTML = `<header class="rs-notes-head">
      <select data-note aria-label="${t('选择笔记', 'Choose a note')}">
        ${notes.length ? `<optgroup label="${t('阅读笔记', 'Reading notes')}">${notes.map(option).join('')}</optgroup>` : ''}
        ${docs.length ? `<optgroup label="${t('关联的 Markdown 文档', 'Linked Markdown documents')}">${docs.map(option).join('')}</optgroup>` : ''}
        ${all.length ? '' : `<option value="">${t('（还没有笔记）', '(no notes yet)')}</option>`}</select>
      <button class="btn btn--sm" data-new-note>${t('新建笔记', 'New note')}</button></header><div class="rs-notes-body"></div>`;
    notesPane.querySelector('[data-note]').addEventListener('change', e => e.target.value && showNote(e.target.value));
    notesPane.querySelector('[data-new-note]').addEventListener('click', async () => {
      const note = await createNote(paper.id, { ask: true });
      if (note) showNote(note.id);
    });
    const host = notesPane.querySelector('.rs-notes-body');
    if (!id) {
      host.innerHTML = `<div class="empty"><p>${t('选中 PDF 中的文字并点「插入笔记」，会自动创建笔记。', 'Select text and choose “Quote in note” to start a note.')}</p></div>`;
      return;
    }
    editor = await mountEditor(host, id, { compact: true, paperId: paper.id });
  }
  const recent = paperNotes(paper.id)[0];
  await showNote(recent?.id);
  view.dataset.ready = '1';

  return {
    leave: async () => {
      if (active?.pane === pane) active = null;
      document.body.classList.remove('rs-focus');
      clearTimeout(saveTimer);
      // The view may already be detached here, so use the last position seen while visible.
      const { page, top } = last || pane.current();
      await Promise.all([R.savePosition(attachment.id, { page, top: +top.toFixed(4), zoom: +pane.scale.toFixed(3) }).catch(() => {}),
        editor?.leave?.(), inkSaver?.flush()]);
      tools.set({ tool: 'none' });
      pane.destroy();
    },
    dirty: () => editor?.dirty?.() || inkSaver?.dirty
  };
}

async function compareView(root, paper, original, annotated) {
  if (!annotated) { root.append(el(`<p class="fb fb--bad">${t('找不到要对照的版本。', 'Version not found.')}</p>`)); return {}; }
  const view = el(`<div class="rs-reader rs-compare">
    <div class="rs-reader__bar"><a class="linkbtn" href="#/research/paper/${paper.id}/files">← ${t('附件', 'Files')}</a>
      <span class="spacer"></span><label class="rs-check"><input type="checkbox" checked data-sync> ${t('同步翻页', 'Scroll together')}</label></div>
    <div class="rs-reader__body rs-split">
      <div class="rs-compare__pane"><h4 class="eyebrow">${t('原文', 'Original')} · ${esc(original.body.name)}</h4><div class="rs-pdf__main"></div></div>
      <div class="rs-split__handle"></div>
      <div class="rs-compare__pane"><h4 class="eyebrow">${esc(annotated.body.label || t('批注版', 'Annotated'))} · ${esc(annotated.body.name)}</h4><div class="rs-pdf__main"></div></div>
    </div></div>`);
  root.append(view);
  splitter(view.querySelector('.rs-split'), 'compare', { initial: 0.5 });
  const [a, b] = view.querySelectorAll('.rs-pdf__main');
  let syncing = false;
  const sync = from => to => pos => {
    if (syncing || !view.querySelector('[data-sync]').checked) return;
    syncing = true;
    to.goTo(pos.page, pos.top);
    requestAnimationFrame(() => { syncing = false; });
  };
  const left = new PdfPane(a, original, { annotate: false });
  const right = new PdfPane(b, annotated, { annotate: false });
  left.onPage = sync(left)(right);
  right.onPage = sync(right)(left);
  await Promise.all([left.open(), right.open()]).catch(() => {});
  for (const p of [left, right]) { if (p.doc) p.goTo(1); }
  return { leave: () => { left.destroy(); right.destroy(); } };
}
