// Goodnotes interoperability. Goodnotes documents (.goodnotes) use an undocumented
// format that only Goodnotes opens; Goodnotes exchanges PDFs with other apps. Omni
// therefore sends the original PDF out, takes the annotated PDF back as a new,
// labelled version, keeps .goodnotes files as backups and can list what they hold.
import * as R from './api.js';
import { t, esc, day, toast, errorText, dialog, pickFiles, size } from './ui.js';
import { primaryPdf, addAttachment } from './library.js';

const HELP = 'https://support.goodnotes.com/hc/en-us/articles/7353742824975-Export-documents-or-pages';

export function goodnotesPanel(node, paper) {
  const pdf = primaryPdf(paper);
  const versions = R.children(paper.id, 'attachment').filter(a => a.body?.role === 'annotated')
    .sort((a, b) => (b.body.added || 0) - (a.body.added || 0));
  const natives = R.children(paper.id, 'attachment').filter(a => a.body?.role === 'goodnotes');
  const links = paper.body?.goodnotes?.links || [];
  const sent = paper.body?.goodnotes?.sent || [];
  node.innerHTML = `<header class="panel__head"><h4 class="panel__title">Goodnotes</h4>
      <a class="linkbtn" href="${HELP}" target="_blank" rel="noopener noreferrer">${t('官方导出说明', 'Export guide')} ↗</a></header>
    <ol class="rs-steps">
      <li><b>${t('发送原文', 'Send the PDF')}</b>
        <p>${t('在 iPad 上会打开系统共享面板，选择 Goodnotes 即可；在 Mac 上会下载 PDF，再拖入 Goodnotes。Omni 中的原件保持不变。',
          'On iPad this opens the share sheet; choose Goodnotes. On a Mac the PDF is downloaded so you can drag it into Goodnotes. The original in Omni is unchanged.')}</p>
        <button class="btn btn--sm btn--solid" data-gn="send" ${pdf ? '' : 'disabled'}>${t('发送到 Goodnotes', 'Send to Goodnotes')}</button>
        ${sent.length ? `<span class="panel__note">${t('上次发送：', 'Last sent: ')}${day(sent[sent.length - 1].at / 1000)}</span>` : ''}</li>
      <li><b>${t('导入批注版', 'Bring annotations back')}</b>
        <p>${t('在 Goodnotes 中选择「分享 › 导出 › PDF」。选「可编辑」时笔迹以 PDF 批注保存，Omni 可以显示；选「扁平化」则合并到页面中。导入后作为新版本保存，不覆盖原件。',
          'In Goodnotes use Share › Export › PDF. “Editable” keeps ink as PDF annotations, which Omni shows; “Flattened” merges it into the page. Each import becomes a new version; the original stays.')}</p>
        <button class="btn btn--sm" data-gn="import">${t('导入 Goodnotes 导出的 PDF', 'Import a Goodnotes PDF')}</button></li>
      <li><b>${t('关联 Goodnotes 文档', 'Link the Goodnotes document')}</b>
        <p>${t('保存 Goodnotes 的分享链接，或上传 .goodnotes 文件作为备份，便于下次在 Goodnotes 中继续修改同一份笔迹。',
          'Save the Goodnotes share link, or upload the .goodnotes file as a backup, so you can keep editing the same ink in Goodnotes.')}</p>
        <div class="row"><button class="btn btn--sm" data-gn="link">${t('添加链接', 'Add link')}</button>
        <button class="btn btn--sm" data-gn="native">${t('上传 .goodnotes 备份', 'Upload .goodnotes backup')}</button></div></li>
    </ol>
    ${versions.length ? `<h5 class="eyebrow rs-subhead">${t('批注版本', 'Annotated versions')}</h5>
      <ul class="rs-versions">${versions.map((v, i) => `<li><span><b>${esc(v.body.label || t(`版本 ${versions.length - i}`, `Version ${versions.length - i}`))}</b>
        <small>${esc(v.body.name)} · ${day((v.body.added || v.created * 1000) / 1000)} · ${size(v.body.size)}</small></span>
        <a class="linkbtn" href="#/research/paper/${paper.id}/read/${v.id}">${t('查看', 'Open')}</a>
        ${pdf ? `<a class="linkbtn" href="#/research/paper/${paper.id}/read/${pdf.id}/compare/${v.id}">${t('与原文对照', 'Compare with original')}</a>` : ''}</li>`).join('')}</ul>` : ''}
    ${links.length || natives.length ? `<h5 class="eyebrow rs-subhead">${t('关联的 Goodnotes 文档', 'Linked Goodnotes documents')}</h5>
      <ul class="rs-versions">${links.map((l, i) => `<li><span><b>${esc(l.label || 'Goodnotes')}</b><small>${esc(l.url)}</small></span>
        <a class="linkbtn" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${t('在 Goodnotes 中打开', 'Open in Goodnotes')}</a>
        <button class="linkbtn rs-danger" data-gn="unlink" data-index="${i}">${t('移除', 'Remove')}</button></li>`).join('')}
      ${natives.map(n => `<li><span><b>${esc(n.body.name)}</b><small>${size(n.body.size)} · ${day(n.created)}</small></span>
        <a class="linkbtn" href="${R.fileUrl(n.body.sha256, n.body.name)}" download="${esc(n.body.name)}">${t('下载', 'Download')}</a>
        <button class="linkbtn" data-gn="inspect" data-id="${n.id}">${t('读取内容', 'Inspect')}</button></li>`).join('')}</ul>` : ''}
    <p class="panel__note">${t('兼容范围：Omni 可保存、下载和检查 .goodnotes 文件，并提取其中的 PDF 与图片；笔迹记录为未公开格式，无法在 Omni 中直接编辑。',
      'Compatibility: Omni stores, downloads and inspects .goodnotes files and extracts their PDFs and images. Ink records use an unpublished format and cannot be edited in Omni.')}</p>`;

  node.onclick = async event => {
    const button = event.target.closest('[data-gn]');
    if (!button) return;
    const current = R.item(paper.id);
    try {
      if (button.dataset.gn === 'send') await send(current, pdf);
      if (button.dataset.gn === 'import') {
        const [file] = await pickFiles({ accept: 'application/pdf,.pdf' });
        if (!file) return;
        const count = versions.length + 1;
        await addAttachment(current, file, { role: 'annotated', label: t(`Goodnotes 批注版 ${count}`, `Goodnotes annotated v${count}`) });
        const fresh = R.item(paper.id);
        await R.save({ ...fresh, body: { ...fresh.body, goodnotes: { ...(fresh.body.goodnotes || {}), lastImport: Date.now() } } });
        toast(t('已保存为新的批注版本，原件未改动。', 'Saved as a new annotated version. The original is unchanged.'));
        location.reload();
      }
      if (button.dataset.gn === 'link') {
        const answer = await dialog({ title: t('关联 Goodnotes 文档', 'Link a Goodnotes document'),
          body: `<label class="rs-field">${t('链接', 'Link')}<input name="url" required placeholder="https://share.goodnotes.com/… · goodnotes://…"></label>
            <label class="rs-field">${t('名称', 'Name')}<input name="label" placeholder="${t('精读批注', 'Close reading')}"></label>` });
        if (!answer) return;
        if (!/^(https:\/\/|goodnotes:\/\/)/i.test(answer.url.trim())) return toast(t('请填写 https:// 或 goodnotes:// 链接。', 'Use an https:// or goodnotes:// link.'), true);
        const gn = current.body.goodnotes || {};
        await R.save({ ...current, body: { ...current.body, goodnotes: { ...gn, links: [...(gn.links || []), { url: answer.url.trim(), label: answer.label.trim(), at: Date.now() }] } } });
        location.reload();
      }
      if (button.dataset.gn === 'unlink') {
        const gn = current.body.goodnotes || {};
        const list = (gn.links || []).filter((_, i) => i !== +button.dataset.index);
        await R.save({ ...current, body: { ...current.body, goodnotes: { ...gn, links: list } } });
        location.reload();
      }
      if (button.dataset.gn === 'native') {
        const [file] = await pickFiles({ accept: '.goodnotes' });
        if (!file) return;
        await addAttachment(current, file, { role: 'goodnotes' });
        location.reload();
      }
      if (button.dataset.gn === 'inspect') await goodnotesInspect(current, R.item(button.dataset.id));
    } catch (error) { toast(errorText(error), true); }
  };
}

async function send(paper, pdf) {
  const buffer = await R.readFile(pdf.body.sha256);
  const file = new File([buffer], pdf.body.name || 'paper.pdf', { type: 'application/pdf' });
  let shared = false;
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: paper.title }); shared = true; }
    catch (error) { if (error.name === 'AbortError') return; }
  }
  if (!shared) {
    R.download(file.name, file);
    toast(t('已下载 PDF。请在 Goodnotes 中导入它。', 'PDF downloaded. Import it into Goodnotes.'));
  }
  const gn = paper.body.goodnotes || {};
  await R.save({ ...paper, body: { ...paper.body, goodnotes: { ...gn, sent: [...(gn.sent || []).slice(-9), { at: Date.now(), attachment: pdf.id }] } } });
}

export async function goodnotesInspect(paper, attachment) {
  const result = await R.call('files/' + attachment.body.sha256 + '/goodnotes', { method: 'POST', json: {} });
  const groups = result.entries.reduce((m, e) => (m[e.type] = (m[e.type] || 0) + 1, m), {});
  const answer = await dialog({
    title: t('.goodnotes 文件内容', 'Contents of the .goodnotes file'), wide: true,
    body: `<p>${t(`共 ${result.entries.length} 个条目：PDF ${groups.pdf || 0}，图片 ${groups.image || 0}，页面与笔迹记录 ${groups.notes || 0}，其他 ${groups.other || 0}。`,
      `${result.entries.length} entries: ${groups.pdf || 0} PDFs, ${groups.image || 0} images, ${groups.notes || 0} page/ink records, ${groups.other || 0} other.`)}</p>
      <p class="panel__note">${t('笔迹为 Goodnotes 未公开的二进制格式，只能识别，无法在 Omni 中修改。若要在 Omni 中查看笔迹，请从 Goodnotes 导出 PDF。',
        'Ink is stored in an unpublished binary format: Omni can detect it but not change it. To see the ink in Omni, export a PDF from Goodnotes.')}</p>
      <ul class="rs-entries">${result.entries.slice(0, 200).map(e => `<li><code>${esc(e.name)}</code> <small>${e.type} · ${size(e.size)}</small></li>`).join('')}</ul>
      ${result.extracted.length ? `<label class="rs-check"><input type="checkbox" name="keep" checked> ${t(`将其中 ${result.extracted.length} 个 PDF/图片添加为附件`, `Add the ${result.extracted.length} embedded PDFs/images as files`)}</label>` : ''}`,
    ok: result.extracted.length ? t('添加', 'Add') : t('关闭', 'Close'), cancel: result.extracted.length ? t('关闭', 'Close') : ''
  });
  if (answer?.keep) {
    for (const x of result.extracted) {
      await addAttachment(R.item(paper.id), { name: 'goodnotes-' + x.name, size: x.size, type: x.mime },
        { sha: x.sha256, role: x.mime === 'application/pdf' ? 'annotated' : 'image', label: t('来自 .goodnotes', 'From .goodnotes') });
    }
    location.reload();
  }
}
