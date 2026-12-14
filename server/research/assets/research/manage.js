// Templates, backup and restore, trash and storage housekeeping.
import * as R from './api.js';
import { t, esc, el, toast, errorText, dialog, confirmAction, pickFiles, when } from './ui.js';
import { defaultTemplate } from './editor.js';

const KIND = () => ({ paper: t('文献', 'Paper'), note: t('笔记', 'Note'), doc: 'Markdown', ink: t('手写', 'Ink'), notebook: 'Notebook',
  attachment: t('附件', 'File'), annotation: t('标注', 'Annotation'), project: t('项目', 'Project'), template: t('模板', 'Template') });

export async function manageView(root) {
  const trash = await R.call('items?trash=1').catch(() => ({ items: [] }));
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
        'A backup holds papers, original files, annotations, notes, ink, notebooks and reading positions. Restoring keeps the IDs, so links and page references keep working.')}</p>
      <div class="row"><a class="btn btn--solid" href="/api/research/export?account=${R.uid()}" download>${t('备份整个科研库 (.zip)', 'Back up the whole library (.zip)')}</a>
        <button class="btn" data-act="restore">${t('从备份恢复', 'Restore from backup')}</button></div>
      <p class="panel__note">${t('单篇文献的备份在文献信息页。备份包含当前账号的科研资料，请妥善保管下载的文件。', 'Per-paper backups are on each paper’s details page. Keep a secure copy of your downloaded archive.')}</p>
    </section>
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
      if (b.dataset.act === 'collect') {
        const result = await R.call('collect', { method: 'POST', json: {} });
        toast(t(`已清理 ${result.removed.length} 个未使用的文件`, `Removed ${result.removed.length} unused files`));
      }
      if (b.dataset.act === 'restore') {
        const [file] = await pickFiles({ accept: '.zip,application/zip' });
        if (!file) return;
        const answer = await dialog({ title: t('从备份恢复', 'Restore from backup'),
          body: `<p>${esc(file.name)}</p><label class="rs-check"><input type="checkbox" name="overwrite"> ${t('用备份覆盖同一条目的当前内容（当前内容进入历史版本）', 'Overwrite matching items (current text is kept in history)')}</label>
            <p class="panel__note">${t('不勾选时只补回缺失的条目，已有内容保持不变。', 'Unchecked: only missing items are added back; existing ones stay as they are.')}</p>`, ok: t('恢复', 'Restore') });
        if (!answer) return;
        const result = await R.call('import' + (answer.overwrite ? '?overwrite=1' : ''), { method: 'POST', raw: file, type: 'application/zip' });
        await R.load(true);
        toast(t(`已恢复：新增 ${result.created}，覆盖 ${result.replaced}，保留 ${result.kept}，文件 ${result.files}`,
          `Restored: ${result.created} added, ${result.replaced} replaced, ${result.kept} kept, ${result.files} files`));
      }
    } catch (error) { toast(errorText(error), true); }
  });
}
