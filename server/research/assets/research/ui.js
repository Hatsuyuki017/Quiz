// Small UI helpers shared by the research views. They reuse Quiz Ledger's sheet,
// button and toast styles, so every theme and both languages apply unchanged.
export const t = (zh, en) => (window.QL?.lang === 'en' ? en : zh);
export const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// Research shares the page with other Omni modules in the cloud host (practice, calendar).
// Their delegated handlers skip elements inside data-scope="research", and clicks on research
// controls stop here, so generic action names such as export, copy, prev or next never
// reach another module's document-level handler.
export function isolate(node) {
  node.dataset.scope = 'research';
  node.addEventListener('click', event => { if (event.target.closest?.('[data-act]')) event.stopPropagation(); });
  return node;
}

export function el(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html.trim();
  return tpl.content.firstElementChild;
}

export function when(seconds) {
  if (!seconds) return '';
  const d = new Date(seconds * 1000);
  return d.toLocaleString(t('zh-CN', 'en-AU'), { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function day(seconds) {
  if (!seconds) return '';
  return new Date(seconds * 1000).toLocaleDateString(t('zh-CN', 'en-AU'), { year: 'numeric', month: 'short', day: 'numeric' });
}

export function size(bytes) {
  if (!bytes && bytes !== 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0, n = bytes;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return (i ? n.toFixed(n < 10 ? 1 : 0) : n) + ' ' + units[i];
}

let toastTimer;
export function toast(message, bad = false) {
  let node = document.getElementById('rs-toast');
  if (!node) {
    node = el('<div id="rs-toast" class="toast" role="status" aria-live="polite" data-scope="research"></div>');
    document.body.append(node);
  }
  node.textContent = message;
  node.classList.toggle('is-bad', bad);
  node.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('is-on'), bad ? 6000 : 2600);
}

export function errorText(error) {
  const code = error?.code || error?.message || '';
  const map = {
    offline: t('无法连接 Omni 服务，内容已暂存在本机浏览器。', 'Omni is unreachable. Your text is kept in this browser.'),
    conflict: t('其他窗口或设备已保存了新版本。', 'Another window or device saved a newer version.'),
    busy: t('服务繁忙，请稍后重试。','Please retry in a moment.'),
    account_changed: t('账号已切换，请刷新后重试。','Your account changed. Please reload.'),
    quota: t('科研空间不足，请先导出并清理资料。','Research storage is full. Export and clean up your library.'),
    size_limit: t('文件超过大小上限。', 'The file is larger than the limit.'),
    item_too_large: t('内容超过此类资料的容量上限。', 'This item is larger than its limit.'),
    not_a_pdf: t('文件不是有效的 PDF。', 'This file is not a valid PDF.'),
    metadata_not_found: t('没有找到该标识符的元数据。', 'No metadata found for this identifier.'),
    metadata_unavailable: t('元数据服务暂时无法访问。', 'The metadata service is unavailable.'),
    invalid_identifier: t('请输入有效的 DOI 或 arXiv 编号。', 'Enter a valid DOI or arXiv ID.'),
    invalid_backup: t('文件不是有效的 Omni 科研备份。', 'This is not a valid Omni research backup.'),
    corrupt_file: t('备份中的文件已损坏。', 'A file in the backup is corrupt.'),
    missing_volume: t('这是分卷备份，缺少其中的文件卷。请一次选择同一次备份的全部分卷（.part1ofN.zip … .partNofN.zip）。',
      'This is a split backup and some volumes are missing. Select every volume of the same backup (.part1ofN.zip … .partNofN.zip) at once.'),
    export_changed: t('备份过程中科研库发生了变化，请重新备份。', 'The library changed while it was being backed up. Back it up again.'),
    quota: t('科研空间不足。', 'Out of research storage.'),
    not_goodnotes: t('这不是可读取的 .goodnotes 文件。', 'This is not a readable .goodnotes file.'),
    download_failed: t('下载失败，请稍后重试。', 'Download failed. Try again later.'),
    storage: t('云端保存失败，请稍后重试。', 'Could not save to your account. Please retry.')
  };
  return map[code] || t('操作失败：', 'Failed: ') + code;
}

// A modal form. fields: html string; returns FormData-like object or null when cancelled.
export function dialog({ title, body, ok = t('确定', 'OK'), cancel = t('取消', 'Cancel'), danger = false, wide = false, onOpen }) {
  return new Promise(resolve => {
    const node = isolate(el(`<dialog class="sheet rs-sheet${wide ? ' rs-sheet--wide' : ''}" aria-labelledby="rs-dialog-title">
      <form class="sheet__form" method="dialog">
        <header class="sheet__head"><h3 class="sheet__title" id="rs-dialog-title">${esc(title)}</h3></header>
        <div class="sheet__body">${body}</div>
        <footer class="sheet__foot"><span class="spacer"></span>
          ${cancel ? `<button class="btn btn--ghost" value="cancel" formnovalidate>${esc(cancel)}</button>` : ''}
          <button class="btn ${danger ? 'btn--danger' : 'btn--solid'}" value="ok">${esc(ok)}</button>
        </footer>
      </form></dialog>`));
    document.body.append(node);
    const form = node.querySelector('form');
    node.addEventListener('close', () => {
      const data = node.returnValue === 'ok' ? Object.fromEntries(new FormData(form)) : null;
      if (data) for (const box of form.querySelectorAll('input[type=checkbox][name]')) data[box.name] = box.checked;
      node.remove();
      resolve(data);
    });
    node.showModal();
    onOpen?.(node);
  });
}

export const confirmAction = (message, ok, danger = true) =>
  dialog({ title: t('请确认', 'Please confirm'), body: `<p>${esc(message)}</p>`, ok, danger }).then(Boolean);

export function pickFiles({ accept = '', multiple = false } = {}) {
  return new Promise(resolve => {
    const input = el(`<input type="file" hidden ${multiple ? 'multiple' : ''} accept="${esc(accept)}" data-scope="research">`);
    document.body.append(input);
    input.addEventListener('change', () => { resolve([...input.files]); input.remove(); }, { once: true });
    input.addEventListener('cancel', () => { resolve([]); input.remove(); }, { once: true });
    input.click();
  });
}

// Two panes with a draggable divider. ratio is remembered per key.
export function splitter(container, key, { min = 0.2, max = 0.8, initial = 0.55, vertical = false } = {}) {
  const store = 'omni.research.split.' + key;
  let ratio = +localStorage.getItem(store) || initial;
  const [a, handle, b] = container.children;
  const apply = () => {
    a.style.flex = `0 0 ${ratio * 100}%`;
    b.style.flex = '1 1 0';
    handle.setAttribute('aria-valuenow', Math.round(ratio * 100));
  };
  apply();
  handle.setAttribute('role', 'separator');
  handle.setAttribute('tabindex', '0');
  handle.setAttribute('aria-orientation', vertical ? 'horizontal' : 'vertical');
  handle.setAttribute('aria-label', t('拖动调整宽度', 'Drag to resize'));
  const set = value => {
    ratio = Math.min(max, Math.max(min, value));
    apply();
    try { localStorage.setItem(store, String(ratio)); } catch { /* ignore */ }
    container.dispatchEvent(new CustomEvent('resize-split', { detail: ratio }));
  };
  handle.addEventListener('pointerdown', event => {
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    const box = container.getBoundingClientRect();
    const move = e => set(vertical ? (e.clientY - box.top) / box.height : (e.clientX - box.left) / box.width);
    const up = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  });
  handle.addEventListener('keydown', event => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') set(ratio - 0.03);
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') set(ratio + 0.03);
  });
  return { set, get ratio() { return ratio; } };
}

export function statusLabel(status) {
  return { unread: t('待读', 'To read'), reading: t('在读', 'Reading'), read: t('已读', 'Read') }[status || 'unread'];
}

export function saveState(node, status) {
  if (!node) return;
  const labels = {
    saved: t('已保存', 'Saved'), saving: t('正在保存…', 'Saving…'), dirty: t('有未保存的修改', 'Unsaved changes'),
    offline: t('离线：草稿已存于本机，恢复连接后自动重试', 'Offline: draft kept here, retrying automatically'),
    error: t('保存失败，稍后自动重试', 'Save failed; retrying'), conflict: t('版本冲突：其他窗口已保存', 'Conflict: saved elsewhere'),
    restored: t('已恢复未保存的草稿', 'Unsaved draft restored'),
    quota: t('空间不足，修改未保存（不会自动重试）。请清理空间或导出后再试', 'Out of storage: changes not saved (no automatic retry). Free some space or export, then try again'),
    signed_out: t('账号已退出或切换，修改仅暂存在本机', 'Signed out or switched account; changes kept only in this browser')
  };
  node.textContent = labels[status] || '';
  node.dataset.state = status;
}

export async function fullscreen(node) {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await (node.requestFullscreen?.() || node.webkitRequestFullscreen?.());
  } catch { /* not allowed here */ }
}
