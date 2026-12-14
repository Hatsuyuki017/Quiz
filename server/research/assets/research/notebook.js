// Jupyter-compatible notebooks (nbformat 4) with a real Python kernel (Pyodide) in a
// sandboxed frame. Code never runs in the Omni server. Imported notebooks are never
// executed automatically; every run has a time limit and the kernel can be restarted.
import * as R from './api.js';
import { t, esc, el, toast, errorText, saveState, confirmAction, dialog, pickFiles, size, when, fullscreen } from './ui.js';
import { render, highlight } from './markdown.js';
import { sanitize } from './sanitize.js';

function runtimeIndex() { return new URL('__RUNTIME_PATH__', location.origin).href; }

const running = new WeakSet();
const cellId = () => Math.random().toString(36).slice(2, 10);
export function blankNotebook() {
  return {
    nbformat: 4, nbformat_minor: 5,
    metadata: { kernelspec: { name: 'python3', display_name: 'Python 3 (Pyodide)', language: 'python' },
      language_info: { name: 'python', file_extension: '.py', mimetype: 'text/x-python' } },
    cells: [
      { id: cellId(), cell_type: 'markdown', metadata: {}, source: t('# 复现实验\n\n记录目的、参数和结论。', '# Replication\n\nRecord the goal, parameters and conclusion.') },
      { id: cellId(), cell_type: 'code', metadata: {}, execution_count: null, outputs: [],
        source: 'import numpy as np\nimport matplotlib.pyplot as plt\n\nx = np.linspace(0, 2 * np.pi, 200)\nplt.plot(x, np.sin(x))\nplt.title("sin(x)")\nplt.show()' }
    ]
  };
}

const src = cell => Array.isArray(cell.source) ? cell.source.join('') : String(cell.source ?? '');
const joinText = v => Array.isArray(v) ? v.join('') : String(v ?? '');

// Normalize an imported .ipynb. Outputs are kept for viewing; nothing is executed.
export function parseNotebook(text) {
  const nb = JSON.parse(text);
  if (!nb || typeof nb !== 'object' || !Array.isArray(nb.cells) || (nb.nbformat || 4) < 4) throw new Error('invalid_notebook');
  nb.nbformat = 4;
  nb.nbformat_minor = Math.max(5, nb.nbformat_minor || 0);
  nb.metadata = nb.metadata || {};
  nb.cells = nb.cells.filter(c => c && ['code', 'markdown', 'raw'].includes(c.cell_type)).map(c => ({
    id: typeof c.id === 'string' && /^[\w-]{1,64}$/.test(c.id) ? c.id : cellId(), cell_type: c.cell_type,
    metadata: c.metadata || {}, source: src(c),
    ...(c.cell_type === 'code' ? { execution_count: c.execution_count ?? null, outputs: Array.isArray(c.outputs) ? c.outputs : [] } : {})
  }));
  return nb;
}

export function serializeNotebook(nb, extra = {}) {
  return JSON.stringify({ ...nb, metadata: { ...nb.metadata, omni: extra }, cells: nb.cells.map(c => ({ ...c,
    source: c.source.split(/(?<=\n)/) })) }, null, 1) + '\n';
}

// ---------- kernel ----------

class Kernel {
  constructor(onEvent) {
    this.onEvent = onEvent;
    this.state = 'off';
    this.pending = new Map();
    this.handler = event => {
      if (!this.frame || event.source !== this.frame.contentWindow) return;
      const msg = event.data || {};
      if (msg.type === 'ready') { this.env = msg.env; this.setState('idle'); this.readyResolve?.(); }
      else if (msg.type === 'fatal') { this.setState('dead'); this.readyReject?.(new Error(msg.error)); for (const p of this.pending.values()) p.done({ ok: false, ename: 'KernelError', evalue: msg.error, traceback: [] }); this.pending.clear(); }
      else if (msg.type === 'files-ready') this.filesResolve?.();
      else if (msg.type === 'file') this.fileResolve?.(msg);
      else if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        if (msg.type === 'done') { this.pending.delete(msg.id); clearTimeout(p.timer); if (!this.pending.size) this.setState('idle'); p.done(msg); }
        else p.event(msg);
      }
    };
    addEventListener('message', this.handler);
  }

  setState(state) { this.state = state; this.onEvent({ type: 'state', state }); }

  async start(files = []) {
    if (this.ready) return this.ready;
    const index = await runtimeIndex();
    this.setState('starting');
    this.frame = document.createElement('iframe');
    // allow-scripts only: an opaque origin without cookies, storage, forms or popups.
    this.frame.setAttribute('sandbox', 'allow-scripts');
    this.frame.className = 'rs-kernel-frame';
    this.frame.title = 'Python kernel';
    this.frame.src = new URL('kernel.html', index).href + '#index=' + encodeURIComponent(index);
    document.body.append(this.frame);
    this.ready = new Promise((resolve, reject) => { this.readyResolve = resolve; this.readyReject = reject; });
    const timeout = setTimeout(() => this.readyReject?.(new Error('kernel_start_timeout')), 180000);
    try { await this.ready; } catch (error) { this.stop(); throw error; } finally { clearTimeout(timeout); }
    if (files.length) await this.load(files);
    return this.ready;
  }

  async load(files) {
    if (!files.length) return;
    const done = new Promise(resolve => { this.filesResolve = resolve; });
    this.frame.contentWindow.postMessage({ type: 'files', files }, '*', files.map(f => f.buffer));
    await done;
  }

  async readResult(name) {
    const got = new Promise(resolve => { this.fileResolve = resolve; });
    this.frame.contentWindow.postMessage({ type: 'read', name }, '*');
    const msg = await got;
    if (msg.error) throw new Error(msg.error);
    return msg.buffer;
  }

  run(code, { timeout, onEvent }) {
    const id = cellId();
    this.setState('busy');
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.restart('timeout');
        resolve({ ok: false, ename: 'TimeoutError', evalue: t(`运行超过 ${timeout} 秒，内核已重启。`, `Ran longer than ${timeout} s; the kernel was restarted.`), traceback: [] });
      }, timeout * 1000);
      this.pending.set(id, { done: resolve, event: onEvent, timer });
      this.frame.contentWindow.postMessage({ type: 'run', id, code }, '*');
    });
  }

  // Interrupting a WebAssembly kernel means stopping it; saved code and outputs remain.
  stop() {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.done({ ok: false, ename: 'KeyboardInterrupt', evalue: t('已中断，内核已重启。', 'Interrupted; the kernel was restarted.'), traceback: [] }); }
    this.pending.clear();
    this.frame?.remove();
    this.frame = null;
    this.ready = null;
    this.setState('off');
  }

  restart() { this.stop(); }

  destroy() { this.stop(); removeEventListener('message', this.handler); }
}

// ---------- outputs ----------

function outputNode(output) {
  if (output.output_type === 'stream') {
    return el(`<pre class="rs-out rs-out--${output.name === 'stderr' ? 'err' : 'text'}">${esc(joinText(output.text))}</pre>`);
  }
  if (output.output_type === 'error') {
    const tb = (output.traceback || []).map(l => joinText(l).replace(/\x1b\[[0-9;]*m/g, '')).join('');
    return el(`<pre class="rs-out rs-out--err"><b>${esc(output.ename)}: ${esc(output.evalue)}</b>\n${esc(tb)}</pre>`);
  }
  const data = output.data || {};
  const box = el('<div class="rs-out rs-out--rich"></div>');
  if (data['image/png']) box.append(el(`<img alt="" src="data:image/png;base64,${joinText(data['image/png']).replace(/[^A-Za-z0-9+/=]/g, '')}">`));
  else if (data['image/jpeg']) box.append(el(`<img alt="" src="data:image/jpeg;base64,${joinText(data['image/jpeg']).replace(/[^A-Za-z0-9+/=]/g, '')}">`));
  else if (data['image/svg+xml']) box.append(el(`<img alt="" src="data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(joinText(data['image/svg+xml']))))}">`));
  else if (data['text/html']) box.append(sanitize(joinText(data['text/html'])));
  else if (data['text/latex']) { box.classList.add('rich'); box.innerHTML = window.QL.md(joinText(data['text/latex'])); }
  else if (data['text/markdown']) { box.classList.add('rich', 'notes__view'); box.innerHTML = render(joinText(data['text/markdown'])); }
  else if (data['application/json']) box.append(el(`<pre>${esc(joinText(data['application/json']))}</pre>`));
  else if (data['text/plain'] !== undefined) box.append(el(`<pre>${esc(joinText(data['text/plain']))}</pre>`));
  return box;
}

// ---------- view ----------

export async function notebookView(root, id, { paperId = null } = {}) {
  if (id === 'new') {
    const nb = await R.create('notebook', { title: t('复现实验', 'Replication'), parent: null,
      body: { notebook: blankNotebook(), links: paperId ? [paperId] : [], data: [], timeout: 120 } });
    history.replaceState(null, '', '#/research/notebook/' + nb.id);
    id = nb.id;
  }
  let item;
  try { item = await R.get(id); } catch (error) { root.innerHTML = `<p class="fb fb--bad">${errorText(error)}</p>`; return {}; }
  const nb = item.body.notebook || blankNotebook();
  const saver = R.autosaver(item, { delay: 1200, onStatus: s => saveState(view.querySelector('[data-save]'), s) });
  let counter = Math.max(0, ...nb.cells.map(c => c.execution_count || 0));
  let selected = nb.cells[0]?.id;
  let runAllToken = 0;
  const kernel = new Kernel(event => { if (event.type === 'state') showState(event.state); });

  const view = el(`<div class="rs-notebook">
    <header class="rs-toolbar rs-nb-head">
      <input class="rs-title-input" value="${esc(item.title)}" aria-label="${t('标题', 'Title')}">
      <span class="rs-kernel" data-kernel>${t('内核未启动', 'Kernel off')}</span>
      <span class="panel__note" data-save></span><span class="spacer"></span>
      <button class="btn btn--sm" data-act="import">${t('导入 .ipynb', 'Import .ipynb')}</button>
      <button class="btn btn--sm" data-act="export">${t('导出 .ipynb', 'Export .ipynb')}</button>
      <button class="btn btn--sm btn--ghost" data-act="full">${t('全屏', 'Full screen')}</button>
      <button class="btn btn--sm btn--danger" data-act="trash">${t('删除', 'Delete')}</button>
    </header>
    <div class="rs-nb-bar" role="toolbar" aria-label="${t('Notebook 工具', 'Notebook tools')}">
      <button class="rs-tool" data-act="run" title="Shift+Enter">▶ ${t('运行', 'Run')}</button>
      <button class="rs-tool" data-act="run-all">⏵⏵ ${t('全部运行', 'Run all')}</button>
      <button class="rs-tool" data-act="stop">■ ${t('中断', 'Interrupt')}</button>
      <button class="rs-tool" data-act="restart">↻ ${t('重启内核', 'Restart')}</button>
      <button class="rs-tool" data-act="restart-all">↻⏵ ${t('重启并全部运行', 'Restart & run all')}</button>
      <span class="rs-sep"></span>
      <button class="rs-tool" data-act="add-code">＋ ${t('代码', 'Code')}</button>
      <button class="rs-tool" data-act="add-md">＋ Markdown</button>
      <button class="rs-tool" data-act="clear">${t('清除输出', 'Clear outputs')}</button>
      <span class="spacer"></span>
      <label class="rs-check" title="${t('单个单元格的最长运行时间', 'Longest time a cell may run')}">${t('时限', 'Limit')}
        <input type="number" data-timeout min="5" max="3600" value="${item.body.timeout || 120}" aria-label="${t('秒', 'seconds')}"> s</label>
    </div>
    <div class="rs-nb-layout">
      <div class="rs-cells" role="list"></div>
      <aside class="rs-nb-side stack">
        <section class="panel"><header class="panel__head"><h4 class="panel__title">${t('关联', 'Links')}</h4>
          <button class="linkbtn" data-act="link">＋</button></header><div data-links></div></section>
        <section class="panel"><header class="panel__head"><h4 class="panel__title">${t('实验数据', 'Data files')}</h4>
          <button class="linkbtn" data-act="add-data">＋</button></header>
          <div data-files></div><p class="panel__note">${t('运行时复制到 /data/。结果文件写入 results/ 后可保存。', 'Copied to /data/ when the kernel starts. Write outputs to results/ to save them.')}</p>
          <div data-results></div></section>
        <section class="panel"><header class="panel__head"><h4 class="panel__title">${t('运行环境', 'Environment')}</h4></header><div data-env></div></section>
      </aside>
    </div>
  </div>`);
  root.append(view);
  const cellsNode = view.querySelector('.rs-cells');

  function showState(state) {
    const labels = { off: t('内核未启动', 'Kernel off'), starting: t('正在启动 Python…', 'Starting Python…'), idle: t('空闲', 'Idle'),
      busy: t('运行中', 'Busy'), dead: t('内核已停止', 'Kernel stopped') };
    const node = view.querySelector('[data-kernel]');
    node.textContent = 'Python · ' + labels[state];
    node.dataset.state = state;
  }

  const persist = () => saver.update({ body: { ...saver.current.body, notebook: nb } });

  function cellNode(cell) {
    const node = el(`<section class="rs-cell rs-cell--${cell.cell_type}" role="listitem" data-cell="${cell.id}" aria-selected="${cell.id === selected}">
      <div class="rs-cell__gutter"><span class="rs-prompt">${cell.cell_type === 'code' ? `[${running.has(cell) ? '*' : cell.execution_count ?? ' '}]` : 'MD'}</span></div>
      <div class="rs-cell__main">
        <div class="rs-cell__tools">
          <button class="rs-tool" data-cell-act="run" title="${t('运行', 'Run')}">▶</button>
          <select data-cell-type aria-label="${t('单元格类型', 'Cell type')}"><option value="code" ${cell.cell_type === 'code' ? 'selected' : ''}>${t('代码', 'Code')}</option>
            <option value="markdown" ${cell.cell_type === 'markdown' ? 'selected' : ''}>Markdown</option><option value="raw" ${cell.cell_type === 'raw' ? 'selected' : ''}>Raw</option></select>
          <button class="rs-tool" data-cell-act="up" aria-label="${t('上移', 'Move up')}">↑</button>
          <button class="rs-tool" data-cell-act="down" aria-label="${t('下移', 'Move down')}">↓</button>
          <button class="rs-tool" data-cell-act="below" aria-label="${t('在下方插入', 'Insert below')}">＋</button>
          <button class="rs-tool rs-danger" data-cell-act="delete" aria-label="${t('删除单元格', 'Delete cell')}">✕</button>
        </div>
        <div class="rs-code"><pre class="rs-code__hl" aria-hidden="true"></pre><textarea spellcheck="false" aria-label="${t('单元格内容', 'Cell source')}"></textarea></div>
        <div class="rs-md notes__view rich" hidden></div>
        <div class="rs-outputs" aria-live="polite"></div>
      </div></section>`);
    const area = node.querySelector('textarea'), hl = node.querySelector('.rs-code__hl'), md = node.querySelector('.rs-md');
    area.value = src(cell);
    const paint = () => {
      hl.innerHTML = (cell.cell_type === 'code' ? highlight(area.value, 'python') : esc(area.value)) + '\n';
      area.style.height = 'auto';
      area.style.height = Math.max(44, area.scrollHeight) + 'px';
    };
    requestAnimationFrame(paint);
    const showMd = editing => {
      const isMd = cell.cell_type === 'markdown';
      md.hidden = !isMd || editing;
      node.querySelector('.rs-code').hidden = isMd && !editing;
      if (isMd && !editing) md.innerHTML = render(area.value) || `<p class="panel__note">${t('双击编辑 Markdown', 'Double-click to edit')}</p>`;
    };
    showMd(cell.cell_type === 'markdown' && !src(cell));
    md.addEventListener('dblclick', () => { showMd(true); area.focus(); paint(); });
    area.addEventListener('input', () => { cell.source = area.value; paint(); persist(); });
    area.addEventListener('focus', () => select(cell.id));
    area.addEventListener('blur', () => { if (cell.cell_type === 'markdown') showMd(false); });
    area.addEventListener('keydown', e => {
      if (e.key === 'Enter' && (e.shiftKey || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        runCell(cell).then(() => { if (e.shiftKey) { const next = nb.cells[nb.cells.indexOf(cell) + 1]; next ? focusCell(next.id) : addCell('code', nb.cells.length); } });
      } else if (e.key === 'Tab') {
        e.preventDefault();
        area.setRangeText('    ', area.selectionStart, area.selectionEnd, 'end');
        area.dispatchEvent(new Event('input'));
      }
    });
    drawOutputs(node, cell);
    return node;
  }

  function drawOutputs(node, cell) {
    const box = node.querySelector('.rs-outputs');
    box.replaceChildren(...(cell.outputs || []).map(outputNode));
    node.querySelector('.rs-prompt').textContent = cell.cell_type === 'code' ? `[${running.has(cell) ? '*' : cell.execution_count ?? ' '}]` : 'MD';
  }

  function drawAll() {
    cellsNode.replaceChildren(...nb.cells.map(cellNode));
    if (!nb.cells.length) cellsNode.append(el(`<div class="empty"><p>${t('添加一个代码或 Markdown 单元格。', 'Add a code or Markdown cell.')}</p></div>`));
  }
  const nodeFor = cid => cellsNode.querySelector(`[data-cell="${CSS.escape(cid)}"]`);
  function select(cid) {
    selected = cid;
    for (const n of cellsNode.querySelectorAll('[data-cell]')) n.setAttribute('aria-selected', n.dataset.cell === cid);
  }
  function focusCell(cid) { select(cid); const n = nodeFor(cid); n?.querySelector('textarea')?.focus(); n?.scrollIntoView({ block: 'nearest' }); }
  function addCell(type, index) {
    const cell = { id: cellId(), cell_type: type, metadata: {}, source: '', ...(type === 'code' ? { execution_count: null, outputs: [] } : {}) };
    nb.cells.splice(index, 0, cell);
    drawAll();
    persist();
    focusCell(cell.id);
    return cell;
  }

  async function dataFiles() {
    const list = saver.current.body.data || [];
    const files = [];
    for (const f of list) {
      try { files.push({ name: f.name, buffer: await R.readFile(f.sha256) }); }
      catch { toast(t('数据文件不可用：', 'Data file unavailable: ') + f.name, true); }
    }
    return files;
  }

  async function ensureKernel() {
    if (kernel.state === 'idle' || kernel.state === 'busy') return true;
    try {
      await kernel.start(await dataFiles());
      drawEnv();
      return true;
    } catch (error) {
      toast(t('Python 内核启动失败：', 'The Python kernel failed to start: ') + error.message, true);
      return false;
    }
  }

  async function runCell(cell) {
    if (cell.cell_type !== 'code') {
      if (cell.cell_type === 'markdown') { const n = nodeFor(cell.id); n.querySelector('textarea').blur(); }
      return true;
    }
    if (!await ensureKernel()) return false;
    const node = nodeFor(cell.id);
    cell.outputs = [];
    running.add(cell);
    drawOutputs(node, cell);
    const timeout = Math.min(3600, Math.max(5, +view.querySelector('[data-timeout]').value || 120));
    const reply = await kernel.run(src(cell), { timeout, onEvent: msg => {
      if (msg.type === 'stream') {
        const last = cell.outputs[cell.outputs.length - 1];
        if (last?.output_type === 'stream' && last.name === msg.name) last.text = joinText(last.text) + msg.text;
        else cell.outputs.push({ output_type: 'stream', name: msg.name, text: msg.text });
      }
      if (msg.type === 'display') cell.outputs.push({ output_type: 'display_data', data: msg.data, metadata: {} });
      if (msg.type === 'status') return;
      drawOutputs(nodeFor(cell.id) || node, cell);
    } });
    running.delete(cell);
    counter++;
    cell.execution_count = counter;
    if (reply.ok && reply.result) cell.outputs.push({ output_type: 'execute_result', execution_count: counter, data: reply.result, metadata: {} });
    if (!reply.ok) cell.outputs.push({ output_type: 'error', ename: reply.ename, evalue: reply.evalue, traceback: reply.traceback || [] });
    cell.metadata = { ...cell.metadata, omni: { ms: reply.ms, at: new Date().toISOString() } };
    // The cells may have been redrawn while this one ran (interrupt, edits), so look it up again.
    drawOutputs(nodeFor(cell.id) || node, cell);
    if (reply.env) {
      saver.current.body.environment = { runtime: 'Pyodide', ...reply.env, lastRun: new Date().toISOString() };
      drawEnv();
    }
    if (reply.results) drawResults(reply.results);
    saver.update({ body: { ...saver.current.body, notebook: nb } });
    return reply.ok;
  }

  async function runAll(from = 0) {
    const token = ++runAllToken;
    for (const cell of nb.cells.slice(from)) {
      if (token !== runAllToken) return;
      const ok = await runCell(cell);
      if (!ok) { toast(t('运行出错，已停止后续单元格。', 'Stopped at an error.'), true); return; }
    }
  }

  function drawEnv() {
    const env = saver.current.body.environment;
    const live = kernel.env;
    view.querySelector('[data-env]').innerHTML = env || live ? `<dl class="rs-dl rs-dl--tight">
      <dt>${t('运行时', 'Runtime')}</dt><dd>Pyodide ${esc((env || live).pyodide || live?.pyodide || '')}</dd>
      <dt>Python</dt><dd>${esc((env || live).python || '')}</dd>
      ${Object.entries(env?.packages || {}).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}
      ${env?.lastRun ? `<dt>${t('上次运行', 'Last run')}</dt><dd>${esc(new Date(env.lastRun).toLocaleString())}</dd>` : ''}
      <dt>${t('运行位置', 'Runs in')}</dt><dd>${t('本浏览器的隔离沙箱', 'An isolated sandbox in this browser')}</dd></dl>`
      : `<p class="panel__note">${t('首次运行时启动 Python（WebAssembly）。依赖版本会随结果一起保存。', 'Python (WebAssembly) starts on the first run. Package versions are saved with the results.')}</p>`;
  }

  function drawFiles() {
    const list = saver.current.body.data || [];
    view.querySelector('[data-files]').innerHTML = list.map((f, i) => `<div class="rs-mini"><span><code>/data/${esc(f.name)}</code></span>
      <small>${size(f.size)}</small><button class="linkbtn rs-danger" data-remove-data="${i}" aria-label="${t('移除', 'Remove')}">✕</button></div>`).join('') ||
      `<p class="panel__note">${t('暂无数据文件。', 'No data files.')}</p>`;
  }

  function drawResults(list) {
    view.querySelector('[data-results]').innerHTML = list.length ? `<h5 class="eyebrow rs-subhead">results/</h5>` + list.map(f => `<div class="rs-mini">
      <span><code>${esc(f.name)}</code></span><small>${size(f.size)}</small><button class="linkbtn" data-save-result="${esc(f.name)}">${t('保存', 'Save')}</button></div>`).join('') : '';
  }

  function drawLinks() {
    const links = (saver.current.body.links || []).map(R.item).filter(Boolean);
    const back = R.backlinks(id).map(R.item).filter(Boolean);
    const href = i => i.kind === 'paper' ? '#/research/paper/' + i.id : i.kind === 'note' && i.parent ? `#/research/paper/${i.parent}/notes/${i.id}` : `#/research/${i.kind}/${i.id}`;
    view.querySelector('[data-links]').innerHTML = [...links, ...back.filter(b => !links.includes(b))].map(i => `<a class="rs-mini" href="${href(i)}">
      <span>${esc(i.title || t('未命名', 'Untitled'))}</span><small>${{ paper: t('文献', 'Paper'), note: t('笔记', 'Note'), doc: 'Markdown' }[i.kind] || i.kind}</small></a>`).join('') ||
      `<p class="panel__note">${t('关联文献或阅读笔记后，可从论文页直接打开本实验。', 'Link a paper or note to open this experiment from it.')}</p>`;
  }

  drawAll();
  drawEnv();
  drawFiles();
  drawLinks();

  view.querySelector('.rs-title-input').addEventListener('input', e => saver.update({ title: e.target.value }));
  view.querySelector('[data-timeout]').addEventListener('change', e => saver.update({ body: { ...saver.current.body, notebook: nb, timeout: +e.target.value || 120 } }));
  cellsNode.addEventListener('change', e => {
    const sel = e.target.closest('[data-cell-type]');
    if (!sel) return;
    const cell = nb.cells.find(c => c.id === sel.closest('[data-cell]').dataset.cell);
    cell.cell_type = sel.value;
    if (sel.value === 'code') { cell.outputs = cell.outputs || []; cell.execution_count = cell.execution_count ?? null; }
    else { delete cell.outputs; delete cell.execution_count; }
    drawAll();
    persist();
  });
  cellsNode.addEventListener('click', async e => {
    const b = e.target.closest('[data-cell-act]');
    const node = e.target.closest('[data-cell]');
    if (node) select(node.dataset.cell);
    if (!b) return;
    const index = nb.cells.findIndex(c => c.id === node.dataset.cell);
    const cell = nb.cells[index];
    const act = b.dataset.cellAct;
    if (act === 'run') runCell(cell);
    if (act === 'up' && index > 0) { nb.cells.splice(index - 1, 0, nb.cells.splice(index, 1)[0]); drawAll(); persist(); }
    if (act === 'down' && index < nb.cells.length - 1) { nb.cells.splice(index + 1, 0, nb.cells.splice(index, 1)[0]); drawAll(); persist(); }
    if (act === 'below') addCell('code', index + 1);
    if (act === 'delete') { nb.cells.splice(index, 1); drawAll(); persist(); }
  });

  view.addEventListener('click', async e => {
    const b = e.target.closest('[data-act],[data-remove-data],[data-save-result]');
    if (!b) return;
    const act = b.dataset.act;
    const current = nb.cells.find(c => c.id === selected) || nb.cells[0];
    try {
      if (act === 'run' && current) { await runCell(current); const next = nb.cells[nb.cells.indexOf(current) + 1]; if (next) focusCell(next.id); }
      if (act === 'run-all') runAll();
      if (act === 'stop') { runAllToken++; kernel.stop(); for (const c of nb.cells) running.delete(c); drawAll(); toast(t('已中断。WebAssembly 内核通过重启来中断，变量需重新计算。', 'Interrupted. The WebAssembly kernel stops by restarting; rerun cells to rebuild variables.')); }
      if (act === 'restart') { runAllToken++; kernel.restart(); counter = 0; toast(t('内核已重启', 'Kernel restarted')); }
      if (act === 'restart-all') { runAllToken++; kernel.restart(); counter = 0; await runAll(); }
      if (act === 'add-code') addCell('code', nb.cells.indexOf(current) + 1);
      if (act === 'add-md') addCell('markdown', nb.cells.indexOf(current) + 1);
      if (act === 'clear') { for (const c of nb.cells) if (c.cell_type === 'code') { c.outputs = []; c.execution_count = null; } counter = 0; drawAll(); persist(); }
      if (act === 'export') {
        await saver.flush();
        R.download(R.safeName(saver.current.title) + '.ipynb', serializeNotebook(nb, { id, links: saver.current.body.links,
          data: saver.current.body.data, environment: saver.current.body.environment }), 'application/x-ipynb+json');
      }
      if (act === 'import') {
        const [file] = await pickFiles({ accept: '.ipynb,application/json' });
        if (!file) return;
        let parsed;
        try { parsed = parseNotebook(await file.text()); } catch { return toast(t('不是有效的 .ipynb 文件。', 'Not a valid .ipynb file.'), true); }
        const created = await R.create('notebook', { title: file.name.replace(/\.ipynb$/i, ''), body: { notebook: parsed,
          links: saver.current.body.links || [], data: [], timeout: 120, imported: file.name } });
        toast(t('已导入。导入的代码不会自动运行。', 'Imported. Imported code is not run automatically.'));
        location.hash = '#/research/notebook/' + created.id;
      }
      if (act === 'full') fullscreen(view);
      if (act === 'trash' && await confirmAction(t('将此 Notebook 移到回收站？', 'Move this notebook to the trash?'), t('删除', 'Delete'))) {
        kernel.destroy(); await saver.flush(); await R.trash(id); location.hash = '#/research/notebooks';
      }
      if (act === 'add-data') {
        const own = R.items('attachment').filter(a => ['data', 'code', 'supplement'].includes(a.body?.role));
        const answer = await dialog({ title: t('添加实验数据', 'Add data files'),
          body: `<p>${t('从附件中选择，或上传新文件。', 'Choose from attachments or upload new files.')}</p>
            <div class="rs-choices">${own.map(a => `<label class="rs-check"><input type="checkbox" name="att:${a.id}"> ${esc(a.body.name)} <small>${esc(R.item(a.parent)?.title?.slice(0, 40) || '')}</small></label>`).join('') ||
              `<p class="panel__note">${t('暂无数据类附件。', 'No data attachments yet.')}</p>`}</div>
            <label class="rs-check"><input type="checkbox" name="upload"> ${t('上传新文件', 'Upload new files')}</label>` });
        if (!answer) return;
        const list = [...(saver.current.body.data || [])];
        for (const a of own) if (answer['att:' + a.id]) list.push({ sha256: a.body.sha256, name: a.body.name, size: a.body.size, from: a.id });
        if (answer.upload) {
          for (const file of await pickFiles({ multiple: true })) {
            const stored = await R.upload(file);
            list.push({ sha256: stored.sha256, name: file.name, size: stored.size });
          }
        }
        saver.update({ body: { ...saver.current.body, notebook: nb, data: list } });
        drawFiles();
        if (kernel.state === 'idle') await kernel.load(await dataFiles());
      }
      if (b.dataset.removeData !== undefined) {
        const list = (saver.current.body.data || []).filter((_, i) => i !== +b.dataset.removeData);
        saver.update({ body: { ...saver.current.body, notebook: nb, data: list } });
        drawFiles();
      }
      if (b.dataset.saveResult) {
        const name = b.dataset.saveResult;
        const buffer = await kernel.readResult(name);
        const file = new File([buffer], name.split('/').pop(), { type: R.guessType(name) });
        const stored = await R.upload(file);
        const paper = (saver.current.body.links || []).map(R.item).find(x => x?.kind === 'paper');
        if (paper) {
          await R.create('attachment', { parent: paper.id, title: file.name, body: { sha256: stored.sha256, name: file.name, mime: stored.mime,
            size: stored.size, role: 'data', label: t('Notebook 结果：', 'Notebook result: ') + saver.current.title, added: Date.now(), notebook: id } });
        }
        const list = [...(saver.current.body.results || []), { sha256: stored.sha256, name, size: stored.size, at: new Date().toISOString() }];
        saver.update({ body: { ...saver.current.body, notebook: nb, results: list } });
        toast(paper ? t('结果已保存为文献附件', 'Saved as an attachment of the paper') : t('结果已保存到 Notebook', 'Saved with the notebook'));
      }
      if (act === 'link') {
        const answer = await dialog({ title: t('关联文献或笔记', 'Link a paper or note'), body: `<select name="id">${R.items().filter(i => ['paper', 'note', 'doc'].includes(i.kind))
          .map(i => `<option value="${i.id}">${i.kind === 'paper' ? '📄' : '📝'} ${esc(i.title.slice(0, 80))}</option>`).join('')}</select>` });
        if (!answer?.id) return;
        saver.update({ body: { ...saver.current.body, notebook: nb, links: [...new Set([...(saver.current.body.links || []), answer.id])] } });
        await saver.flush();
        drawLinks();
      }
    } catch (error) { toast(errorText(error), true); }
  });

  return { leave: () => { runAllToken++; kernel.destroy(); return saver.flush(); }, dirty: () => saver.dirty };
}

export function notebooksList(root, { paper = null } = {}) {
  const rows = (paper ? R.backlinks(paper.id).map(R.item).filter(x => x?.kind === 'notebook') : R.items('notebook')).sort((a, b) => b.updated - a.updated);
  const pane = el(`<div class="rs-pad stack"><section class="panel">
    <header class="panel__head"><h4 class="panel__title">${paper ? t('实验 Notebook', 'Experiment notebooks') : 'Jupyter Notebook'}</h4><span class="spacer"></span>
      <button class="btn btn--sm" data-act="import">${t('导入 .ipynb', 'Import .ipynb')}</button>
      <a class="btn btn--sm btn--solid" href="#/research/notebook/new${paper ? '/' + paper.id : ''}">${t('新建 Notebook', 'New notebook')}</a></header>
    ${rows.map(n => `<a class="read-row" href="#/research/notebook/${n.id}"><span class="tag">ipynb</span>
      <span class="read-title">${esc(n.title)}<small>${esc((n.excerpt || '').slice(0, 100))}</small></span><time class="when">${when(n.updated)}</time></a>`).join('') ||
      `<div class="empty"><p>${t('用 Python 复现论文中的结果：支持 NumPy、Pandas 和 Matplotlib，代码在浏览器的隔离沙箱中运行。', 'Reproduce results in Python with NumPy, Pandas and Matplotlib. Code runs in an isolated sandbox in your browser.')}</p></div>`}
    <p class="panel__note">${t('运行位置：浏览器中的 Pyodide（WebAssembly），与 Omni 服务及其他账户隔离。', 'Runs in Pyodide (WebAssembly) inside your browser, isolated from the Omni service and other accounts.')}</p>
  </section></div>`);
  root.append(pane);
  pane.querySelector('[data-act=import]').addEventListener('click', async () => {
    const files = await pickFiles({ accept: '.ipynb,application/json', multiple: true });
    let last;
    for (const file of files) {
      try {
        const parsed = parseNotebook(await file.text());
        last = await R.create('notebook', { title: file.name.replace(/\.ipynb$/i, ''), body: { notebook: parsed, links: paper ? [paper.id] : [], data: [], timeout: 120, imported: file.name } });
      } catch { toast(file.name + ': ' + t('不是有效的 .ipynb 文件', 'not a valid .ipynb file'), true); }
    }
    if (last) location.hash = '#/research/notebook/' + last.id;
  });
}
