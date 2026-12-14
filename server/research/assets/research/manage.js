// Templates, backup and restore, trash and storage housekeeping.
import * as R from './api.js';
import { t, esc, el, toast, errorText, dialog, confirmAction, pickFiles, when, size } from './ui.js';
import { defaultTemplate, hrefFor } from './editor.js';

const KIND = () => ({ paper: t('文献', 'Paper'), note: t('笔记', 'Note'), doc: 'Markdown', ink: t('手写', 'Ink'), notebook: 'Notebook',
  attachment: t('附件', 'File'), annotation: t('标注', 'Annotation'), project: t('项目', 'Project'), template: t('模板', 'Template') });

// Storage: what the server reports as used and allowed, and every stored file with the items
// that refer to it. Local Omni and the cloud account keep separate libraries.
function storagePanel(usage, files) {
  if (!usage) return `<section class="panel rs-storage"><header class="panel__head"><h4 class="panel__title">${t('存储空间', 'Storage')}</h4></header>
    <p class="panel__note">${t('暂时无法读取存储用量。', 'Storage use is unavailable right now.')}</p></section>`;
  const cloud = usage.files_limit !== null && usage.files_limit !== undefined;
  const pct = cloud && usage.files_limit ? Math.min(100, Math.round((usage.files_used / usage.files_limit) * 100)) : null;
  const refLink = r => {
    const href = r.kind === 'attachment' && r.parent ? `#/research/paper/${r.parent}/files` : R.item(r.id) ? hrefFor(R.item(r.id)) : '';
    const label = esc(r.title || r.id) + (r.deleted ? ` <span class="tag">${t('回收站', 'Trash')}</span>` : '');
    return href && !r.deleted ? `<a class="linkbtn" href="${href}">${label}</a>` : `<span>${label}</span>`;
  };
  const name = f => f.refs.find(r => r.kind === 'attachment')?.title || f.sha256.slice(0, 12) + '…';
  return `<section class="panel rs-storage"><header class="panel__head"><h4 class="panel__title">${t('存储空间', 'Storage')}</h4></header>
    <dl class="rs-storage__facts">
      <div><dt>${t('已用', 'Used')}</dt><dd data-used>${size(usage.files_used)}${cloud ? ' / ' + size(usage.files_limit) : ''}</dd></div>
      <div><dt>${t('文件数', 'Files')}</dt><dd data-count>${usage.files}${usage.files_count_limit ? ' / ' + usage.files_count_limit : ''}</dd></div>
      <div><dt>${t('单个文件上限', 'Per file')}</dt><dd>${size(usage.file_limit)}</dd></div>
      ${usage.uploads_pending ? `<div><dt>${t('未完成的上传', 'Unfinished uploads')}</dt><dd>${size(usage.uploads_pending)}</dd></div>` : ''}
    </dl>
    ${pct !== null ? `<progress class="rs-storage__bar" max="100" value="${pct}" aria-label="${t('已用比例', 'Share used')}"></progress>` : ''}
    <p class="panel__note">${cloud
      ? t('这是当前云端账号的科研空间。本机 Omni 的资料单独保存在那台 Mac 上，两边不会自动同步；需要迁移时用「备份与恢复」。未完成的上传保留 24 小时，可续传。',
        'This is your cloud account’s research storage. Local Omni keeps its own library on that Mac; the two never sync automatically. Use backup and restore to move data. Unfinished uploads are kept for 24 hours and can be resumed.')
      : t('这是本机 Omni 的科研空间，单个文件上限之外没有总量限制。云端账号的资料单独保存，两边不会自动同步；需要迁移时用「备份与恢复」。',
        'This is the local Omni library. Apart from the per-file limit there is no total limit. Your cloud account keeps a separate library; the two never sync automatically. Use backup and restore to move data.')}</p>
    ${files.length ? `<table class="rs-table rs-storage__files"><thead><tr><th>${t('文件', 'File')}</th><th>${t('大小', 'Size')}</th>
      <th>${t('类型', 'Type')}</th><th>${t('引用条目', 'Used by')}</th></tr></thead><tbody>
      ${files.map(f => `<tr data-sha="${esc(f.sha256)}"><td>${esc(name(f))}</td><td class="when">${size(f.size)}</td><td class="when">${esc(f.mime)}</td>
        <td>${f.refs.length ? f.refs.map(refLink).join(' · ') : `<span class="tag">${t('未使用，可清理', 'Unused; can be removed')}</span>`}</td></tr>`).join('')}
      </tbody></table>` : `<p class="panel__note">${t('还没有上传文件。', 'No files uploaded yet.')}</p>`}
  </section>`;
}

export async function manageView(root) {
  const [trash, usage, files, search] = await Promise.all([R.call('items?trash=1').catch(() => ({ items: [] })),
    R.call('usage').catch(() => null), R.call('files').catch(() => []), R.call('search/state').catch(() => null)]);
  const trashed = new Set(trash.items.map(i => i.id));
  const tops = trash.items.filter(i => !trashed.has(i.parent));
  const templates = R.items('template');
  const pane = el(`<div class="rs-pad stack">
    <section class="panel"><header class="panel__head"><h4 class="panel__title">${t('阅读笔记模板', 'Note templates')}</h4><span class="spacer"></span>
      <button class="btn btn--sm btn--solid" data-act="new-template">${t('新建模板', 'New template')}</button></header>
      <div class="read-row"><span class="tag">${t('内置', 'Built-in')}</span><span class="read-title">${t('科研阅读笔记（10 个部分）', 'Research reading note (10 sections)')}
        <small>${t('研究背景、核心问题、相关工作、方法、实验、结果、贡献、局限、思考、复现', 'Background, question, related work, method, experiments, results, contributions, limitations, thoughts, reproduction')}</small></span>
        <button class="btn btn--sm" data-act="copy-default">${t('复制后修改', 'Copy and edit')}</button></div>
      ${templates.map(x => `<div class="read-row"><span class="tag">${x.body?.isDefault ? t('默认', 'Default') : t('自定义', 'Custom')}</span>
        <span class="read-title">${esc(x.title)}</span>
        <button class="btn btn--sm" data-edit="${x.id}">${t('编辑', 'Edit')}</button>
        <button class="btn btn--sm btn--danger" data-del-template="${x.id}">${t('删除', 'Delete')}</button></div>`).join('')}
      <p class="panel__note">${t('模板中可使用 {{title}}、{{authors}}、{{year}}、{{venue}}、{{doi}}、{{date}}、{{cite}}，新建笔记时自动填入。',
        'Templates can use {{title}}, {{authors}}, {{year}}, {{venue}}, {{doi}}, {{date}} and {{cite}}; they are filled in for each new note.')}</p>
    </section>
    <section class="panel"><header class="panel__head"><h4 class="panel__title">${t('备份与恢复', 'Backup and restore')}</h4></header>
      <p>${t('备份包含文献、附件原文件、标注、笔记、手写、Notebook 和阅读位置。恢复时保留原有标识符，链接和页码引用继续有效。',
        'A backup holds papers, original files, annotations, notes, ink, notebooks and reading positions. Restoring keeps the IDs, so links and page references keep working.')}
        ${t('超过单个文件上限的备份会分成几卷（.part1ofN.zip …），恢复时一次选择全部分卷。', 'A backup larger than one file is split into volumes (.part1ofN.zip …); select all of them when restoring.')}</p>
      <div class="row"><button class="btn btn--solid" data-act="backup">${t('备份整个科研库 (.zip)', 'Back up the whole library (.zip)')}</button>
        <button class="btn" data-act="restore">${t('从备份恢复', 'Restore from backup')}</button></div>
      <p class="panel__note">${t('单篇文献的备份在文献信息页。备份包含当前账号的科研资料，请妥善保管下载的文件。', 'Per-paper backups are on each paper’s details page. Keep a secure copy of your downloaded archive.')}</p>
    </section>
    ${storagePanel(usage, files)}
    ${search && !search.complete ? `<section class="panel rs-search-index"><header class="panel__head"><h4 class="panel__title">${t('搜索索引', 'Search index')}</h4><span class="spacer"></span>
      <button class="btn btn--sm" data-act="rebuild-search">${t('重新编入索引', 'Rebuild the index')}</button></header>
      <p class="panel__note">${t(`为保证资料本身有足够空间，${search.missing} 个条目的正文没有编入搜索，只能按标题找到。资料完整，可正常打开、编辑和备份。删除不需要的条目或历史后可重新编入。`,
        `To keep room for your data, the text of ${search.missing} item(s) is not in the search index; they are found by title only. The items are complete and can be opened, edited and backed up. Free some space, then rebuild the index.`)}</p></section>` : ''}
    <section class="panel"><header class="panel__head"><h4 class="panel__title">${t('回收站', 'Trash')}</h4><span class="spacer"></span>
      <button class="btn btn--sm" data-act="collect">${t('清理未使用的文件', 'Remove unused files')}</button></header>
      ${tops.map(i => `<div class="read-row"><span class="tag">${KIND()[i.kind] || i.kind}</span><span class="read-title">${esc(i.title || t('未命名', 'Untitled'))}
        <small>${t('删除于 ', 'Deleted ')}${when(i.deleted)}</small></span>
        <button class="btn btn--sm" data-restore="${i.id}">${t('恢复', 'Restore')}</button>
        <button class="btn btn--sm btn--danger" data-purge="${i.id}">${t('永久删除', 'Delete forever')}</button></div>`).join('') ||
        `<p class="panel__note">${t('回收站是空的。', 'The trash is empty.')}</p>`}
    </section>
  </div>`);
  root.append(pane);
  const editTemplate = async (template, text) => {
    const answer = await dialog({ title: template ? t('编辑模板', 'Edit template') : t('新建模板', 'New template'), wide: true,
      body: `<label class="rs-field">${t('名称', 'Name')}<input name="title" required value="${esc(template?.title || '')}"></label>
        <label class="rs-field">Markdown<textarea name="text" rows="16" class="rs-mono">${esc(text ?? template?.body?.text ?? '')}</textarea></label>
        <label class="rs-check"><input type="checkbox" name="isDefault" ${template?.body?.isDefault ? 'checked' : ''}> ${t('设为新笔记的默认模板', 'Use for new notes by default')}</label>`,
      ok: t('保存', 'Save') });
    if (!answer) return;
    if (answer.isDefault) for (const x of R.items('template').filter(x => x.body?.isDefault && x.id !== template?.id)) await R.save({ ...x, body: { ...x.body, isDefault: false } });
    if (template) await R.save({ ...template, title: answer.title, body: { ...template.body, text: answer.text, isDefault: answer.isDefault } });
    else await R.create('template', { title: answer.title, body: { text: answer.text, isDefault: answer.isDefault } });
    location.reload();
  };
  pane.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.dataset.act === 'new-template') await editTemplate(null, '');
      if (b.dataset.act === 'copy-default') await editTemplate(null, defaultTemplate());
      if (b.dataset.edit) await editTemplate(R.item(b.dataset.edit));
      if (b.dataset.delTemplate && await confirmAction(t('删除此模板？已有笔记不受影响。', 'Delete this template? Existing notes are unaffected.'), t('删除', 'Delete'))) { await R.trash(b.dataset.delTemplate); location.reload(); }
      if (b.dataset.restore) { await R.restore(b.dataset.restore); toast(t('已恢复', 'Restored')); location.reload(); }
      if (b.dataset.purge && await confirmAction(t('永久删除后无法恢复，包括其笔记、标注和附件记录。确定？', 'This cannot be undone and includes its notes, annotations and file records. Continue?'), t('永久删除', 'Delete forever'))) {
        await R.purge(b.dataset.purge); location.reload();
      }
      if (b.dataset.act === 'rebuild-search') {
        const result = await R.call('search/rebuild', { method: 'POST', json: {} });
        toast(result.complete ? t('搜索索引已完整', 'The search index is complete')
          : t(`仍有 ${result.missing} 个条目只能按标题搜索`, `${result.missing} item(s) are still found by title only`));
        await R.load(true);
      }
      if (b.dataset.act === 'collect') {
        const result = await R.call('collect', { method: 'POST', json: {} });
        toast(t(`已清理 ${result.removed.length} 个未使用的文件`, `Removed ${result.removed.length} unused files`) +
          (result.kept ? t(`；${result.kept} 个 24 小时内上传、尚未使用的文件暂时保留（可能正被其他窗口使用）`,
            `; ${result.kept} file(s) uploaded in the last 24 hours are kept for now (another window may be using them)`) : ''));
        if (result.removed.length) location.reload();
      }
      if (b.dataset.act === 'backup') {
        b.disabled = true;
        try {
          const done = await R.backup();
          if (done.volumes > 1) toast(t(`科研库较大，已分为 ${done.volumes} 卷下载：${done.names.join('、')}。请把它们保存在一起，恢复时一次选择全部分卷。`,
            `The library was split into ${done.volumes} volumes: ${done.names.join(', ')}. Keep them together and select all of them to restore.`));
        } finally { b.disabled = false; }
      }
      if (b.dataset.act === 'restore') {
        const files = await pickFiles({ accept: '.zip,application/zip', multiple: true });
        if (!files.length) return;
        const answer = await dialog({ title: t('从备份恢复', 'Restore from backup'),
          body: `<p>${files.map(f => esc(f.name)).join('<br>')}</p><label class="rs-check"><input type="checkbox" name="overwrite"> ${t('用备份覆盖同一条目的当前内容（当前内容进入历史版本）', 'Overwrite matching items (current text is kept in history)')}</label>
            <p class="panel__note">${t('不勾选时只补回缺失的条目，已有内容保持不变。', 'Unchecked: only missing items are added back; existing ones stay as they are.')}</p>`, ok: t('恢复', 'Restore') });
        if (!answer) return;
        const result = await R.restoreBackup(files, !!answer.overwrite);
        await R.load(true);
        toast(t(`已恢复：新增 ${result.created}，覆盖 ${result.replaced}，保留 ${result.kept}，文件 ${result.files}`,
          `Restored: ${result.created} added, ${result.replaced} replaced, ${result.kept} kept, ${result.files} files`));
      }
    } catch (error) { toast(errorText(error), true); }
  });
}
