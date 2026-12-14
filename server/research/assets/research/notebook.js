// Jupyter-compatible notebooks (nbformat 4) with a real Python kernel (Pyodide) in a
// sandboxed frame. Code never runs in the Omni server. Imported notebooks are never
// executed automatically; every run has a time limit and the kernel can be restarted.
import * as R from './api.js';
import { t, esc, el, toast, errorText, confirmAction, dialog, pickFiles, size, when, fullscreen } from './ui.js';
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
const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const CELL_TYPES = ['code', 'markdown', 'raw'];
const CELL_ID = /^[A-Za-z0-9_-]{1,64}$/;

// Normalize an imported .ipynb (nbformat 4). Everything the file carries is kept as is:
// notebook and cell metadata, attachments, outputs, execution counts, cell ids and any
// other fields. Only what Omni needs is filled in (string sources, missing or duplicate
// ids, which nbformat 4.5 requires). Outputs are kept for viewing; nothing is executed.
export function parseNotebook(text) {
  const nb = JSON.parse(text);
  if (!isObject(nb) || !Array.isArray(nb.cells) || (nb.nbformat || 4) < 4) throw new Error('invalid_notebook');
  const seen = new Set();
  const cells = nb.cells.filter(c => isObject(c) && CELL_TYPES.includes(c.cell_type)).map(c => {
    let id = typeof c.id === 'string' && CELL_ID.test(c.id) ? c.id : '';
    while (!id || seen.has(id)) id = cellId();
    seen.add(id);
    const cell = { ...c, id, metadata: isObject(c.metadata) ? c.metadata : {}, source: src(c) };
    if (c.cell_type === 'code') {
      cell.execution_count = Number.isInteger(c.execution_count) ? c.execution_count : null;
      cell.outputs = Array.isArray(c.outputs) ? c.outputs : [];
    }
    return cell;
  });
  return { ...nb, nbformat: 4, nbformat_minor: Math.max(5, Number.isInteger(nb.nbformat_minor) ? nb.nbformat_minor : 0),
    metadata: isObject(nb.metadata) ? nb.metadata : {}, cells };
}

// Omni's own details go under metadata.omni; every other key (and any existing
// metadata.omni field Omni does not set) is written back unchanged.
export function serializeNotebook(nb, extra = {}) {
  const metadata = { ...nb.metadata, omni: { ...(isObject(nb.metadata?.omni) ? nb.metadata.omni : {}), ...extra } };
  const cells = nb.cells.map(c => {
    const cell = { ...c, source: src(c).split(/(?<=\n)/) };
    // A cell whose type was changed in Omni keeps only the fields nbformat allows for its type.
    if (c.cell_type === 'code') {
      delete cell.attachments;
      cell.outputs = Array.isArray(c.outputs) ? c.outputs : [];
      cell.execution_count = Number.isInteger(c.execution_count) ? c.execution_count : null;
    } else { delete cell.outputs; delete cell.execution_count; }
    return cell;
  });
  return JSON.stringify({ ...nb, metadata, cells }, null, 1) + '\n';
}

// Markdown cells may embed images as `attachment:name` (the cell's attachments field).
// Only raster images become data URLs; SVG, HTML and anything else is never rendered.
const ATTACHMENT_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export function attachmentImages(cell) {
  const assets = {}, urls = {};
  for (const [name, bundle] of Object.entries(isObject(cell.attachments) ? cell.attachments : {})) {
    if (!isObject(bundle)) continue;
    const type = ATTACHMENT_TYPES.find(m => typeof bundle[m] === 'string' || Array.isArray(bundle[m]));
    if (!type) continue;
    const data = joinText(bundle[type]).replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) continue;
    const key = 'nb-attachment-' + Object.keys(urls).length;
    urls[key] = `data:${type};base64,${data}`;
    assets['attachment:' + name] = key;
    assets['attachment:' + encodeURI(name)] = key;
  }
  return { assets, fileUrl: key => urls[key] || 'api/research/files/' + key };
}

// Stored outputs stay well inside the 16 MiB request limit of the cloud host: a cell
// keeps at most 2 MiB of outputs (256 KiB of printed text) and a notebook 8 MiB.
export const OUTPUT_LIMITS = { stream: 256 * 1024, cell: 2 * 1024 * 1024, notebook: 8 * 1024 * 1024 };
const encoder = new TextEncoder();
const byteLength = value => encoder.encode(typeof value === 'string' ? value : JSON.stringify(value) ?? '').length;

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
      else if (msg.type === 'fatal') {
        // The worker is gone (out of memory, a crash): drop the frame so the next run
        // starts a fresh kernel instead of posting to a dead one.
        this.readyReject?.(new Error(msg.error));
        for (const p of this.pending.values()) { clearTimeout(p.timer); p.done({ ok: false, ename: 'KernelError', evalue: msg.error, traceback: [] }); }
        this.pending.clear();
        this.filesResolve?.();
        this.fileResolve?.({ error: msg.error });
        this.frame?.remove();
        this.frame = null;
        this.ready = null;
        this.setState('dead');
      }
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
    if (!files.length || !this.frame) return;
    const done = new Promise(resolve => { this.filesResolve = resolve; });
    this.frame.contentWindow.postMessage({ type: 'files', files }, '*', files.map(f => f.buffer));
    await done;
  }

  async readResult(name) {
    if (!this.frame) throw new Error(t('内核未运行，请重新运行生成结果的单元格。', 'The kernel is not running. Rerun the cell that writes the result.'));
    const got = new Promise(resolve => { this.fileResolve = resolve; });
    this.frame.contentWindow.postMessage({ type: 'read', name }, '*');
    const msg = await got;
    if (msg.error) throw new Error(msg.error);
    return msg.buffer;
  }

  run(code, { timeout, onEvent }) {
    const id = cellId();
    if (!this.frame) return Promise.resolve({ ok: false, ename: 'KernelError', evalue: t('内核未运行。', 'The kernel is not running.'), traceback: [] });
    this.setState('busy');
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, ename: 'TimeoutError', evalue: t(`运行超过 ${timeout} 秒，内核已重启。`, `Ran longer than ${timeout} s; the kernel was restarted.`), traceback: [] });
        this.restart('timeout');
      }, timeout * 1000);
      this.pending.set(id, { done: resolve, event: onEvent, timer });
      this.frame.contentWindow.postMessage({ type: 'run', id, code }, '*');
    });
  }

  // Interrupting a WebAssembly kernel means stopping it; saved code and outputs remain.
  stop(reason = 'interrupt') {
    const evalue = reason === 'leave'
      ? t('运行被中断：已离开此页面。中断前的输出已保存。', 'Run interrupted: you left this page. Outputs produced before that were saved.')
      : t('已中断，内核已重启。', 'Interrupted; the kernel was restarted.');
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.done({ ok: false, ename: 'KeyboardInterrupt', evalue, traceback: [] }); }
    this.pending.clear();
    if (this.state === 'starting') this.readyReject?.(new Error('kernel_stopped'));
    this.filesResolve?.();
    this.fileResolve?.({ error: 'kernel_stopped' });
    this.frame?.remove();
    this.frame = null;
    this.ready = null;
    this.setState('off');
  }

  restart(reason) { this.stop(reason); }

  destroy(reason) { this.stop(reason); removeEventListener('message', this.handler); }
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
  // Unsaved work from an earlier visit (this tab before a reload, or a window that was closed).
  // A draft of the version shown is restored; one made on an older version is never applied
  // silently, the user keeps it as a copy or discards it.
  const draft = R.readDraft(id);
  const differs = draft?.body?.notebook && JSON.stringify(draft.body.notebook) !== JSON.stringify(item.body.notebook);
  const restored = differs && draft.base === item.version ? draft : null;
  let stale = differs && draft.base < item.version ? R.parkDraft(id, draft) : null;
  if (draft && !restored && !stale) R.clearDraft(id, undefined, draft.key);
  if (restored) item = { ...item, title: restored.title ?? item.title, body: { ...item.body, ...restored.body } };
  const nb = item.body.notebook || blankNotebook();
  // Save state. Code edits use the debounced autosave. Outputs are saved while a cell
  // runs (throttled) and when it ends. outputsRev counts output changes; savedRev is the
  // last count confirmed by the server, so the header never claims "saved" too early.
  let saverStatus = '', outputsRev = 0, submittedRev = 0, savedRev = 0, lastRun = '';
  let outputTimer = null, outputDue = 0, lastOutputSave = -Infinity, left = false;
  const inflight = new Set();
  const saver = R.autosaver(item, { delay: 1200, onStatus: status => {
    saverStatus = status;
    if (status === 'saved') {
      const rev = submittedRev;
      // Confirm once the save loop has settled, in case more edits were queued meanwhile.
      setTimeout(() => { if (!saver.dirty && saverStatus === 'saved') savedRev = Math.max(savedRev, rev); drawSave(); });
    }
    drawSave();
  } });
  // Every save sends the live notebook, so anything queued now includes the current outputs.
  // `run`: saves made for one run share it (body.saveRun), so the server keeps the version from
  // before the run and lets the run's own saves replace one another. Every other save clears it.
  const update = (fields, run = null) => {
    submittedRev = outputsRev;
    if (fields.body) fields = { ...fields, body: { ...fields.body, saveRun: run || undefined } };
    saver.update(fields, { automatic: !!run });
  };
  let runId = null;
  if (restored) {
    update({ title: item.title, body: item.body });
    R.clearDraft(id, undefined, restored.key);  // now kept as this window's draft
    update({});
  }
  let counter = Math.max(0, ...nb.cells.map(c => c.execution_count || 0));
  let selected = nb.cells[0]?.id;
  let runAllToken = 0;
  // A cell still marked as running was cut off (the page was closed or reloaded mid-run).
  for (const cell of nb.cells) if (cell.metadata?.omni?.status === 'running') {
    cell.metadata.omni = { ...cell.metadata.omni, status: 'interrupted', cutOff: true };
    lastRun = 'interrupted';
  }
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
    <div class="rs-nb-quota fb fb--bad" hidden><p>${t('科研空间不足，这个 Notebook 的最新输出和修改没有保存到服务器，也不会自动重试。页面上的内容仍在，请先导出 .ipynb 保存到本机，再清理空间（删除旧输出、旧 Notebook 或未使用的文件）后重试。',
      'Research storage is full: the latest outputs and edits of this notebook are not saved on the server and will not be retried automatically. They are still on this page: export the .ipynb first, free some space (old outputs, notebooks or unused files), then retry.')}</p>
      <button class="btn btn--sm btn--solid" data-act="quota-export">${t('导出 .ipynb', 'Export .ipynb')}</button>
      <button class="btn btn--sm" data-act="quota-clear">${t('清除输出', 'Clear outputs')}</button>
      <button class="btn btn--sm" data-act="save-retry">${t('重试保存', 'Retry save')}</button></div>
    <div class="rs-conflict fb fb--ask" hidden><p>${t('这个 Notebook 已在其他窗口或设备中保存了新版本。本页的修改和输出尚未保存，也不会自动覆盖。', 'A newer version of this notebook was saved elsewhere. Your edits and outputs here are not saved and will not overwrite it automatically.')}</p>
      <button class="btn btn--sm" data-act="nb-copy">${t('另存为副本', 'Save mine as a copy')}</button>
      <button class="btn btn--sm" data-act="nb-theirs">${t('载入新版本', 'Load the newer version')}</button>
      <button class="btn btn--sm btn--danger" data-act="nb-mine">${t('用本页内容覆盖', 'Overwrite with mine')}</button></div>
    ${stale ? `<div class="fb fb--ask rs-stale-draft"><p>${t('发现一份基于旧版本的未保存修改（' + new Date(stale.at).toLocaleString() + '），其他窗口或设备随后保存了新版本。当前显示的是新版本。', 'Found unsaved changes from ' + new Date(stale.at).toLocaleString() + ' made on an older version; a newer version was saved elsewhere. The newer version is shown.')}</p>
      <button class="btn btn--sm" data-act="stale-copy">${t('把旧修改另存为副本', 'Save those changes as a copy')}</button>
      <button class="btn btn--sm" data-act="stale-drop">${t('放弃旧修改', 'Discard them')}</button></div>` : ''}
    ${restored ? `<div class="fb fb--ask rs-restored"><p>${t('已恢复上次未保存的修改（' + new Date(restored.at).toLocaleString() + '）。', 'Restored unsaved changes from ' + new Date(restored.at).toLocaleString() + '.')}</p>
      <button class="btn btn--sm" data-act="drop-draft">${t('放弃这些修改', 'Discard them')}</button></div>` : ''}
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

  // One label for code and outputs: running, saving outputs, outputs saved, save failed,
  // run interrupted. Plain "saved" only when no run is active and nothing is pending.
  function drawSave() {
    const node = view?.querySelector('[data-save]');
    if (!node) return;
    const runningNow = inflight.size > 0, outputsPending = outputsRev > savedRev;
    const saving = saverStatus === 'saving' || (saverStatus === 'saved' && saver.dirty);
    const failed = { offline: t('离线：输出和修改暂未保存，恢复连接后自动重试', 'Offline: outputs and edits not saved yet; retrying automatically'),
      error: t('保存失败，稍后自动重试', 'Save failed; retrying'), conflict: t('版本冲突：其他窗口已保存，输出未保存', 'Conflict: saved elsewhere; outputs not saved'),
      signed_out: t('已退出登录：输出未保存', 'Signed out: outputs not saved'),
      quota: t('空间不足：输出和修改未保存，不会自动重试。可先导出 .ipynb 保存到本机，清理空间后点「重试保存」。', 'Out of storage: outputs and edits are not saved and will not be retried automatically. Export the .ipynb to keep them, free some space, then choose Retry save.') }[saverStatus];
    let state, text;
    if (failed) { state = 'failed'; text = failed; }
    else if (runningNow && outputsPending) { state = saving ? 'outputs-saving' : 'outputs-dirty'; text = saving ? t('运行中 · 正在保存输出…', 'Running · saving outputs…') : t('运行中 · 输出尚未保存', 'Running · outputs not saved yet'); }
    else if (runningNow && (saverStatus === 'dirty' || saving)) { state = 'running-dirty'; text = t('运行中 · 有未保存的修改', 'Running · unsaved changes'); }
    else if (runningNow) { state = 'running-saved'; text = t('运行中 · 已显示的输出已保存', 'Running · outputs so far saved'); }
    else if (outputsPending) { state = saving ? 'outputs-saving' : 'outputs-dirty'; text = saving ? t('正在保存输出…', 'Saving outputs…') : t('输出尚未保存', 'Outputs not saved yet'); }
    else if (saverStatus === 'dirty') { state = 'dirty'; text = t('有未保存的修改', 'Unsaved changes'); }
    else if (saving) { state = 'saving'; text = t('正在保存…', 'Saving…'); }
    else if (lastRun === 'interrupted') { state = 'interrupted'; text = t('运行已中断 · 中断前的输出已保存', 'Run interrupted · earlier outputs saved'); }
    else if (saverStatus === 'saved') { state = 'saved'; text = t('已保存', 'Saved'); }
    else { state = ''; text = ''; }
    node.textContent = text;
    const banner = view.querySelector('.rs-conflict');
    if (banner) banner.hidden = saverStatus !== 'conflict';
    const quota = view.querySelector('.rs-nb-quota');
    if (quota) quota.hidden = saverStatus !== 'quota';
    node.dataset.state = state;
  }

  // Outputs changed while running: save soon, coalesced. A figure is saved within ~2 s;
  // printed text at most every 10 s, so long loops do not flood the database or history.
  function outputsChanged(urgent) {
    outputsRev++;
    drawSave();
    if (left) return;
    const due = lastOutputSave + (urgent ? 2000 : 10000);
    if (outputTimer && outputDue <= due) return;
    clearTimeout(outputTimer);
    outputDue = due;
    outputTimer = setTimeout(saveOutputs, Math.max(0, due - performance.now()));
  }
  function saveOutputs() {
    clearTimeout(outputTimer);
    outputTimer = null;
    lastOutputSave = performance.now();
    update({ body: { ...saver.current.body, notebook: nb } }, runId);
    // Not saver.flush(): that would retry after an out-of-storage answer; this is not the user's request.
    return saverStatus === 'quota' ? Promise.resolve() : saver.flush();
  }

  const persist = () => update({ body: { ...saver.current.body, notebook: nb } });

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
      if (isMd && !editing) md.innerHTML = render(area.value, attachmentImages(cell)) || `<p class="panel__note">${t('双击编辑 Markdown', 'Double-click to edit')}</p>`;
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
    const run = cell.metadata?.omni;
    if (cell.cell_type === 'code' && !running.has(cell) && run?.cutOff) {
      box.append(el(`<p class="rs-out rs-out--note" data-interrupted>${t('运行未完成：页面在运行中关闭或刷新，这里是此前已保存的输出。', 'This run did not finish: the page was closed or reloaded. Outputs saved before that are shown.')}</p>`));
    }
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
      if (left || error.message === 'kernel_stopped') return false;
      toast(t('Python 内核启动失败：', 'The Python kernel failed to start: ') + error.message, true);
      return false;
    }
  }

  async function runCell(cell) {
    if (cell.cell_type !== 'code') {
      if (cell.cell_type === 'markdown') { const n = nodeFor(cell.id); n.querySelector('textarea').blur(); }
      return true;
    }
    if (left || !await ensureKernel()) return false;
    if (left) return false;
    let finish;
    const done = new Promise(resolve => { finish = resolve; });
    if (!inflight.size) runId = 'run-' + Math.random().toString(36).slice(2, 12);
    inflight.add(done);
    try {
      const ok = await execute(cell);
      return ok;
    } finally {
      inflight.delete(done);
      finish();
      drawSave();
    }
  }

  // Keeps outputs within OUTPUT_LIMITS; anything beyond is replaced by a visible marker.
  function outputSink(cell) {
    const others = nb.cells.reduce((sum, c) => c === cell || !c.outputs?.length ? sum : sum + byteLength(c.outputs), 0);
    let used = 0, streamed = 0, streamCut = false;
    const room = () => Math.min(OUTPUT_LIMITS.cell, OUTPUT_LIMITS.notebook - others) - used;
    const mark = text => {
      cell.outputs.push({ output_type: 'stream', name: 'stderr', text: '[Omni] ' + text + '\n' });
      used += byteLength(text) + 64;
      cell.metadata = { ...cell.metadata, omni: { ...cell.metadata?.omni, truncated: true } };
    };
    return {
      stream(name, text) {
        if (streamCut) return;
        const bytes = byteLength(text);
        if (streamed + bytes > OUTPUT_LIMITS.stream || bytes > room() - 1024) {
          streamCut = true;
          return mark(t(`输出文本超过 ${size(OUTPUT_LIMITS.stream)} 或保存上限，其余文本已截断，未显示也未保存。`,
            `Printed output exceeded ${size(OUTPUT_LIMITS.stream)} or the storage limit; the rest was truncated and not saved.`));
        }
        streamed += bytes;
        used += bytes;
        const last = cell.outputs[cell.outputs.length - 1];
        if (last?.output_type === 'stream' && last.name === name) last.text = joinText(last.text) + text;
        else { cell.outputs.push({ output_type: 'stream', name, text }); used += 48; }
      },
      add(output) {
        const bytes = byteLength(output);
        if (bytes > room() - 1024) {
          return mark(t(`一个输出（${size(bytes)}）超过本单元格 ${size(OUTPUT_LIMITS.cell)} 或整个 Notebook ${size(OUTPUT_LIMITS.notebook)} 的保存上限，已省略。请减小图像尺寸或分辨率，或把结果写入 results/。`,
            `An output (${size(bytes)}) exceeded the ${size(OUTPUT_LIMITS.cell)} per-cell or ${size(OUTPUT_LIMITS.notebook)} per-notebook limit and was left out. Reduce the figure size or resolution, or write the data to results/.`));
        }
        used += bytes;
        cell.outputs.push(output);
      }
    };
  }

  async function execute(cell) {
    const node = nodeFor(cell.id);
    cell.outputs = [];
    counter++;
    const count = counter;
    cell.execution_count = count;
    const started = new Date().toISOString();
    cell.metadata = { ...cell.metadata, omni: { status: 'running', at: started } };
    running.add(cell);
    drawOutputs(node, cell);
    outputsRev++;
    drawSave();
    const sink = outputSink(cell);
    const timeout = Math.min(3600, Math.max(5, +view.querySelector('[data-timeout]').value || 120));
    const reply = await kernel.run(src(cell), { timeout, onEvent: msg => {
      if (msg.type === 'stream') sink.stream(msg.name, String(msg.text));
      else if (msg.type === 'display') sink.add({ output_type: 'display_data', data: msg.data, metadata: {} });
      else return;
      drawOutputs(nodeFor(cell.id) || node, cell);
      outputsChanged(msg.type === 'display');
    } });
    running.delete(cell);
    if (reply.ok && reply.result) sink.add({ output_type: 'execute_result', execution_count: count, data: reply.result, metadata: {} });
    if (!reply.ok) sink.add({ output_type: 'error', ename: String(reply.ename), evalue: String(reply.evalue), traceback: (reply.traceback || []).map(String) });
    const stopped = !reply.ok && ['KeyboardInterrupt', 'TimeoutError', 'KernelError'].includes(reply.ename);
    const status = reply.ok ? 'ok' : stopped ? 'interrupted' : 'error';
    cell.metadata = { ...cell.metadata, omni: { ...cell.metadata.omni, status, ms: reply.ms, at: started } };
    if (!cell.metadata.omni.ms) delete cell.metadata.omni.ms;
    lastRun = status === 'interrupted' ? 'interrupted' : 'done';
    // The cells may have been redrawn while this one ran (interrupt, edits), so look it up again.
    drawOutputs(nodeFor(cell.id) || node, cell);
    if (reply.env) {
      saver.current.body.environment = { runtime: 'Pyodide', ...reply.env, lastRun: new Date().toISOString() };
      drawEnv();
    }
    if (reply.results) drawResults(reply.results);
    outputsRev++;
    // The final result is saved at once, whatever the throttle.
    saveOutputs().catch(() => {});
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
  drawSave();

  view.querySelector('.rs-title-input').addEventListener('input', e => update({ title: e.target.value }));
  view.querySelector('[data-timeout]').addEventListener('change', e => update({ body: { ...saver.current.body, notebook: nb, timeout: +e.target.value || 120 } }));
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
      if (act === 'quota-clear') { for (const c of nb.cells) if (c.cell_type === 'code') { c.outputs = []; c.execution_count = null; } counter = 0; drawAll(); persist(); }
      if (act === 'export' || act === 'quota-export') {
        // Exporting is the safe way out when the server is full: never wait on a save then.
        if (saverStatus !== 'quota') await saver.flush().catch(() => {});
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
      if (act === 'save-retry') { saverStatus = 'saving'; drawSave(); update({}); await saver.flush(); }
      if (act === 'nb-copy') {
        const copy = await R.create('notebook', { title: saver.current.title + t('（我的修改）', ' (my changes)'),
          body: { ...saver.current.body, notebook: JSON.parse(JSON.stringify(nb)) } });
        await saver.discard();
        toast(t('已另存为副本：', 'Saved as a copy: ') + copy.title);
        location.hash = '#/research/notebook/' + copy.id;
      }
      if (act === 'nb-theirs' && await confirmAction(t('放弃本页的修改和输出，载入新版本？', 'Discard your edits and outputs here and load the newer version?'), t('载入新版本', 'Load newer version'))) {
        runAllToken++; kernel.stop();
        await saver.reload();
        location.reload();
      }
      if (act === 'nb-mine' && await confirmAction(t('用本页内容覆盖新版本？新版本会保留在历史中。', 'Overwrite the newer version with this page? It stays in the history.'), t('覆盖', 'Overwrite'))) {
        await saver.overwrite();
      }
      if (act === 'stale-copy' && stale) {
        const copy = await R.create('notebook', { title: (stale.title || item.title) + t('（未保存的修改）', ' (unsaved changes)'),
          body: { ...item.body, ...stale.body } });
        R.clearDraft(id, undefined, stale.key); stale = null;
        view.querySelector('.rs-stale-draft')?.remove();
        toast(t('已另存为副本：', 'Saved as a copy: ') + copy.title);
      }
      if (act === 'stale-drop' && stale) { R.clearDraft(id, undefined, stale.key); stale = null; view.querySelector('.rs-stale-draft')?.remove(); }
      if (act === 'drop-draft') { runAllToken++; kernel.stop(); await saver.reload(); location.reload(); }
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
        update({ body: { ...saver.current.body, notebook: nb, data: list } });
        drawFiles();
        if (kernel.state === 'idle') await kernel.load(await dataFiles());
      }
      if (b.dataset.removeData !== undefined) {
        const list = (saver.current.body.data || []).filter((_, i) => i !== +b.dataset.removeData);
        update({ body: { ...saver.current.body, notebook: nb, data: list } });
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
        update({ body: { ...saver.current.body, notebook: nb, results: list } });
        toast(paper ? t('结果已保存为文献附件', 'Saved as an attachment of the paper') : t('结果已保存到 Notebook', 'Saved with the notebook'));
      }
      if (act === 'link') {
        const answer = await dialog({ title: t('关联文献或笔记', 'Link a paper or note'), body: `<select name="id">${R.items().filter(i => ['paper', 'note', 'doc'].includes(i.kind))
          .map(i => `<option value="${i.id}">${i.kind === 'paper' ? '📄' : '📝'} ${esc(i.title.slice(0, 80))}</option>`).join('')}</select>` });
        if (!answer?.id) return;
        update({ body: { ...saver.current.body, notebook: nb, links: [...new Set([...(saver.current.body.links || []), answer.id])] } });
        await saver.flush();
        drawLinks();
      }
    } catch (error) { toast(errorText(error), true); }
  });

  // Leaving (another page, sign-out) stops the kernel; the interrupted cell keeps what it
  // produced so far, and everything is saved before the next view opens.
  async function leave() {
    left = true;
    runAllToken++;
    kernel.destroy('leave');
    await Promise.allSettled([...inflight]);
    if (outputTimer || outputsRev > submittedRev) saveOutputs();
    clearTimeout(outputTimer);
    outputTimer = null;
    await saver.flush();
  }
  // While a cell runs or outputs are not yet confirmed, closing the tab asks first.
  return { leave, dirty: () => saver.dirty || inflight.size > 0 || outputsRev > savedRev };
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
