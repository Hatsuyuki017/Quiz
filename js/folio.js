/* Account avatar editor. All changes are staged until the surrounding form is saved. */
(function (QL) {
  'use strict';
/*
ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

The following Lucide icons are derived from the Feather project:

airplay, alert-circle, alert-octagon, alert-triangle, aperture, arrow-down-circle, arrow-down-left, arrow-down-right, arrow-down, arrow-left-circle, arrow-left, arrow-right-circle, arrow-right, arrow-up-circle, arrow-up-left, arrow-up-right, arrow-up, at-sign, calendar, cast, check, chevron-down, chevron-left, chevron-right, chevron-up, chevrons-down, chevrons-left, chevrons-right, chevrons-up, circle, clipboard, clock, code, columns, command, compass, corner-down-left, corner-down-right, corner-left-down, corner-left-up, corner-right-down, corner-right-up, corner-up-left, corner-up-right, crosshair, database, divide-circle, divide-square, dollar-sign, download, external-link, feather, frown, hash, headphones, help-circle, info, italic, key, layout, life-buoy, link-2, link, loader, lock, log-in, log-out, maximize, meh, minimize, minimize-2, minus-circle, minus-square, minus, monitor, moon, more-horizontal, more-vertical, move, music, navigation-2, navigation, octagon, pause-circle, percent, plus-circle, plus-square, plus, power, radio, rss, search, server, share, shopping-bag, sidebar, smartphone, smile, square, table-2, tablet, target, terminal, trash-2, trash, triangle, tv, type, upload, x-circle, x-octagon, x-square, x, zoom-in, zoom-out

The MIT License (MIT) (for the icons listed above)

Copyright (c) 2013-present Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

*/
const icons={
  "Heart": "<path d=\"M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5\"/>",
  "Download": "<path d=\"M12 15V3\"/><path d=\"M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4\"/><path d=\"m7 10 5 5 5-5\"/>",
  "Shuffle": "<path d=\"m18 14 4 4-4 4\"/><path d=\"m18 2 4 4-4 4\"/><path d=\"M2 18h1.973a4 4 0 0 0 3.3-1.7l5.454-8.6a4 4 0 0 1 3.3-1.7H22\"/><path d=\"M2 6h1.972a4 4 0 0 1 3.6 2.2\"/><path d=\"M22 18h-6.041a4 4 0 0 1-3.3-1.8l-.359-.45\"/>",
  "ChevronLeft": "<path d=\"m15 18-6-6 6-6\"/>",
  "ChevronRight": "<path d=\"m9 18 6-6-6-6\"/>",
  "Scan": "<path d=\"M3 7V5a2 2 0 0 1 2-2h2\"/><path d=\"M17 3h2a2 2 0 0 1 2 2v2\"/><path d=\"M21 17v2a2 2 0 0 1-2 2h-2\"/><path d=\"M7 21H5a2 2 0 0 1-2-2v-2\"/>",
  "Smile": "<circle cx=\"12\" cy=\"12\" r=\"10\"/><path d=\"M8 14s1.5 2 4 2 4-2 4-2\"/><line x1=\"9\" x2=\"9.01\" y1=\"9\" y2=\"9\"/><line x1=\"15\" x2=\"15.01\" y1=\"9\" y2=\"9\"/>",
  "Images": "<path d=\"m22 11-1.296-1.296a2.4 2.4 0 0 0-3.408 0L11 16\"/><path d=\"M4 8a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2\"/><circle cx=\"13\" cy=\"7\" r=\"1\" fill=\"currentColor\"/><rect x=\"8\" y=\"2\" width=\"14\" height=\"14\" rx=\"2\"/>",
  "CircleDashed": "<path d=\"M10.1 2.182a10 10 0 0 1 3.8 0\"/><path d=\"M13.9 21.818a10 10 0 0 1-3.8 0\"/><path d=\"M17.609 3.721a10 10 0 0 1 2.69 2.7\"/><path d=\"M2.182 13.9a10 10 0 0 1 0-3.8\"/><path d=\"M20.279 17.609a10 10 0 0 1-2.7 2.69\"/><path d=\"M21.818 10.1a10 10 0 0 1 0 3.8\"/><path d=\"M3.721 6.391a10 10 0 0 1 2.7-2.69\"/><path d=\"M6.391 20.279a10 10 0 0 1-2.69-2.7\"/>",
  "Palette": "<path d=\"M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z\"/><circle cx=\"13.5\" cy=\"6.5\" r=\".5\" fill=\"currentColor\"/><circle cx=\"17.5\" cy=\"10.5\" r=\".5\" fill=\"currentColor\"/><circle cx=\"6.5\" cy=\"12.5\" r=\".5\" fill=\"currentColor\"/><circle cx=\"8.5\" cy=\"7.5\" r=\".5\" fill=\"currentColor\"/>",
  "Undo2": "<path d=\"M9 14 4 9l5-5\"/><path d=\"M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11\"/>",
  "Redo2": "<path d=\"m15 14 5-5-5-5\"/><path d=\"M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13\"/>",
  "X": "<path d=\"M18 6 6 18\"/><path d=\"m6 6 12 12\"/>",
  "Check": "<path d=\"M20 6 9 17l-5-5\"/>",
  "ArrowLeft": "<path d=\"m12 19-7-7 7-7\"/><path d=\"M19 12H5\"/>",
  "RotateCcw": "<path d=\"M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8\"/><path d=\"M3 3v5h5\"/>"
};

  const tr = (zh, en) => QL.lang === 'zh' ? zh : en;
  const icon = (name, fill=false) =>
    `<svg class="folio-icon" viewBox="0 0 24 24" aria-hidden="true" fill="${fill ? 'currentColor' : 'none'}">${icons[name]}</svg>`;
  const tool = (key, glyph, label) =>
    `<button type="button" data-folio="${key}" title="${label}" aria-label="${label}">${icon(glyph)}</button>`;
  const swatch = color => `<span class="folio-dot" style="background:${color}"></span>`;
  const same = (a, b) => a.id === b.id && a.bg === b.bg && a.rim === b.rim && a.tone === b.tone;
  const choose = items => items[Math.floor(Math.random() * items.length)];
  const imageURL = svg => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  const picture = (design, alt='') =>
    `<img draggable="false" alt="${alt}" src="${imageURL(QL.avatars.portrait(design))}">`;

  async function download(design, filename, format) {
    const svg = QL.avatars.portrait(design);
    let file;
    if (format === 'png') {
      // Quiz and the offline preview allow data: images under their CSP.
      const image = new Image();
      image.src = imageURL(svg);
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1024;
      canvas.getContext('2d').drawImage(image, 0, 0, 1024, 1024);
      file = await new Promise(done => canvas.toBlob(done, 'image/png'));
    } else {
      file = new Blob([svg], {type:'image/svg+xml;charset=utf-8'});
    }
    const link = document.createElement('a');
    const url = URL.createObjectURL(file);
    link.href = url;
    link.download = filename + '.' + format;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  function mount(host, {avatar, avatarFavorites} = {}) {
    const {catalogue, series, names, bgNames, rimNames, accentNames, bgPaint, accents, displayOrder, resolve} = QL.avatars;
    const {defaultAvatar, avatarFavoriteLimit, validAvatar} = QL.validation;
    const groups = {id:names, bg:bgNames, rim:rimNames, tone:accentNames};
    const titles = {id:tr('主体','Subject'), bg:tr('背景','Background'), rim:tr('边框','Frame'), tone:tr('点缀色','Accent')};
    const glyphs = {id:'Smile', bg:'Images', rim:'CircleDashed', tone:'Palette'};
    const favoriteLabel = tr('我的收藏','Favorites');
    const saveHint = tr('保存头像时会一并保存收藏。','Favorites are saved with your avatar.');
    const undo = [], redo = [];
    let tab = 'id', seriesIdx = -1, newOnly = false, showingSaved = false;
    const saved = Array.isArray(avatarFavorites)
      ? avatarFavorites.filter(validAvatar).slice(0, avatarFavoriteLimit).map(item => resolve(item)) : [];

    // Null tracks the subject's suggested colors only while editing. Account data always has four integers.
    const original = id => ({id, bg:null, rim:id === defaultAvatar.id ? defaultAvatar.rim : 0, tone:null});
    const initial = validAvatar(avatar) ? avatar : defaultAvatar;
    const suggested = resolve(original(initial.id));
    let draft = {...initial, bg:initial.bg === suggested.bg ? null : initial.bg,
      tone:initial.tone === suggested.tone ? null : initial.tone};
    const find = selector => host.querySelector(selector);
    const control = key => find(`[data-folio="${key}"]`);
    host.innerHTML = `
      <section class="folio-studio" aria-label="${tr('当前搭配','Current look')}">
        <div class="folio-plate">
          <div class="folio-cardhead">
            <span class="folio-number"></span>
            ${tool('reset','RotateCcw',tr('恢复主体推荐搭配','Restore suggested look'))}
            ${tool('expand','Scan',tr('查看实际尺寸','Preview actual sizes'))}
          </div>
          <div class="folio-scene">
            ${tool('prev','ChevronLeft',tr('上一个主体','Previous subject'))}
            <div class="folio-hero"></div>
            ${tool('next','ChevronRight',tr('下一个主体','Next subject'))}
          </div>
          <div class="folio-caption" aria-live="polite">
            <h4></h4><div class="folio-series"></div>
          </div>
        </div>
        <div class="folio-recipe"></div>
        <div class="folio-actions">
          <button type="button" data-folio="shuffle">${icon('Shuffle')}${tr('随机搭配','Shuffle')}</button>
          <button type="button" data-folio="fave"></button>
        </div>
      </section>
      <section class="folio-browse" aria-label="${tr('头像部件','Avatar parts')}">
        <div class="folio-tabs">
          ${Object.keys(titles).map(key =>
            `<button type="button" data-key="${key}">${icon(glyphs[key])}${titles[key]}</button>`).join('')}
          ${tool('undo','Undo2',tr('撤销','Undo'))}
          ${tool('redo','Redo2',tr('重做','Redo'))}
        </div>
        <div class="folio-filters"></div>
        <div class="folio-grid"></div>
      </section>
      <div class="folio-foot">
        <button type="button" data-folio="saved">${icon('Heart')}${favoriteLabel}<b></b></button>
        <span class="folio-hint" role="status">${saveHint}</span>
        <button type="button" data-folio="download">${icon('Download')}${tr('导出头像','Export')}</button>
      </div>
      <dialog class="folio-dialog">
        <div class="folio-dialog-head"><h4></h4>${tool('close','X',tr('关闭','Close'))}</div>
        <div class="folio-dialog-body"></div>
      </dialog>`;
    const grid = find('.folio-grid'), filters = find('.folio-filters'), dialog = find('.folio-dialog');
    const fave = control('fave'), savedButton = control('saved');
    const available = () => displayOrder.filter(id =>
      (seriesIdx < 0 || catalogue[id].group === seriesIdx) && (!newOnly || catalogue[id].isNew));

    function preview(current) {
      const {id, bg, rim, tone} = current;
      find('.folio-hero').innerHTML = picture(current, names[id]);
      find('.folio-number').textContent = 'Nº ' + String(id + 1).padStart(3, '0');
      find('.folio-caption h4').textContent = names[id];
      find('.folio-series').textContent = series[catalogue[id].group];
      find('.folio-recipe').innerHTML = [
        ['bg', swatch(bgPaint[bg]), bgNames[bg]], ['rim', icon('CircleDashed'), rimNames[rim]],
        ['tone', swatch(accents[tone]), accentNames[tone]]
      ].map(([key, glyph, label]) => `<button type="button" data-part="${key}" title="${titles[key]}">${glyph}${label}</button>`).join('<i>·</i>');
      const starred = saved.some(item => same(item, current));
      fave.innerHTML = icon('Heart', starred) + (starred ? tr('已收藏','Favorited') : tr('收藏搭配','Favorite'));
      fave.title = starred ? tr('取消收藏当前搭配','Remove from favorites') : tr('收藏当前搭配','Add to favorites');
      fave.setAttribute('aria-pressed', String(starred));
      savedButton.setAttribute('aria-pressed', String(showingSaved));
      savedButton.querySelector('b').textContent = saved.length;
      control('undo').disabled = !undo.length;
      control('redo').disabled = !redo.length;
      control('reset').disabled = same(draft, original(id));
    }

    function renderFilters() {
      if (showingSaved) {
        filters.innerHTML = `<b>${favoriteLabel} · ${saved.length}</b>
          <button type="button" data-folio="back">${icon('ArrowLeft')}${tr('返回搭配','Back to editor')}</button>`;
      } else if (tab === 'id') {
        const pool = displayOrder.filter(id => !newOnly || catalogue[id].isNew);
        filters.innerHTML = [tr('全部','All'), ...series].map((label, i) => {
          const count = i ? pool.filter(id => catalogue[id].group === i-1).length : pool.length;
          return `<button type="button" data-filter="${i-1}" aria-pressed="${seriesIdx === i-1}">${label}<small>${count}</small></button>`;
        }).join('') + `<label><input type="checkbox" data-folio="newOnly" ${newOnly?'checked':''}>${tr('只看新增','New only')}</label>`;
      } else {
        const reset = tab === 'rim' ? tr('移除边框','Remove frame') : tr('跟随主体','Match subject');
        filters.innerHTML = `<b>${titles[tab]} · ${groups[tab].length}</b>
          <button type="button" data-folio="auto">${icon('RotateCcw')}${reset}</button>`;
        control('auto').disabled = draft[tab] === (tab === 'rim' ? 0 : null);
      }
    }

    function piece(design, label, index) {
      const detail = showingSaved ? `${names[design.id]} · ${bgNames[design.bg]} · ${rimNames[design.rim]} · ${accentNames[design.tone]}` : '';
      return `<button type="button" class="piece" data-item="${index}" aria-pressed="false" tabindex="-1"
          ${detail ? `title="${detail}" aria-label="${detail}"` : ''}>
          <span class="folio-medal">${picture(design)}</span><span>${label}</span></button>`;
    }

    function renderGrid(current) {
      // Changing the selection leaves the other choices intact, including scroll and focus.
      const view = showingSaved ? 'saved' : tab === 'id' ? [tab, seriesIdx, newOnly, draft.bg, draft.tone].join('/') :
        [tab, ...Object.keys(groups).filter(k => k !== tab).map(k => draft[k])].join('/');
      if (grid.dataset.view !== view) {
        grid.dataset.view = view;
        if (showingSaved) {
          grid.innerHTML = saved.length ? saved.map((item, i) => piece(item, names[item.id], i)).join('') :
            `<div class="folio-empty">${icon('Heart')}${tr('还没有收藏的搭配','No favorites yet')}
              <button type="button" data-folio="collect">${tr('收藏当前搭配','Add current look')}</button></div>`;
        } else if (tab === 'id') {
          grid.innerHTML = available().map(id => piece({id, bg:draft.bg, tone:draft.tone, rim:0}, names[id], id)).join('');
        } else {
          grid.innerHTML = groups[tab].map((label, i) =>
            piece({...draft, [tab]:i}, (tab === 'tone' ? swatch(accents[i]) : '') + label, i)).join('');
        }
      }
      const index = showingSaved ? saved.findIndex(item => same(item, current)) : current[tab];
      const selected = grid.querySelector(`[data-item="${index}"]`);
      const last = grid.querySelector('[aria-pressed="true"]');
      if (last !== selected) {
        last?.setAttribute('aria-pressed','false');
        last?.querySelector('.folio-check')?.remove();
        selected?.setAttribute('aria-pressed','true');
        selected?.querySelector('.folio-medal').insertAdjacentHTML('beforeend', `<span class="folio-check">${icon('Check')}</span>`);
      }
      const stop = selected || grid.querySelector('.piece');
      grid.querySelector('[tabindex="0"]')?.setAttribute('tabindex','-1');
      if (stop) stop.tabIndex = 0;
      return selected;
    }

    // Scroll only the gallery. Scrolling the sheet as well hides controls on a small screen.
    function reveal(item) {
      if (!item || !grid.clientHeight) return;
      const rect = item.getBoundingClientRect(), bounds = grid.getBoundingClientRect();
      if (rect.top < bounds.top + 7) grid.scrollTop += rect.top - bounds.top - 7;
      else if (rect.bottom > bounds.bottom - 7) grid.scrollTop += rect.bottom - bounds.bottom + 7;
    }

    function render(scroll) {
      const focus = document.activeElement;
      const key = host.contains(focus) && ['item','part','filter','folio'].find(k => focus.dataset[k] !== undefined);
      const current = resolve(draft);
      preview(current);
      host.querySelectorAll('[data-key]').forEach(button =>
        button.setAttribute('aria-pressed', String(!showingSaved && button.dataset.key === tab)));
      renderFilters();
      const selected = renderGrid(current);
      if (scroll === 'top') grid.scrollTop = 0;
      else if (scroll === 'selected') reveal(selected);
      if (key && (!host.contains(focus) || focus.disabled)) {
        const next = find(`[data-${key}="${focus.dataset[key]}"]`);
        (next && !next.disabled ? next : selected || savedButton).focus({preventScroll:true});
      }
    }
    function includeSelection() {
      if (catalogue[draft.id].group !== seriesIdx) seriesIdx = -1;
      if (!catalogue[draft.id].isNew) newOnly = false;
    }
    function browse(key) {
      tab = key;
      showingSaved = false;
      if (key === 'id') includeSelection();
      render('selected');
    }
    function change(next, scroll) {
      if (!same(draft, next)) {
        undo.push(draft);
        if (undo.length > 100) undo.shift();
        draft = next;
        redo.length = 0;
      }
      render(scroll);
    }
    function step(from, to) {
      if (!from.length) return;
      to.push(draft);
      draft = from.pop();
      includeSelection();
      render('selected');
    }
    function turn(direction) {
      const list = available();
      const current = list.indexOf(draft.id);
      const i = current < 0 ? (direction > 0 ? 0 : list.length-1) : (current + direction + list.length) % list.length;
      tab = 'id';
      showingSaved = false;
      change({...draft, id:list[i]}, 'selected');
    }
    function shuffle() {
      if (showingSaved) { showingSaved = false; tab = 'id'; }
      const id = choose(available().filter(i => i !== draft.id));
      const dark = [10,11,16].includes(catalogue[id].bg);
      const bg = choose(dark ? [7,10,11,15,16] : [0,1,2,3,4,5,6,8,12,13,14,17]);
      change({id, bg, rim:Math.floor(Math.random()*rimNames.length), tone:Math.floor(Math.random()*accents.length)}, 'selected');
    }
    function toggleFavorite() {
      const current = resolve(draft);
      const index = saved.findIndex(item => same(current, item));
      const hint = find('.folio-hint');
      if (index < 0 && saved.length >= avatarFavoriteLimit) {
        hint.textContent = tr('收藏已满，请先移除一套搭配。','Favorites full. Remove a look first.');
        return;
      }
      if (index < 0) saved.unshift(current);
      else saved.splice(index, 1);
      hint.textContent = (index < 0 ? tr('已添加。','Added. ') : tr('已移除。','Removed. ')) + saveHint;
      if (showingSaved) delete grid.dataset.view;
      render(showingSaved && index < 0 ? 'top' : null);
    }
    function showDialog(exporting) {
      const title = exporting ? tr('导出头像','Export avatar') : tr('实际尺寸预览','Actual sizes');
      const current = resolve(draft), img = picture(current, names[current.id]);
      dialog.setAttribute('aria-label', title);
      dialog.querySelector('h4').textContent = title;
      find('.folio-dialog-body').innerHTML = exporting ?
        `<div class="folio-export">${img}</div>
        <button type="button" data-folio="png">PNG <span>${tr('1024 × 1024 像素 · 透明四角','1024 × 1024 px · Transparent corners')}</span>${icon('Download')}</button>
        <button type="button" data-folio="svg">SVG <span>${tr('矢量图 · 可无损缩放','Scalable vector image')}</span>${icon('Download')}</button>` :
        `<div class="folio-sizes">${[[36,tr('导航栏','Sidebar')],[46,tr('账户页','Account')],[88,tr('编辑预览','Preview')]].map(([px,name]) =>
          `<div><span style="width:${px}px">${img}</span>${name}<small>${px} px</small></div>`).join('')}</div>`;
      dialog.showModal();
    }
    async function exportImage(format) {
      const current = resolve(draft);
      dialog.close();
      try {
        await download(current, names[current.id], format);
      } catch {
        find('.folio-hint').textContent = tr('导出失败，请尝试另一种格式。','Could not export. Try another format.');
      }
    }

    const actions = {
      reset: () => change(original(draft.id), 'selected'),
      auto: () => change({...draft, [tab]:tab === 'rim' ? 0 : null}, 'selected'),
      undo: () => step(undo, redo), redo: () => step(redo, undo),
      prev: () => turn(-1), next: () => turn(1), shuffle,
      fave: toggleFavorite, collect: toggleFavorite,
      saved() { showingSaved = !showingSaved; render('top'); },
      back: () => browse(tab),
      expand: () => showDialog(false), download: () => showDialog(true),
      png: () => exportImage('png'), svg: () => exportImage('svg'), close: () => dialog.close()
    };
    host.onclick = event => {
      if (event.target === dialog) {
        const {left,right,top,bottom} = dialog.getBoundingClientRect();
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close();
        return;
      }
      const button = event.target.closest('button');
      if (!button || button.disabled) return;
      const {key, part, filter, item, folio} = button.dataset;
      if (key || part) browse(key || part);
      else if (filter !== undefined) { seriesIdx = Number(filter); render('top'); }
      else if (item !== undefined) {
        change(showingSaved ? saved[Number(item)] : {...draft, [tab]:Number(item)});
        if (showingSaved) includeSelection();
      } else if (folio) actions[folio]();
    };
    host.onchange = event => {
      if (event.target.dataset.folio !== 'newOnly') return;
      newOnly = event.target.checked;
      render('top');
    };
    host.onkeydown = event => {
      if (dialog.open) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) actions.redo();
        else actions.undo();
      } else if (event.key === 'Escape' && showingSaved) {
        event.preventDefault();
        browse(tab);
      } else if (event.target.matches('.piece') && ['Home','End','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) {
        event.preventDefault();
        const items = Array.from(grid.children);
        const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
        const index = items.indexOf(event.target);
        const move = {Home:0, End:items.length-1, ArrowLeft:index-1, ArrowRight:index+1, ArrowUp:index-columns, ArrowDown:index+columns};
        const next = items[move[event.key]];
        if (!next) return;
        event.target.tabIndex = -1;
        next.tabIndex = 0;
        next.focus({preventScroll:true});
        reveal(next);
      }
    };
    render('top');
    return {value: () => ({avatar:resolve(draft), avatarFavorites:saved.map(item => resolve(item))})};
  }

  QL.folio = {mount};
})(window.QL);
