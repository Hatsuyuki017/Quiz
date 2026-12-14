// Literature library: import, metadata, projects, tags, filters, duplicates, BibTeX and
// each paper's own page with its files, notes, ink and notebooks.
import * as R from './api.js';
import { t, esc, el, day, when, size, toast, errorText, dialog, confirmAction, pickFiles, statusLabel } from './ui.js';
import { parseBibtex, entryToPaper, toBibtex, findDuplicates, normalizeDoi, normalizeArxiv, shortCite, planImport, mergeMetadata, identifierConflict } from './bibtex.js';

const FILTER_KEY = 'omni.research.library';
let filter = (() => {
  try { return { q: '', status: '', tag: '', sort: 'added', ...JSON.parse(sessionStorage.getItem(FILTER_KEY)) }; }
  catch { return { q: '', status: '', tag: '', sort: 'added' }; }
})();
const selected = new Set();

export const papers = () => R.items('paper');
export const primaryPdf = paper => {
  const files = R.children(paper.id, 'attachment').filter(a => a.body?.mime === 'application/pdf');
  return files.find(a => a.id === paper.body?.primary) || files.find(a => a.body?.role === 'pdf') || files[0] || null;
};
export const authorsText = (authors = [], max = 3) =>
  authors.length > max ? authors.slice(0, max).join(', ') + t(' 等', ' et al.') : authors.join(', ');

function tagsOf(list) {
  const counts = new Map();
  for (const p of list) for (const tag of p.body?.tags || []) counts.set(tag, (counts.get(tag) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export function projectTree(parent = null, depth = 0) {
  return R.items('project').filter(p => (p.parent || null) === parent)
    .sort((a, b) => a.title.localeCompare(b.title))
    .flatMap(p => [{ ...p, depth }, ...projectTree(p.id, depth + 1)]);
}

function descendantsOf(projectId) {
  const ids = new Set([projectId]);
  for (const p of projectTree(projectId)) ids.add(p.id);
  return ids;
}

// ---------- import ----------

const reasonLabel = reason => ({ doi: 'DOI', arxiv: 'arXiv', title: t('标题相近', 'similar title'),
  preprint: t('预印本与正式版', 'preprint and published version') }[reason] || reason);

async function chooseDuplicate(candidate, hits) {
  const rows = hits.map(h => {
    const p = R.item(h.id);
    return `<label class="rs-radio"><input type="radio" name="target" value="${esc(h.id)}" ${h === hits[0] ? 'checked' : ''}>
      <span><b>${esc(p?.title || h.id)}</b><small>${esc(reasonLabel(h.reason))} · ${esc(authorsText(p?.body?.authors))} ${esc(p?.body?.year || '')}</small></span></label>`;
  }).join('');
  const answer = await dialog({
    title: t('可能是重复文献', 'Possible duplicate'),
    body: `<p>${t('文库中已有相同或相近的条目：', 'The library already has a matching entry:')}<br><b>${esc(candidate.title)}</b></p>
      <div class="rs-choices">${rows}</div>
      <label class="rs-radio"><input type="radio" name="target" value="__new">
        <span><b>${t('仍然新建一条', 'Create a separate entry')}</b></span></label>
      <p class="panel__note">${t('关联到已有条目时，原有笔记、批注和附件全部保留。', 'Linking keeps the existing notes, annotations and attachments.')}</p>`,
    ok: t('继续', 'Continue')
  });
  if (!answer) return null;
  return answer.target;
}

// stored: the reply of an upload that already happened ({sha256, size, mime}).
export async function addAttachment(paper, file, { role, label, sha, stored, id, op } = {}) {
  stored = stored || (sha ? { sha256: sha, size: file.size, mime: file.type } : await R.upload(file));
  const fields = { parent: paper.id, title: file.name,
    body: { sha256: stored.sha256, name: file.name, mime: stored.mime, size: stored.size,
      role: role || (stored.mime === 'application/pdf' ? 'pdf' : 'supplement'), label: label || '', added: Date.now(),
      ...(op ? { importOp: op } : {}) } };
  const attachment = id ? await createOnce('attachment', id, op, fields) : await R.create('attachment', fields);
  if (!paper.body.primary && attachment.body.role === 'pdf') {
    const current = R.item(paper.id) || paper;
    await R.save({ ...current, body: { ...current.body, primary: attachment.id } });
  }
  return attachment;
}

// Create an item under a fixed ID, once. If an earlier attempt reached the server but its answer
// was lost, the retry gets a version conflict; the item is then read back and reused when it
// carries the same import operation key. Retrying an import never makes a second paper (P1-05).
async function createOnce(kind, id, op, fields) {
  try { return await R.save({ id, kind, version: 0, body: {}, ...fields }); }
  catch (error) {
    if (error.code !== 'conflict') throw error;
    const existing = await R.get(id);
    if (existing.kind !== kind || existing.body?.importOp !== op) throw error;
    await R.load(true);
    return R.item(id) || existing;
  }
}

// What the server accepts: per-file size and, in the cloud, the account's total. The server
// stays authoritative; this only avoids starting uploads that cannot succeed.
export async function storageUsage() {
  try { return await R.call('usage'); } catch { return null; }
}

class ImportError extends Error {
  constructor(code, detail = '') { super(code); this.code = code; this.detail = detail; }
}

const sha256Hex = buffer => R.sha256Hex(buffer);

function checkLimits(file, usage) {
  if (!file.size) throw new ImportError('empty_file');
  if (usage?.file_limit && file.size > usage.file_limit) throw new ImportError('size_limit', size(usage.file_limit));
}

async function checkQuota(buffer, usage) {
  if (!usage?.files_limit && !usage?.files_count_limit) return;
  const bytes = Math.max(4096, buffer.byteLength);
  const full = (usage.files_limit && usage.files_used + bytes > usage.files_limit) ||
    (usage.files_count_limit && usage.files + 1 > usage.files_count_limit);
  if (!full) return;
  // Identical bytes are stored once, so a file the library already holds still fits.
  const sha = await sha256Hex(buffer);
  if (R.items('attachment').some(a => a.body?.sha256 === sha)) return;
  throw new ImportError('quota', usage.files_limit ? size(usage.files_limit) : '');
}

const importErrorText = error => ({
  size_limit: t(`文件超过单个文件上限${error.detail ? '（' + error.detail + '）' : ''}，未上传。`,
    `The file exceeds the per-file limit${error.detail ? ' (' + error.detail + ')' : ''} and was not uploaded.`),
  quota: t(`科研附件空间不足${error.detail ? '（共 ' + error.detail + '）' : ''}，请先清理未使用的文件。`,
    `Not enough research storage${error.detail ? ' (' + error.detail + ' in total)' : ''}. Remove unused files first.`),
  empty_file: t('文件是空的。', 'The file is empty.'),
  not_a_pdf: t('文件不是有效的 PDF。', 'This file is not a valid PDF.'),
  not_pdf_name: t('不是 PDF 文件，已跳过。', 'Not a PDF file; skipped.'),
  offline: t('网络中断，文件未上传，可以重试。', 'The connection was lost; the file was not uploaded. You can retry.')
}[error?.code] || errorText(error));

// Import one PDF. Nothing is created until the upload succeeded; if creating the paper or its
// attachment fails afterwards, the paper made here is removed again (and only it: other windows'
// uploads are never cleaned up from here). Existing papers are never touched except to gain the
// new attachment. `op` is this file's import operation: its paper and attachment IDs and the
// duplicate decision are fixed on the first attempt and reused by every retry, so a retry after
// a lost answer finds what the server already saved instead of creating it again.
async function importOnePdf(file, { project, usage, inspect, onProgress, signal, op = {} }) {
  op.key ||= R.newId('imp');
  op.paperId ||= R.newId('pap');
  op.attachmentId ||= R.newId('att');
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') throw new ImportError('not_pdf_name');
  checkLimits(file, usage);
  const buffer = await file.arrayBuffer();
  if (new TextDecoder().decode(new Uint8Array(buffer.slice(0, 5))) !== '%PDF-') throw new ImportError('not_a_pdf');
  await checkQuota(buffer, usage);
  let facts = {};
  try { facts = await inspect(new Uint8Array(buffer.slice(0))); }
  catch { toast(t('无法读取 PDF 文字层，仍按文件导入：', 'Could not read text; importing anyway: ') + file.name); }
  const title = facts.title || file.name.replace(/\.pdf$/i, '');
  // An earlier attempt of this operation may have created the paper already.
  let made = null;
  if (op.started) made = await R.get(op.paperId).catch(error => { if (error.status === 404) return null; throw error; });
  if (made && made.body?.importOp !== op.key) made = null;
  let paper = null;
  if (!made && op.choice === undefined) {
    const hits = findDuplicates({ title, doi: facts.doi, arxiv: facts.arxiv }, papers().filter(p => p.id !== op.paperId));
    op.choice = '__new';
    if (hits.length) {
      const choice = await chooseDuplicate({ title }, hits);
      if (!choice) { op.choice = undefined; return { status: 'skipped' }; }
      op.choice = choice;
    }
  }
  if (!made && op.choice !== '__new') paper = R.item(op.choice);
  const blob = new File([buffer], file.name, { type: 'application/pdf' });
  const stored = await R.upload(blob, 'application/pdf', { onProgress, signal });
  if (usage && !R.items('attachment').some(a => a.body?.sha256 === stored.sha256)) {
    usage.files_used += Math.max(4096, stored.size);
    usage.files += 1;
  }
  if (paper) {
    // The same bytes are already attached to this paper: nothing to add.
    if (R.children(paper.id, 'attachment').some(a => a.body?.sha256 === stored.sha256 && a.body?.importOp !== op.key)) return { status: 'exists', paper };
    op.started = true;
    await addAttachment(paper, blob, { role: 'pdf', stored, id: op.attachmentId, op: op.key });
    return { status: 'ok', paper };
  }
  op.started = true;
  const created = made || await createOnce('paper', op.paperId, op.key, { title, body: {
    authors: facts.author ? facts.author.split(/\s*(?:;|,| and )\s*/).filter(Boolean) : [],
    doi: facts.doi || '', arxiv: facts.arxiv || '', year: null, venue: '', abstract: '', tags: [],
    status: 'unread', starred: false, projects: project ? [project] : [], links: project ? [project] : [],
    pageCount: facts.pages || null, added: Date.now(), importOp: op.key
  } });
  try {
    await addAttachment(R.item(created.id) || created, blob, { role: 'pdf', stored, id: op.attachmentId, op: op.key });
  } catch (error) {
    // A paper that cannot get its file is removed again; only this paper and what it referred
    // to are considered, and files uploaded recently are kept for other windows (FILE_GRACE).
    // If even that fails (offline), the retry finds and completes this same paper.
    if (error.code !== 'offline') {
      try { await R.trash(created.id); await R.purge(created.id); op.started = false; } catch { /* reported below */ }
    }
    throw error;
  }
  return { status: 'ok', paper: R.item(created.id) || created };
}

// A progress line with the current file's percentage and a Stop button. Stopping aborts the
// upload in flight (nothing is created for it) and skips the remaining files.
function importProgress(files) {
  const total = files.length;
  const controller = new AbortController();
  if (total < 2 && !files.some(f => f.size > R.CHUNK)) return { set() {}, percent() {}, done() {}, signal: controller.signal, cancelled: false };
  const node = el(`<div class="rs-import-progress" role="status" aria-live="polite"><span></span>
    <progress max="100" value="0"></progress><b>0%</b>
    <button class="btn btn--sm btn--ghost" type="button">${t('停止导入', 'Stop')}</button></div>`);
  let current = '';
  const state = { cancelled: false, signal: controller.signal,
    set(n, name) { current = name; node.querySelector('span').textContent = (total > 1 ? t(`正在导入 ${n}/${total}：`, `Importing ${n}/${total}: `) : t('正在导入：', 'Importing: ')) + name; this.percent(0, 1); },
    percent(done, all) {
      const pct = all ? Math.floor((done / all) * 100) : 0;
      node.querySelector('progress').value = pct;
      node.querySelector('b').textContent = pct + '%';
    },
    done() { node.remove(); } };
  node.querySelector('button').addEventListener('click', () => {
    state.cancelled = true;
    controller.abort();
    node.querySelector('span').textContent = t('正在停止…', 'Stopping…') + ' ' + current;
  });
  document.body.append(node);
  return state;
}

// Import PDFs one by one and report every file. Failed files can be retried from the report;
// an interrupted large upload continues from what the server already has.
export async function importPdfs(files, { project, ops = [] } = {}) {
  if (!files.length) return [];
  const { inspect } = await import('./pdf.js');
  const usage = await storageUsage();
  const created = [], results = [];
  const progress = importProgress(files);
  try {
    for (const [i, file] of files.entries()) {
      if (progress.cancelled) { results.push({ file, status: 'cancelled' }); continue; }
      progress.set(i + 1, file.name);
      const op = ops[i] || {};
      try {
        const result = await importOnePdf(file, { project, usage, inspect, signal: progress.signal, op,
          onProgress: (done, all) => progress.percent(done, all) });
        results.push({ file, op, ...result });
        if (result.status === 'ok') created.push(result.paper);
      } catch (error) {
        const status = error.name === 'AbortError' || progress.cancelled ? 'cancelled' : error.code === 'not_pdf_name' ? 'skipped' : 'failed';
        results.push({ file, op, status, error: status === 'cancelled' ? undefined : error });
      }
    }
  } finally { progress.done(); }
  const failed = results.filter(r => r.status === 'failed' || (r.status === 'cancelled' && !progress.cancelled));
  if (!failed.length) {
    for (const r of results.filter(r => r.error)) toast(r.file.name + ': ' + importErrorText(r.error), true);
    if (progress.cancelled) toast(t(`已停止导入，${created.length} 个 PDF 已导入；未完成的文件没有留下条目。`,
      `Import stopped. ${created.length} PDF(s) imported; unfinished files left no entries.`));
    else if (created.length) toast(t(`已导入 ${created.length} 个 PDF`, `Imported ${created.length} PDF(s)`));
    else if (results.some(r => r.status === 'exists')) toast(t('该 PDF 已在此文献中，未重复添加。', 'This PDF is already attached; nothing was added.'));
    return created;
  }
  const label = r => r.status === 'ok' ? t('已导入', 'Imported') : r.status === 'exists' ? t('已存在', 'Already attached')
    : r.status === 'cancelled' ? t('未导入（已停止）', 'Not imported (stopped)') : r.status === 'skipped' ? t('已跳过', 'Skipped')
    : t('失败', 'Failed');
  const retry = await dialog({
    title: t('部分 PDF 未能导入', 'Some PDFs were not imported'),
    body: `<ul class="rs-import-report">${results.map(r => `<li data-status="${r.status}"><b>${esc(r.file.name)}</b>
      <span class="tag">${label(r)}</span>${r.error && r.status !== 'skipped' ? `<small>${esc(importErrorText(r.error))}</small>` : ''}</li>`).join('')}</ul>
      <p class="panel__note">${t('失败的文件没有留下空条目，可以直接重试；大文件会从已上传的位置继续。', 'Failed files left no empty entries and can be retried; large files continue where the upload stopped.')}</p>`,
    ok: t(`重试 ${failed.length} 个文件`, `Retry ${failed.length} file(s)`), cancel: t('关闭', 'Close')
  });
  if (retry) created.push(...await importPdfs(failed.map(r => r.file), { project, ops: failed.map(r => r.op) }));
  return created;
}

const DUP_FIELDS = [['title', '标题', 'Title'], ['authors', '作者', 'Authors'], ['year', '年份', 'Year'],
  ['venue', '期刊或会议', 'Venue'], ['doi', 'DOI', 'DOI'], ['arxiv', 'arXiv', 'arXiv']];

function dupTable(incoming, existing, diff) {
  const show = (rec, key) => key === 'authors' ? authorsText(rec.authors || [], 4) : rec[key] ?? '';
  return `<table class="rs-table rs-dup__diff"><thead><tr><th></th><th>${t('导入的条目', 'Incoming entry')}</th>
    <th>${existing.pending ? t('同一文件中的条目', 'Entry in the same file') : t('文库中已有', 'In your library')}</th></tr></thead><tbody>
    ${DUP_FIELDS.map(([key, zh, en]) => `<tr class="${diff.includes(key) ? 'is-diff' : ''}"><th>${t(zh, en)}</th>
      <td>${esc(show(incoming, key))}</td><td>${esc(show(existing, key))}</td></tr>`).join('')}</tbody></table>`;
}

// Ask what to do with every entry that may already exist. Returns {index: {action, target}} or null.
async function reviewDuplicates(plan) {
  const flagged = plan.filter(p => p.matches.length);
  if (!flagged.length) return {};
  const recordOf = id => {
    if (id.startsWith('new:')) { const p = plan[+id.slice(4)]; return { ...p.body, title: p.title, pending: true }; }
    const p = R.item(id);
    return { ...(p?.body || {}), title: p?.title || id };
  };
  const blocks = flagged.map(p => {
    const incoming = { ...p.body, title: p.title };
    const level = p.matches[0].level;
    const tables = p.matches.map((m, k) => `<div data-for="${esc(m.id)}" ${k ? 'hidden' : ''}>${dupTable(incoming, recordOf(m.id), m.differences)}</div>`).join('');
    const picker = p.matches.length > 1 ? `<label class="rs-field">${t('合并到', 'Merge into')}<select name="t${p.index}">${p.matches
      .map(m => `<option value="${esc(m.id)}">${esc(recordOf(m.id).title)} · ${esc(reasonLabel(m.reason))}</option>`).join('')}</select></label>` : '';
    const action = level === 'certain' ? 'merge' : 'keep';
    return `<fieldset class="rs-dup" data-level="${level}"><legend>${esc(p.title)}</legend>
      <p class="panel__note">${level === 'certain'
        ? t('确定重复：', 'Same work: ') + esc(reasonLabel(p.matches[0].reason)) + t(' 相同', ' matches')
        : t('疑似重复：', 'Possible duplicate: ') + esc(reasonLabel(p.matches[0].reason)) + t('，标识符不冲突，请确认', '; no conflicting identifiers, please check')}</p>
      ${picker}${tables}
      <div class="rs-dup__acts">${[['keep', '保留两条', 'Keep both'], ['merge', '合并到已有条目', 'Merge into existing'], ['skip', '跳过此条', 'Skip']]
        .map(([v, zh, en]) => `<label class="rs-check"><input type="radio" name="a${p.index}" value="${v}" ${v === action ? 'checked' : ''}> ${t(zh, en)}</label>`).join('')}</div>
    </fieldset>`;
  }).join('');
  const batch = (scope, zh, en) => ['keep', 'merge', 'skip'].map(v => `<button type="button" class="btn btn--sm" data-batch="${scope}:${v}">${{
    keep: t('全部保留两条', 'Keep all'), merge: t('全部合并', 'Merge all'), skip: t('全部跳过', 'Skip all') }[v]}</button>`).join('');
  const answer = await dialog({
    title: t('检查可能重复的文献', 'Review possible duplicates'), wide: true,
    body: `<p>${t(`此 BibTeX 中有 ${flagged.length} 条可能已存在。合并只补全已有条目的空白字段，原有笔记、附件、批注、手写、阅读位置和 Notebook 全部保留。DOI 或 arXiv 编号不同的条目不会列在这里，会作为不同文献导入。`,
      `${flagged.length} entries of this BibTeX may already exist. Merging only fills empty fields of the existing paper; its notes, files, annotations, ink, reading position and notebooks stay. Entries with different DOIs or arXiv IDs are imported as separate papers and are not listed.`)}</p>
      <div class="rs-dup-batch"><span>${t('全部条目：', 'All entries: ')}</span>${batch('all')}</div>
      ${flagged.some(p => p.matches[0].level === 'possible') ? `<div class="rs-dup-batch"><span>${t('疑似重复：', 'Possible duplicates: ')}</span>${batch('possible')}</div>` : ''}
      <div class="rs-dups">${blocks}</div>`,
    ok: t('导入', 'Import'),
    onOpen(node) {
      node.addEventListener('click', e => {
        const btn = e.target.closest('[data-batch]');
        if (!btn) return;
        const [scope, value] = btn.dataset.batch.split(':');
        for (const set of node.querySelectorAll('.rs-dup')) {
          if (scope === 'possible' && set.dataset.level !== 'possible') continue;
          const radio = set.querySelector(`input[type=radio][value=${value}]`);
          if (radio) radio.checked = true;
        }
      });
      node.addEventListener('change', e => {
        if (!e.target.matches('select[name^=t]')) return;
        for (const box of e.target.closest('.rs-dup').querySelectorAll('[data-for]')) box.hidden = box.dataset.for !== e.target.value;
      });
    }
  });
  if (!answer) return null;
  return Object.fromEntries(flagged.map(p => [p.index, { action: answer['a' + p.index] || 'keep', target: answer['t' + p.index] || p.matches[0].id }]));
}

// Import a BibTeX file. Entries are classified first (see planImport); anything that may already
// exist is shown for review. Merging keeps the existing paper's ID and every child item and only
// fills its blank metadata. Different DOIs or arXiv IDs are never merged.
export async function importBibtex(text, { project } = {}) {
  const { entries, errors } = parseBibtex(text);
  const plan = planImport(entries, papers());
  const decisions = await reviewDuplicates(plan);
  if (!decisions) return { added: 0, linked: 0, skipped: 0, failed: 0, errors, cancelled: true };
  let added = 0, linked = 0, skipped = 0, failed = 0, separated = 0;
  const made = new Map();
  for (const entry of plan) {
    if (entry.empty) { skipped++; continue; }
    const body = project ? { ...entry.body, projects: [project], links: [project] } : entry.body;
    let { action, target } = decisions[entry.index] || { action: 'keep' };
    if (action === 'skip') { skipped++; continue; }
    if (action === 'merge' && target.startsWith('new:')) {
      target = made.get(+target.slice(4));
      if (!target) action = 'keep';
    }
    try {
      if (action === 'merge') {
        // Re-read the target each time (an earlier entry, another window or device may have
        // changed it) and check identifiers again: an entry is merged only into a paper whose
        // DOI and arXiv ID do not contradict it. A chain such as A←B then A←C, where B gave A
        // a DOI that differs from C's, imports C as its own paper instead (P1-06).
        let merged = false;
        for (let attempt = 0; attempt < 3 && !merged; attempt++) {
          const existing = await R.get(target);
          if (identifierConflict({ ...existing.body, title: existing.title }, { ...body, title: entry.title })) break;
          try {
            await R.save({ id: existing.id, kind: existing.kind, parent: existing.parent, version: existing.version,
              title: existing.title || entry.title, body: mergeMetadata(existing.body, body) });
            merged = true;
          } catch (error) { if (error.code !== 'conflict') throw error; }
        }
        if (merged) { made.set(entry.index, target); linked++; continue; }
        separated++;
        action = 'keep';
      }
      {
        const paper = await R.create('paper', { title: entry.title, body: { ...body, added: Date.now() } });
        made.set(entry.index, paper.id);
        added++;
      }
    } catch (error) {
      failed++;
      errors.push(entry.title + ': ' + errorText(error));
    }
  }
  return { added, linked, skipped, failed, separated, errors };
}

export async function lookupAndApply(paper, identifier) {
  const meta = await R.metadata(identifier);
  const body = { ...paper.body };
  for (const key of ['authors', 'year', 'venue', 'abstract', 'doi', 'arxiv', 'volume', 'issue', 'pages', 'publisher', 'url', 'type']) {
    if (meta[key] !== undefined && meta[key] !== '' && meta[key] !== null) body[key] = meta[key];
  }
  if (meta.pdf) body.pdfUrl = meta.pdf;
  return R.save({ ...paper, title: meta.title || paper.title, body });
}

// ---------- library list ----------

function matches(p, q) {
  if (!q) return true;
  const b = p.body || {};
  const hay = [p.title, ...(b.authors || []), b.doi, b.arxiv, b.venue, b.year, b.citekey, ...(b.tags || [])].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).every(w => hay.includes(w));
}

export async function libraryView(root, scope = 'all', arg = '') {
  const positions = await R.positions();
  const lastRead = p => Math.max(0, ...R.children(p.id, 'attachment').map(a => positions[a.id]?.updated || 0));
  let list = papers();
  const project = scope === 'project' ? R.item(arg) : null;
  if (scope === 'recent') list = list.filter(p => lastRead(p)).sort((a, b) => lastRead(b) - lastRead(a));
  if (scope === 'starred') list = list.filter(p => p.body?.starred);
  if (scope === 'toread') list = list.filter(p => (p.body?.status || 'unread') === 'unread');
  if (scope === 'reading') list = list.filter(p => p.body?.status === 'reading');
  if (scope === 'read') list = list.filter(p => p.body?.status === 'read');
  if (project) {
    const ids = descendantsOf(project.id);
    list = list.filter(p => (p.body?.projects || []).some(x => ids.has(x)));
  }
  if (scope === 'tag') list = list.filter(p => (p.body?.tags || []).includes(arg));
  const scoped = list;
  list = list.filter(p => matches(p, filter.q) && (!filter.status || (p.body?.status || 'unread') === filter.status) &&
    (!filter.tag || (p.body?.tags || []).includes(filter.tag)));
  if (filter.fulltext && filter.q.length > 1) {
    try {
      const hits = new Set((await R.search(filter.q, ['paper', 'note', 'annotation', 'attachment'])).map(h => {
        const item = R.item(h.id);
        return item?.kind === 'paper' ? item.id : item?.parent;
      }));
      list = scoped.filter(p => hits.has(p.id) || matches(p, filter.q));
    } catch { /* keep local filter */ }
  }
  const sorters = {
    added: (a, b) => b.created - a.created,
    updated: (a, b) => b.updated - a.updated,
    title: (a, b) => a.title.localeCompare(b.title),
    year: (a, b) => (b.body?.year || 0) - (a.body?.year || 0),
    author: (a, b) => (a.body?.authors?.[0] || '').localeCompare(b.body?.authors?.[0] || ''),
    read: (a, b) => lastRead(b) - lastRead(a)
  };
  if (scope !== 'recent') list.sort(sorters[filter.sort] || sorters.added);
  const scopes = [
    ['all', t('全部文献', 'All papers'), papers().length],
    ['recent', t('最近阅读', 'Recently read')],
    ['starred', t('收藏', 'Starred'), papers().filter(p => p.body?.starred).length],
    ['toread', t('待读', 'To read'), papers().filter(p => (p.body?.status || 'unread') === 'unread').length],
    ['reading', t('在读', 'Reading')],
    ['read', t('已读', 'Read')]
  ];
  const tags = tagsOf(papers());
  const title = project ? project.title : scope === 'tag' ? '#' + arg : scopes.find(s => s[0] === scope)?.[1] || t('全部文献', 'All papers');
  root.innerHTML = `<div class="rs-library">
    <aside class="rs-side" aria-label="${t('文献分类', 'Library sections')}">
      <nav class="rs-side__group">${scopes.map(([key, label, count]) => `<a class="rs-side__item" href="#/research/library/${key}" ${scope === key ? 'aria-current="page"' : ''}>
        <span>${label}</span>${count !== undefined ? `<b>${count}</b>` : ''}</a>`).join('')}</nav>
      <div class="rs-side__head"><span class="eyebrow">${t('研究项目', 'Projects')}</span>
        <button class="linkbtn" data-act="new-project" title="${t('新建项目', 'New project')}">＋</button></div>
      <nav class="rs-side__group">${projectTree().map(p => `<a class="rs-side__item" style="--depth:${p.depth}" href="#/research/library/project/${p.id}"
          ${project?.id === p.id ? 'aria-current="page"' : ''}><span>${esc(p.title)}</span>
          <b>${papers().filter(x => (x.body?.projects || []).includes(p.id)).length}</b></a>`).join('') ||
        `<p class="panel__note rs-side__empty">${t('按课题、论文或综述建立项目，可多级嵌套。', 'Group papers by topic. Projects can nest.')}</p>`}</nav>
      ${tags.length ? `<div class="rs-side__head"><span class="eyebrow">${t('标签', 'Tags')}</span></div>
      <div class="rs-tags">${tags.slice(0, 40).map(([tag, n]) => `<a class="chip" href="#/research/library/tag/${encodeURIComponent(tag)}"
        aria-pressed="${scope === 'tag' && arg === tag}">${esc(tag)} <b>${n}</b></a>`).join('')}</div>` : ''}
    </aside>
    <section class="rs-main" data-drop>
      <header class="rs-toolbar">
        <h3 class="rs-h">${esc(title)}</h3>
        ${project ? `<button class="btn btn--sm btn--ghost" data-act="edit-project">${t('编辑项目', 'Edit project')}</button>` : ''}
        <span class="spacer"></span>
        <button class="btn btn--sm" data-act="add-id">${t('DOI / arXiv 添加', 'Add by DOI / arXiv')}</button>
        <button class="btn btn--sm" data-act="new">${t('手动新建', 'New entry')}</button>
        <button class="btn btn--sm" data-act="bib-in">${t('导入 BibTeX', 'Import BibTeX')}</button>
        <button class="btn btn--sm btn--solid" data-act="pdf">${t('导入 PDF', 'Import PDF')}</button>
      </header>
      <div class="rs-filters">
        <input type="search" name="q" value="${esc(filter.q)}" placeholder="${t('搜索标题、作者、DOI、标签…', 'Search title, author, DOI, tag…')}" aria-label="${t('搜索文献', 'Search papers')}">
        <label class="rs-check"><input type="checkbox" name="fulltext" ${filter.fulltext ? 'checked' : ''}> ${t('含笔记与全文', 'Include notes & text')}</label>
        <select name="status" aria-label="${t('阅读状态', 'Reading status')}">
          <option value="">${t('全部状态', 'Any status')}</option>
          ${['unread', 'reading', 'read'].map(s => `<option value="${s}" ${filter.status === s ? 'selected' : ''}>${statusLabel(s)}</option>`).join('')}
        </select>
        <select name="tag" aria-label="${t('标签', 'Tag')}"><option value="">${t('全部标签', 'Any tag')}</option>
          ${tags.map(([tag]) => `<option ${filter.tag === tag ? 'selected' : ''}>${esc(tag)}</option>`).join('')}</select>
        <select name="sort" aria-label="${t('排序', 'Sort')}">
          ${[['added', t('最近添加', 'Recently added')], ['updated', t('最近修改', 'Recently edited')], ['read', t('最近阅读', 'Recently read')],
            ['title', t('标题', 'Title')], ['year', t('年份', 'Year')], ['author', t('第一作者', 'First author')]]
            .map(([v, l]) => `<option value="${v}" ${filter.sort === v ? 'selected' : ''}>${l}</option>`).join('')}
        </select>
      </div>
      <div class="rs-batch" ${selected.size ? '' : 'hidden'}>
        <span>${t(`已选 ${selected.size} 篇`, `${selected.size} selected`)}</span>
        <button class="btn btn--sm" data-act="batch-status">${t('设置状态', 'Set status')}</button>
        <button class="btn btn--sm" data-act="batch-tag">${t('添加标签', 'Add tag')}</button>
        <button class="btn btn--sm" data-act="batch-project">${t('加入项目', 'Add to project')}</button>
        <button class="btn btn--sm" data-act="bib-out">${t('导出 BibTeX', 'Export BibTeX')}</button>
        <button class="btn btn--sm btn--danger" data-act="batch-trash">${t('移到回收站', 'Move to trash')}</button>
        <button class="linkbtn" data-act="batch-clear">${t('取消选择', 'Clear')}</button>
      </div>
      <div class="rs-list" role="list">
        ${list.map(p => paperRow(p, lastRead(p))).join('') || `<div class="empty"><p>${filter.q || filter.status || filter.tag
          ? t('没有符合条件的文献。', 'No papers match these filters.')
          : t('把 PDF 拖到这里，或用上方按钮导入文献。', 'Drop PDFs here or use the buttons above to add papers.')}</p></div>`}
      </div>
      <footer class="rs-foot"><span class="panel__note">${t(`共 ${list.length} 篇`, `${list.length} papers`)}</span>
        <span class="spacer"></span>
        <button class="linkbtn" data-act="bib-out-all">${t('导出当前列表为 BibTeX', 'Export this list as BibTeX')}</button></footer>
      <div class="rs-dropzone" hidden><p>${t('松开以导入 PDF', 'Drop to import PDFs')}</p></div>
    </section>
  </div>`;

  const rerender = () => libraryView(root, scope, arg);
  const remember = () => { try { sessionStorage.setItem(FILTER_KEY, JSON.stringify(filter)); } catch { /* ignore */ } };
  let typing;
  root.querySelector('[name=q]').addEventListener('input', e => {
    filter.q = e.target.value;
    remember();
    clearTimeout(typing);
    typing = setTimeout(async () => {
      const pos = e.target.selectionStart;
      await rerender();
      const box = root.querySelector('[name=q]');
      box.focus();
      box.setSelectionRange(pos, pos);
    }, 220);
  });
  for (const name of ['status', 'tag', 'sort']) {
    root.querySelector(`[name=${name}]`).addEventListener('change', e => { filter[name] = e.target.value; remember(); rerender(); });
  }
  root.querySelector('[name=fulltext]').addEventListener('change', e => { filter.fulltext = e.target.checked; remember(); rerender(); });
  root.querySelector('.rs-list').addEventListener('change', e => {
    if (e.target.name !== 'pick') return;
    e.target.checked ? selected.add(e.target.value) : selected.delete(e.target.value);
    rerender();
  });
  root.querySelector('.rs-list').addEventListener('click', async e => {
    const star = e.target.closest('[data-star]');
    if (!star) return;
    e.preventDefault();
    const p = R.item(star.dataset.star);
    await R.save({ ...p, body: { ...p.body, starred: !p.body?.starred } });
    rerender();
  });

  const zone = root.querySelector('[data-drop]'), overlay = root.querySelector('.rs-dropzone');
  zone.addEventListener('dragover', e => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); overlay.hidden = false; } });
  zone.addEventListener('dragleave', e => { if (!zone.contains(e.relatedTarget)) overlay.hidden = true; });
  zone.addEventListener('drop', async e => {
    e.preventDefault();
    overlay.hidden = true;
    const files = [...e.dataTransfer.files];
    const bib = files.filter(f => /\.(bib|bibtex)$/i.test(f.name));
    await importPdfs(files.filter(f => !bib.includes(f)), { project: project?.id });
    for (const f of bib) await reportBib(await importBibtex(await f.text(), { project: project?.id }));
    rerender();
  });

  root.querySelector('.rs-library').addEventListener('click', async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const chosen = () => [...selected].map(R.item).filter(Boolean);
    try {
      if (act === 'pdf') {
        const files = await pickFiles({ accept: 'application/pdf,.pdf', multiple: true });
        if (files.length) { await importPdfs(files, { project: project?.id }); rerender(); }
      } else if (act === 'new') {
        const p = await R.create('paper', { title: t('未命名文献', 'Untitled paper'), body: { authors: [], tags: [], status: 'unread',
          projects: project ? [project.id] : [], links: project ? [project.id] : [], added: Date.now() } });
        location.hash = '#/research/paper/' + p.id + '/info/edit';
      } else if (act === 'add-id') {
        const answer = await dialog({ title: t('按 DOI 或 arXiv 添加', 'Add by DOI or arXiv'),
          body: `<label class="rs-field">${t('DOI、arXiv 编号或链接', 'DOI, arXiv ID or link')}
            <input name="id" required placeholder="10.1038/nature14539 · 1706.03762"></label>
            <label class="rs-check"><input type="checkbox" name="pdf" checked> ${t('arXiv 论文同时下载 PDF', 'Also download the arXiv PDF')}</label>
            <p class="panel__note">${t('仅向 Crossref 或 arXiv 发送这个编号。', 'Only this identifier is sent to Crossref or arXiv.')}</p>`,
          ok: t('获取', 'Fetch') });
        if (!answer) return;
        const meta = await R.metadata(answer.id);
        const hits = findDuplicates(meta, papers());
        let paper = null;
        if (hits.length) {
          const choice = await chooseDuplicate(meta, hits);
          if (!choice) return;
          if (choice !== '__new') paper = R.item(choice);
        }
        if (!paper) paper = await R.create('paper', { title: meta.title, body: { ...meta, pdf: undefined, tags: [], status: 'unread',
          projects: project ? [project.id] : [], links: project ? [project.id] : [], added: Date.now() } });
        if (answer.pdf && meta.pdf) {
          toast(t('正在下载 arXiv PDF…', 'Downloading the arXiv PDF…'));
          const stored = await R.fetchArxivPdf(meta.pdf);
          await addAttachment(paper, { name: (meta.arxiv || 'arxiv') + '.pdf', size: stored.size, type: 'application/pdf' },
            { role: 'pdf', sha: stored.sha256 });
        }
        location.hash = '#/research/paper/' + paper.id;
      } else if (act === 'bib-in') {
        const [file] = await pickFiles({ accept: '.bib,.bibtex,text/plain' });
        if (file) { await reportBib(await importBibtex(await file.text(), { project: project?.id })); rerender(); }
      } else if (act === 'bib-out' || act === 'bib-out-all') {
        const rows = act === 'bib-out' ? chosen() : list;
        if (rows.length) R.download('omni-library.bib', toBibtex(rows), 'application/x-bibtex');
      } else if (act === 'new-project') {
        await editProject(null, project?.id);
        rerender();
      } else if (act === 'edit-project') {
        const result = await editProject(project);
        if (result === 'deleted') location.hash = '#/research/library';
        else rerender();
      } else if (act === 'batch-clear') {
        selected.clear(); rerender();
      } else if (act === 'batch-status') {
        const answer = await dialog({ title: t('设置阅读状态', 'Set reading status'), body: `<select name="status">${['unread', 'reading', 'read']
          .map(s => `<option value="${s}">${statusLabel(s)}</option>`).join('')}</select>` });
        if (!answer) return;
        for (const p of chosen()) await R.save({ ...p, body: { ...p.body, status: answer.status } });
        rerender();
      } else if (act === 'batch-tag') {
        const answer = await dialog({ title: t('添加标签', 'Add tag'), body: `<input name="tag" required aria-label="tag">` });
        if (!answer?.tag.trim()) return;
        for (const p of chosen()) {
          const tags = [...new Set([...(p.body?.tags || []), answer.tag.trim()])];
          await R.save({ ...p, body: { ...p.body, tags } });
        }
        rerender();
      } else if (act === 'batch-project') {
        const tree = projectTree();
        if (!tree.length) return toast(t('请先新建研究项目。', 'Create a project first.'));
        const answer = await dialog({ title: t('加入项目', 'Add to project'), body: `<select name="project">${tree
          .map(p => `<option value="${p.id}">${'　'.repeat(p.depth)}${esc(p.title)}</option>`).join('')}</select>` });
        if (!answer) return;
        for (const p of chosen()) await R.save({ ...p, body: withProject(p.body, answer.project) });
        rerender();
      } else if (act === 'batch-trash') {
        const rows = chosen();
        if (!await confirmAction(t(`将 ${rows.length} 篇文献及其笔记、附件移到回收站？可在「管理」中恢复。`,
          `Move ${rows.length} papers with their notes and files to the trash? You can restore them under Manage.`), t('移到回收站', 'Move to trash'))) return;
        for (const p of rows) await R.trash(p.id);
        selected.clear();
        rerender();
      }
    } catch (error) {
      toast(errorText(error), true);
    }
  });
}

function withProject(body, projectId) {
  const projects = [...new Set([...(body.projects || []), projectId])];
  const links = [...new Set([...(body.links || []), projectId])];
  return { ...body, projects, links };
}

async function reportBib(result) {
  const { added, linked, skipped, separated = 0, failed = 0, errors } = result;
  if (result.cancelled) return toast(t('已取消 BibTeX 导入，文库未改动。', 'BibTeX import cancelled; the library is unchanged.'));
  const malformed = errors.length - failed;
  toast(t(`BibTeX：新增 ${added} 条，合并 ${linked} 条已有文献${skipped ? `，跳过 ${skipped} 条` : ''}${separated ? `；其中 ${separated} 条因 DOI 或 arXiv 编号与目标不同未合并，已作为独立文献新增` : ''}${failed ? `，${failed} 条保存失败` : ''}${malformed ? `，${malformed} 条格式错误` : ''}`,
    `BibTeX: ${added} added, ${linked} merged into existing${skipped ? `, ${skipped} skipped` : ''}${separated ? `; ${separated} not merged because their DOI or arXiv ID differs from the target, added as separate papers` : ''}${failed ? `, ${failed} failed to save` : ''}${malformed ? `, ${malformed} malformed` : ''}`), errors.length > 0);
  return result;
}

async function editProject(project, parent = null) {
  const others = projectTree().filter(p => !project || !descendantsOf(project.id).has(p.id));
  const answer = await dialog({
    title: project ? t('编辑项目', 'Edit project') : t('新建研究项目', 'New project'),
    body: `<label class="rs-field">${t('名称', 'Name')}<input name="title" required value="${esc(project?.title || '')}"></label>
      <label class="rs-field">${t('上级项目', 'Parent project')}<select name="parent"><option value="">${t('（无）', '(none)')}</option>
        ${others.map(p => `<option value="${p.id}" ${(project?.parent || parent) === p.id ? 'selected' : ''}>${'　'.repeat(p.depth)}${esc(p.title)}</option>`).join('')}
      </select></label>
      <label class="rs-field">${t('说明', 'Description')}<textarea name="description" rows="3">${esc(project?.body?.description || '')}</textarea></label>
      ${project ? `<label class="rs-check"><input type="checkbox" name="remove"> ${t('删除此项目（文献保留在文库中）', 'Delete this project (papers stay in the library)')}</label>` : ''}`,
    ok: t('保存', 'Save')
  });
  if (!answer) return null;
  if (project && answer.remove) {
    for (const p of papers().filter(x => (x.body?.projects || []).includes(project.id))) {
      await R.save({ ...p, body: { ...p.body, projects: p.body.projects.filter(x => x !== project.id),
        links: (p.body.links || []).filter(x => x !== project.id) } });
    }
    await R.trash(project.id);
    return 'deleted';
  }
  if (project) return R.save({ ...project, title: answer.title, parent: answer.parent || null, body: { ...project.body, description: answer.description } });
  return R.create('project', { title: answer.title, parent: answer.parent || null, body: { description: answer.description } });
}

function paperRow(p, read) {
  const b = p.body || {};
  const files = R.children(p.id, 'attachment').length;
  const notes = R.paperNotes(p.id).length;
  const books = R.backlinks(p.id).map(R.item).filter(x => x?.kind === 'notebook').length;
  return `<div class="rs-row" role="listitem">
    <input type="checkbox" name="pick" value="${p.id}" ${selected.has(p.id) ? 'checked' : ''} aria-label="${t('选择', 'Select')}">
    <button class="rs-star" data-star="${p.id}" aria-pressed="${!!b.starred}" title="${t('收藏', 'Star')}">${b.starred ? '★' : '☆'}</button>
    <a class="rs-row__main" href="#/research/paper/${p.id}">
      <span class="rs-row__title">${esc(p.title || t('未命名', 'Untitled'))}</span>
      <span class="rs-row__meta">${esc(authorsText(b.authors))}${b.venue ? ' · ' + esc(b.venue) : ''}${b.year ? ' · ' + b.year : ''}</span>
      ${(b.tags || []).length ? `<span class="rs-row__tags">${b.tags.map(x => `<span class="tag tag--plain">${esc(x)}</span>`).join('')}</span>` : ''}
    </a>
    <span class="rs-row__side">
      <span class="tag rs-status rs-status--${b.status || 'unread'}">${statusLabel(b.status)}</span>
      <span class="rs-counts" title="${t('附件 · 笔记 · Notebook', 'Files · notes · notebooks')}">${files}·${notes}·${books}</span>
      ${read ? `<time class="when">${day(read)}</time>` : ''}
    </span>
  </div>`;
}

// ---------- paper page ----------

export const PAPER_TABS = [
  ['info', '文献信息', 'Details'], ['read', 'PDF 原文', 'PDF'], ['notes', '阅读笔记', 'Notes'],
  ['ink', '手写批注', 'Handwriting'], ['notebooks', '实验 Notebook', 'Notebooks'], ['files', '附件与补充材料', 'Files']
];

export function paperHeader(paper, tab) {
  const b = paper.body || {};
  const pdf = primaryPdf(paper);
  return `<header class="rs-paper-head">
    <div class="rs-paper-head__text">
      <a class="linkbtn" href="#/research/library">← ${t('文献库', 'Library')}</a>
      <h3 class="rs-paper-title">${esc(paper.title || t('未命名', 'Untitled'))}</h3>
      <p class="rs-row__meta">${esc(authorsText(b.authors, 6))}${b.venue ? ' · ' + esc(b.venue) : ''}${b.year ? ' · ' + b.year : ''}
        ${b.doi ? ` · <a href="https://doi.org/${esc(b.doi)}" target="_blank" rel="noopener noreferrer">doi:${esc(b.doi)}</a>` : ''}</p>
    </div>
    <div class="rs-paper-head__actions">
      <button class="rs-star" data-paper-star aria-pressed="${!!b.starred}" title="${t('收藏', 'Star')}">${b.starred ? '★' : '☆'}</button>
      <select data-paper-status aria-label="${t('阅读状态', 'Reading status')}">${['unread', 'reading', 'read']
        .map(s => `<option value="${s}" ${(b.status || 'unread') === s ? 'selected' : ''}>${statusLabel(s)}</option>`).join('')}</select>
      ${pdf ? `<a class="btn btn--sm btn--solid" href="#/research/paper/${paper.id}/read">${t('阅读 PDF', 'Read PDF')}</a>` : ''}
    </div>
    <nav class="rs-tabs" aria-label="${t('文献内容', 'Paper sections')}">${PAPER_TABS.map(([key, zh, en]) =>
      `<a href="#/research/paper/${paper.id}/${key}" ${tab === key ? 'aria-current="page"' : ''}>${t(zh, en)}${countFor(paper, key)}</a>`).join('')}</nav>
  </header>`;
}

function countFor(paper, key) {
  const n = { notes: R.paperNotes(paper.id).length,
    ink: R.children(paper.id, 'ink').length, files: R.children(paper.id, 'attachment').length,
    notebooks: R.backlinks(paper.id).map(R.item).filter(x => x?.kind === 'notebook').length }[key];
  return n ? ` <b>${n}</b>` : '';
}

export function bindPaperHeader(root, paper, rerender) {
  root.querySelector('[data-paper-star]')?.addEventListener('click', async () => {
    const p = R.item(paper.id);
    await R.save({ ...p, body: { ...p.body, starred: !p.body?.starred } }).catch(e => toast(errorText(e), true));
    rerender();
  });
  root.querySelector('[data-paper-status]')?.addEventListener('change', async e => {
    const p = R.item(paper.id);
    await R.save({ ...p, body: { ...p.body, status: e.target.value } }).catch(err => toast(errorText(err), true));
  });
}

const FIELDS = [
  ['title', '标题', 'Title'], ['authors', '作者（每行一位）', 'Authors (one per line)'], ['year', '年份', 'Year'],
  ['type', '类型', 'Type'], ['venue', '期刊或会议', 'Journal or conference'], ['volume', '卷', 'Volume'],
  ['issue', '期', 'Issue'], ['pages', '页码', 'Pages'], ['publisher', '出版者', 'Publisher'], ['doi', 'DOI', 'DOI'],
  ['arxiv', 'arXiv', 'arXiv'], ['url', '来源链接', 'Source URL'], ['citekey', '引用键', 'Citation key'],
  ['tags', '标签（逗号分隔）', 'Tags (comma separated)'], ['abstract', '摘要', 'Abstract']
];
const TYPES = [['article', '期刊论文', 'Journal article'], ['inproceedings', '会议论文', 'Conference paper'], ['preprint', '预印本', 'Preprint'],
  ['book', '图书', 'Book'], ['incollection', '书章', 'Book chapter'], ['thesis', '学位论文', 'Thesis'], ['report', '报告', 'Report'], ['misc', '其他', 'Other']];

export function infoView(root, paper, editing) {
  const b = paper.body || {};
  const dupes = findDuplicates({ title: paper.title, doi: b.doi, arxiv: b.arxiv, year: b.year }, papers().filter(p => p.id !== paper.id));
  const projects = projectTree();
  const value = key => key === 'title' ? paper.title : key === 'authors' ? (b.authors || []).join('\n') :
    key === 'tags' ? (b.tags || []).join(', ') : b[key] ?? '';
  const files = R.children(paper.id, 'attachment');
  const notes = R.paperNotes(paper.id);
  const books = R.backlinks(paper.id).map(R.item).filter(x => x?.kind === 'notebook');
  const pane = el(`<div class="rs-pad">
    ${dupes.length ? `<p class="fb fb--ask"><span>${t('文库中可能有重复条目：', 'Possible duplicates in the library: ')}
      ${dupes.map(d => `<a class="linkbtn" href="#/research/paper/${d.id}">${esc(R.item(d.id)?.title)}</a>`).join(' · ')}</span>
      <button class="btn btn--sm" data-act="merge">${t('合并到此条目', 'Merge into this entry')}</button></p>` : ''}
    <div class="rs-info-grid">
      <form class="panel rs-meta" ${editing ? '' : 'data-readonly'}>
        <header class="panel__head"><h4 class="panel__title">${t('元数据', 'Metadata')}</h4>
          <span class="spacer"></span>
          ${editing ? `<button type="button" class="btn btn--sm" data-act="lookup">${t('从 DOI/arXiv 补全', 'Fill from DOI/arXiv')}</button>
            <button type="submit" class="btn btn--sm btn--solid">${t('保存', 'Save')}</button>`
            : `<a class="btn btn--sm" href="#/research/paper/${paper.id}/info/edit">${t('编辑', 'Edit')}</a>`}
        </header>
        ${editing ? FIELDS.map(([key, zh, en]) => `<label class="rs-field rs-field--${key}">${t(zh, en)}
          ${key === 'abstract' || key === 'authors' ? `<textarea name="${key}" rows="${key === 'abstract' ? 7 : 3}">${esc(value(key))}</textarea>`
            : key === 'type' ? `<select name="type">${TYPES.map(([v, z, e]) => `<option value="${v}" ${b.type === v ? 'selected' : ''}>${t(z, e)}</option>`).join('')}</select>`
            : `<input name="${key}" value="${esc(value(key))}" ${key === 'title' ? 'required' : ''} ${key === 'year' ? 'inputmode="numeric" pattern="\\d{3,4}"' : ''}>`}
          </label>`).join('') +
          `<fieldset class="rs-field"><legend>${t('研究项目', 'Projects')}</legend><div class="rs-tags">${projects.map(p => `<label class="rs-check">
            <input type="checkbox" name="project:${p.id}" ${(b.projects || []).includes(p.id) ? 'checked' : ''}> ${esc(p.title)}</label>`).join('') ||
            `<span class="panel__note">${t('尚无项目', 'No projects yet')}</span>`}</div></fieldset>`
        : `<dl class="rs-dl">${FIELDS.filter(([k]) => k !== 'title' && value(k) !== '' && value(k) !== null).map(([key, zh, en]) =>
            `<dt>${t(zh, en).replace(/（.*）|\(.*\)/, '')}</dt><dd class="${key === 'abstract' ? 'rs-abstract' : ''}">${key === 'url' ? `<a href="${esc(value(key))}" target="_blank" rel="noopener noreferrer">${esc(value(key))}</a>` :
              key === 'type' ? esc(t(...(TYPES.find(x => x[0] === b.type) || [, b.type, b.type]).slice(1))) : esc(value(key))}</dd>`).join('')}
            ${(b.projects || []).length ? `<dt>${t('研究项目', 'Projects')}</dt><dd>${b.projects.map(id => R.item(id)).filter(Boolean)
              .map(p => `<a class="chip" href="#/research/library/project/${p.id}">${esc(p.title)}</a>`).join(' ')}</dd>` : ''}
            <dt>${t('添加时间', 'Added')}</dt><dd>${when(paper.created)}</dd></dl>`}
      </form>
      <aside class="stack rs-hub">
        <section class="panel"><header class="panel__head"><h4 class="panel__title">${t('原文与附件', 'Files')}</h4>
          <a class="linkbtn" href="#/research/paper/${paper.id}/files">${t('管理', 'Manage')} →</a></header>
          ${files.map(a => `<a class="rs-mini" href="#/research/paper/${paper.id}/${a.body?.mime === 'application/pdf' ? 'read/' + a.id : 'files'}">
            <span>${esc(a.body?.name || a.title)}</span><small>${esc(roleLabel(a.body?.role))}</small></a>`).join('') ||
            `<p class="panel__note">${t('还没有 PDF 或附件。', 'No PDF or files yet.')}</p>`}
          ${b.pdfUrl && !files.length ? `<button class="btn btn--sm" data-act="arxiv-pdf">${t('下载 arXiv PDF', 'Download arXiv PDF')}</button>` : ''}
        </section>
        <section class="panel"><header class="panel__head"><h4 class="panel__title">${t('阅读笔记', 'Notes')}</h4>
          <a class="linkbtn" href="#/research/paper/${paper.id}/notes">${t('全部', 'All')} →</a></header>
          ${notes.slice(0, 5).map(n => `<a class="rs-mini" href="#/research/paper/${paper.id}/notes/${n.id}"><span>${esc(n.title || t('未命名笔记', 'Untitled note'))}</span><small>${day(n.updated)}</small></a>`).join('') ||
            `<p class="panel__note">${t('还没有笔记。', 'No notes yet.')}</p>`}
        </section>
        <section class="panel"><header class="panel__head"><h4 class="panel__title">${t('实验 Notebook', 'Notebooks')}</h4>
          <a class="linkbtn" href="#/research/paper/${paper.id}/notebooks">${t('全部', 'All')} →</a></header>
          ${books.map(n => `<a class="rs-mini" href="#/research/notebook/${n.id}"><span>${esc(n.title)}</span><small>${day(n.updated)}</small></a>`).join('') ||
            `<p class="panel__note">${t('还没有关联的 Notebook。', 'No linked notebooks.')}</p>`}
        </section>
        <section class="panel"><header class="panel__head"><h4 class="panel__title">${t('导出与备份', 'Export & backup')}</h4></header>
          <div class="row">
            <button class="btn btn--sm" data-act="bib">BibTeX</button>
            <button class="btn btn--sm" data-act="backup">${t('备份此文献 (.zip)', 'Back up this paper (.zip)')}</button>
            <button class="btn btn--sm btn--danger" data-act="trash">${t('移到回收站', 'Move to trash')}</button>
          </div></section>
      </aside>
    </div></div>`);
  root.append(pane);
  const form = pane.querySelector('form');
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const projectsChosen = projects.filter(p => form.querySelector(`[name="project:${p.id}"]`)?.checked).map(p => p.id);
    const current = R.item(paper.id);
    const body = { ...current.body };
    for (const [key] of FIELDS) {
      if (key === 'title') continue;
      if (key === 'authors') body.authors = data.authors.split('\n').map(s => s.trim()).filter(Boolean);
      else if (key === 'tags') body.tags = [...new Set(data.tags.split(/[,，;]/).map(s => s.trim()).filter(Boolean))];
      else if (key === 'year') body.year = data.year ? parseInt(data.year, 10) : null;
      else if (key === 'doi') body.doi = normalizeDoi(data.doi) || data.doi.trim();
      else if (key === 'arxiv') body.arxiv = normalizeArxiv(data.arxiv) || data.arxiv.trim();
      else body[key] = data[key].trim();
    }
    body.links = [...new Set([...(body.links || []).filter(id => R.item(id)?.kind !== 'project'), ...projectsChosen])];
    body.projects = projectsChosen;
    try {
      await R.save({ ...current, title: data.title, body });
      toast(t('已保存', 'Saved'));
      location.hash = '#/research/paper/' + paper.id + '/info';
    } catch (error) { toast(errorText(error), true); }
  });
  pane.addEventListener('click', async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    try {
      if (act === 'lookup') {
        const doi = form.querySelector('[name=doi]').value || form.querySelector('[name=arxiv]').value;
        const answer = doi ? { id: doi } : await dialog({ title: t('补全元数据', 'Fill metadata'),
          body: `<label class="rs-field">DOI / arXiv<input name="id" required></label>` });
        if (!answer) return;
        await lookupAndApply(R.item(paper.id), answer.id);
        toast(t('已补全元数据', 'Metadata updated'));
        location.hash = '#/research/paper/' + paper.id + '/info';
      } else if (act === 'backup') {
        const done = await R.backup(paper.id, R.safeName(paper.title));
        if (done.volumes > 1) toast(t(`此文献备份较大，已分为 ${done.volumes} 卷：${done.names.join('、')}`, `Split into ${done.volumes} volumes: ${done.names.join(', ')}`));
      } else if (act === 'bib') {
        R.download(R.safeName(paper.body?.citekey || paper.title) + '.bib', toBibtex([R.item(paper.id)]), 'application/x-bibtex');
      } else if (act === 'trash') {
        if (await confirmAction(t('将此文献及其笔记、附件、批注移到回收站？', 'Move this paper with its notes, files and annotations to the trash?'), t('移到回收站', 'Move to trash'))) {
          await R.trash(paper.id);
          location.hash = '#/research/library';
        }
      } else if (act === 'arxiv-pdf') {
        toast(t('正在下载…', 'Downloading…'));
        const stored = await R.fetchArxivPdf(paper.body.pdfUrl);
        await addAttachment(R.item(paper.id), { name: (paper.body.arxiv || 'paper') + '.pdf', type: 'application/pdf', size: stored.size }, { sha: stored.sha256, role: 'pdf' });
        location.hash = '#/research/paper/' + paper.id + '/read';
      } else if (act === 'merge') {
        await mergeInto(paper, dupes.map(d => d.id));
        location.reload();
      }
    } catch (error) { toast(errorText(error), true); }
  });
}

// Move everything that belongs to the duplicates under this paper, then trash them.
async function mergeInto(paper, ids) {
  if (!await confirmAction(t('把重复条目的附件、笔记、批注和关联移到此条目，并将重复条目移到回收站？', 'Move files, notes, annotations and links from the duplicates here and trash the duplicates?'), t('合并', 'Merge'), false)) return;
  await R.load(true);
  for (const id of ids) {
    for (const child of R.items().filter(i => i.parent === id)) {
      const full = await R.get(child.id);
      await R.save({ ...full, parent: paper.id });
    }
    for (const src of R.backlinks(id)) {
      const full = await R.get(src);
      const links = [...new Set((full.body.links || []).map(x => x === id ? paper.id : x))];
      let body = { ...full.body, links };
      if (typeof body.text === 'string') body.text = body.text.split('omni://' + id).join('omni://' + paper.id);
      await R.save({ ...full, body });
    }
    const dup = R.item(id);
    const current = R.item(paper.id);
    const body = { ...current.body };
    for (const [k, v] of Object.entries(dup.body || {})) if (body[k] === undefined || body[k] === '' || body[k] === null) body[k] = v;
    body.tags = [...new Set([...(current.body.tags || []), ...(dup.body.tags || [])])];
    body.projects = [...new Set([...(current.body.projects || []), ...(dup.body.projects || [])])];
    await R.save({ ...current, body });
    await R.trash(id);
  }
}

export const roleLabel = role => ({ pdf: t('原文 PDF', 'Original PDF'), supplement: t('补充材料', 'Supplement'),
  annotated: t('批注版 PDF', 'Annotated PDF'), goodnotes: 'Goodnotes', data: t('实验数据', 'Data'), image: t('图片', 'Image'),
  code: t('代码', 'Code') }[role] || role || t('附件', 'File'));

export function filesView(root, paper) {
  const files = R.children(paper.id, 'attachment').sort((a, b) => (a.body?.added || a.created) - (b.body?.added || b.created));
  const pane = el(`<div class="rs-pad stack">
    <section class="panel" data-drop>
      <header class="panel__head"><h4 class="panel__title">${t('附件与补充材料', 'Files & supplements')}</h4><span class="spacer"></span>
        <button class="btn btn--sm btn--solid" data-act="upload">${t('上传附件', 'Upload files')}</button></header>
      <table class="rs-table"><thead><tr><th>${t('文件', 'File')}</th><th>${t('类型', 'Role')}</th><th>${t('版本说明', 'Version note')}</th>
        <th>${t('大小', 'Size')}</th><th>${t('添加', 'Added')}</th><th></th></tr></thead><tbody>
        ${files.map(a => `<tr data-id="${a.id}">
          <td><a href="${R.fileUrl(a.body.sha256, a.body.name)}" target="_blank" rel="noopener">${esc(a.body.name)}</a>
            ${paper.body?.primary === a.id ? `<span class="tag">${t('主 PDF', 'Main PDF')}</span>` : ''}</td>
          <td><select data-role aria-label="${t('类型', 'Role')}">${['pdf', 'supplement', 'annotated', 'goodnotes', 'data', 'code', 'image']
            .map(r => `<option value="${r}" ${a.body.role === r ? 'selected' : ''}>${roleLabel(r)}</option>`).join('')}</select></td>
          <td><input data-label value="${esc(a.body.label || '')}" placeholder="${t('如 Goodnotes 第 2 版', 'e.g. Goodnotes v2')}"></td>
          <td class="when">${size(a.body.size)}</td><td class="when">${day(a.created)}</td>
          <td class="rs-actions">${a.body.mime === 'application/pdf' ? `<a class="linkbtn" href="#/research/paper/${paper.id}/read/${a.id}">${t('阅读', 'Read')}</a>` : ''}
            ${a.body.mime === 'application/pdf' && paper.body?.primary !== a.id ? `<button class="linkbtn" data-act="primary">${t('设为主 PDF', 'Make main')}</button>` : ''}
            ${/\.goodnotes$/i.test(a.body.name) ? `<button class="linkbtn" data-act="inspect">${t('读取内容', 'Inspect')}</button>` : ''}
            <button class="linkbtn rs-danger" data-act="remove">${t('删除', 'Remove')}</button></td></tr>`).join('') ||
          `<tr><td colspan="6" class="panel__note">${t('拖入文件或点「上传附件」。PDF、数据表、代码、图片和 Goodnotes 文件都可以。', 'Drop files here or use Upload. PDFs, data, code, images and Goodnotes files all work.')}</td></tr>`}
      </tbody></table>
      <p class="panel__note">${t('原始 PDF 不会被修改：高亮、批注和笔迹单独保存。', 'Original PDFs are never modified: highlights, comments and ink are stored separately.')}</p>
    </section>
    <section class="panel" id="goodnotes"></section>
  </div>`);
  root.append(pane);
  const upload = async list => {
    for (const file of list) {
      try {
        const role = /\.goodnotes$/i.test(file.name) ? 'goodnotes' : /\.(csv|tsv|xlsx?|json|npy|npz|h5|nc|parquet)$/i.test(file.name) ? 'data'
          : /\.(py|ipynb|r|m|jl|c|cpp|js)$/i.test(file.name) ? 'code' : /\.(png|jpe?g|gif|webp)$/i.test(file.name) ? 'image' : undefined;
        await addAttachment(R.item(paper.id), file, { role });
      } catch (error) { toast(file.name + ': ' + errorText(error), true); }
    }
    location.reload();
  };
  const zone = pane.querySelector('[data-drop]');
  zone.addEventListener('dragover', e => e.preventDefault());
  zone.addEventListener('drop', e => { e.preventDefault(); upload([...e.dataTransfer.files]); });
  pane.addEventListener('change', async e => {
    const row = e.target.closest('tr[data-id]');
    if (!row) return;
    const a = R.item(row.dataset.id);
    const body = { ...a.body };
    if (e.target.matches('[data-role]')) body.role = e.target.value;
    if (e.target.matches('[data-label]')) body.label = e.target.value.trim();
    await R.save({ ...a, body }).then(() => toast(t('已保存', 'Saved'))).catch(err => toast(errorText(err), true));
  });
  pane.addEventListener('click', async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const row = e.target.closest('tr[data-id]');
    const a = row && R.item(row.dataset.id);
    try {
      if (act === 'upload') upload(await pickFiles({ multiple: true }));
      if (act === 'primary') { const p = R.item(paper.id); await R.save({ ...p, body: { ...p.body, primary: a.id } }); location.reload(); }
      if (act === 'remove' && await confirmAction(t(`删除附件「${a.body.name}」？它在回收站中保留，直到永久删除。`, `Remove “${a.body.name}”? It stays in the trash until purged.`), t('删除', 'Remove'))) {
        await R.trash(a.id); location.reload();
      }
      if (act === 'inspect') {
        const { goodnotesInspect } = await import('./goodnotes.js');
        await goodnotesInspect(R.item(paper.id), a);
      }
    } catch (error) { toast(errorText(error), true); }
  });
  import('./goodnotes.js').then(m => m.goodnotesPanel(pane.querySelector('#goodnotes'), R.item(paper.id)));
}

// ---------- overview ----------

export async function overviewView(root) {
  const positions = await R.positions();
  const all = papers();
  const reading = R.items('attachment').filter(a => positions[a.id]).sort((a, b) => positions[b.id].updated - positions[a.id].updated)
    .map(a => ({ a, p: R.item(a.parent), pos: positions[a.id] })).filter(x => x.p).slice(0, 6);
  const recent = R.items().filter(i => ['note', 'doc', 'ink', 'notebook'].includes(i.kind)).sort((a, b) => b.updated - a.updated).slice(0, 8);
  const label = kind => ({ note: t('阅读笔记', 'Note'), doc: 'Markdown', ink: t('手写', 'Ink'), notebook: 'Notebook' }[kind]);
  const href = i => i.kind === 'note' && i.parent ? `#/research/paper/${i.parent}/notes/${i.id}` : `#/research/${i.kind}/${i.id}`;
  const count = (k, f = () => true) => R.items(k).filter(f).length;
  root.append(el(`<div class="rs-pad stack">
    <div class="tiles rs-tiles">
      <a class="tile" href="#/research/library/all"><span class="eyebrow">${t('文献', 'Papers')}</span><b class="rs-big">${all.length}</b></a>
      <a class="tile" href="#/research/library/toread"><span class="eyebrow">${t('待读', 'To read')}</span><b class="rs-big">${all.filter(p => (p.body?.status || 'unread') === 'unread').length}</b></a>
      <a class="tile" href="#/research/library/reading"><span class="eyebrow">${t('在读', 'Reading')}</span><b class="rs-big">${all.filter(p => p.body?.status === 'reading').length}</b></a>
      <a class="tile" href="#/research/notes"><span class="eyebrow">${t('笔记', 'Notes')}</span><b class="rs-big">${count('note') + count('doc')}</b></a>
      <a class="tile" href="#/research/notebooks"><span class="eyebrow">Notebook</span><b class="rs-big">${count('notebook')}</b></a>
    </div>
    <div class="rs-two">
      <section class="panel"><header class="panel__head"><h4 class="panel__title">${t('继续阅读', 'Continue reading')}</h4></header>
        ${reading.map(({ a, p, pos }) => `<a class="read-row" href="#/research/paper/${p.id}/read/${a.id}">
          <span class="tag tag--course" style="--c:var(--cat-2)">${t('第', 'p. ')}${pos.page || 1}${t(' 页', '')}</span>
          <span class="read-title">${esc(p.title)}<small>${esc(authorsText(p.body?.authors))}</small></span>
          <time class="when">${day(pos.updated)}</time></a>`).join('') ||
          `<div class="empty"><p>${t('打开一篇 PDF 后，这里会记住读到的位置。', 'Open a PDF and your place will be kept here.')}</p>
           <a class="btn btn--solid" href="#/research/library">${t('前往文献库', 'Open the library')}</a></div>`}
      </section>
      <section class="panel"><header class="panel__head"><h4 class="panel__title">${t('最近编辑', 'Recently edited')}</h4></header>
        ${recent.map(i => `<a class="read-row" href="${href(i)}"><span class="tag">${label(i.kind)}</span>
          <span class="read-title">${esc(i.title || t('未命名', 'Untitled'))}${i.parent && R.item(i.parent) ? `<small>${esc(R.item(i.parent).title)}</small>` : ''}</span>
          <time class="when">${day(i.updated)}</time></a>`).join('') || `<p class="panel__note">${t('还没有笔记、文档、手写或 Notebook。', 'No notes, documents, ink or notebooks yet.')}</p>`}
      </section>
    </div>
    <section class="panel"><header class="panel__head"><h4 class="panel__title">${t('快速开始', 'Start')}</h4></header>
      <div class="row">
        <a class="btn btn--solid" href="#/research/library">${t('导入 PDF 或 BibTeX', 'Import PDF or BibTeX')}</a>
        <a class="btn" href="#/research/doc/new">${t('新建 Markdown 文档', 'New Markdown document')}</a>
        <a class="btn" href="#/research/ink/new">${t('新建手写页', 'New handwriting page')}</a>
        <a class="btn" href="#/research/notebook/new">${t('新建 Notebook', 'New notebook')}</a>
      </div>
      <p class="panel__note rs-where">${t('科研资料保存在当前云端账号下。本机资料需主动导入。单个文件上限 16 MiB，附件总额 32 MiB。',
        'Saved to your cloud account. Local material must be imported explicitly. Files are limited to 16 MiB each and 32 MiB in total.')}</p>
    </section>
  </div>`));
}
