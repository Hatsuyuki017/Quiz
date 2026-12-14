// Vector handwriting: pen, highlighter, eraser and lasso with pressure, undo and redo.
// Strokes are stored in page units (PDF points for PDFs), so they stay sharp and
// aligned at every zoom level and can be edited again after reloading.
import * as R from './api.js';
import { t, esc, el, toast, errorText, saveState, confirmAction, dialog, fullscreen } from './ui.js';

export const tools = {
  tool: 'none', color: '#1f3a93', width: 2.2, penOnly: false,
  listeners: new Set(),
  set(patch) { Object.assign(this, patch); for (const fn of this.listeners) fn(this); }
};
try { Object.assign(tools, JSON.parse(localStorage.getItem('omni.research.ink') || '{}')); } catch { /* ignore */ }
tools.tool = 'none';

export const COLORS = ['#1b1b1b', '#1f3a93', '#b3261e', '#2d7d46', '#e65100', '#7b1fa2', '#f2c94c'];
const uidStroke = () => Math.random().toString(36).slice(2, 10);
// A deep copy of a stroke list. What is handed to the autosaver must never share arrays with
// the canvas: the canvas keeps changing them, and the saver's copy of the last saved version is
// the base of the three-way merge (P1-01: a shared array made new strokes look already saved).
export const copyStrokes = (strokes = []) => strokes.map(s => ({ ...s, points: s.points.map(p => [...p]) }));

function drawStroke(ctx, s, scale) {
  const pts = s.points;
  if (!pts.length) return;
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = s.color;
  ctx.lineCap = ctx.lineJoin = 'round';
  if (s.tool === 'highlighter') {
    ctx.globalAlpha = 0.32;
    ctx.globalCompositeOperation = 'multiply';
    ctx.lineCap = 'butt';
    ctx.lineWidth = s.width * 5 * scale;
    ctx.beginPath();
    ctx.moveTo(pts[0][0] * scale, pts[0][1] * scale);
    for (const p of pts.slice(1)) ctx.lineTo(p[0] * scale, p[1] * scale);
    ctx.stroke();
  } else if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0][0] * scale, pts[0][1] * scale, (s.width * (0.4 + 0.6 * (pts[0][2] ?? 0.5)) * scale) / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Midpoint quadratic smoothing with the width following pen pressure.
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], c = pts[i + 1];
      const pressure = ((a[2] ?? 0.5) + (b[2] ?? 0.5)) / 2;
      ctx.lineWidth = Math.max(0.35, s.width * (0.35 + 0.9 * pressure)) * scale;
      ctx.beginPath();
      const m0 = i === 1 ? a : [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const m1 = c ? [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2] : b;
      ctx.moveTo(m0[0] * scale, m0[1] * scale);
      ctx.quadraticCurveTo(b[0] * scale, b[1] * scale, m1[0] * scale, m1[1] * scale);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function inside(poly, x, y) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function bounds(strokes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of strokes) for (const [x, y] of s.points) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
}

// Three-way merge of stroke lists by stroke ID, for saves that conflict with another
// window. Strokes added here are kept, strokes erased here stay erased, strokes changed
// here (moved, recoloured) take this window's version; everything else comes from the
// newer saved version, so neither window's work is lost.
export function mergeStrokes(base = [], ours = [], theirs = []) {
  const key = s => JSON.stringify(s);
  const baseById = new Map(base.map(s => [s.id, key(s)]));
  const oursById = new Map(ours.map(s => [s.id, s]));
  const removed = new Set(base.filter(s => !oursById.has(s.id)).map(s => s.id));
  const changed = new Map(ours.filter(s => baseById.has(s.id) && baseById.get(s.id) !== key(s)).map(s => [s.id, s]));
  const result = theirs.filter(s => !removed.has(s.id)).map(s => changed.get(s.id) || s);
  const seen = new Set(result.map(s => s.id));
  for (const s of ours) if (!baseById.has(s.id) && !seen.has(s.id)) { result.push(s); seen.add(s.id); }
  return result;
}

// Merge ink bodies: PDF ink keeps strokes per page number, handwriting pages keep a list.
export function mergeInkBody(base = {}, ours = {}, theirs = {}) {
  if (Array.isArray(ours.pages) || Array.isArray(theirs.pages)) {
    const b = base.pages || [], o = ours.pages || [], th = theirs.pages || [];
    const pages = [];
    for (let i = 0; i < Math.max(o.length, th.length); i++) {
      const page = th[i] || o[i];
      pages.push({ ...page, bg: (o[i] && b[i] && o[i].bg !== b[i].bg ? o[i].bg : page.bg),
        strokes: mergeStrokes(b[i]?.strokes, o[i]?.strokes, th[i]?.strokes) });
    }
    return { ...theirs, pages };
  }
  const pages = {};
  for (const n of new Set([...Object.keys(ours.pages || {}), ...Object.keys(theirs.pages || {})])) {
    const strokes = mergeStrokes(base.pages?.[n], ours.pages?.[n], theirs.pages?.[n]);
    if (strokes.length) pages[n] = strokes;
  }
  return { ...theirs, pages };
}

// On a conflict, merge with the newer version and keep saving instead of asking to reload.
export async function resolveInkConflict(saver, redraw) {
  const base = saver.saved.body;
  const full = await R.get(saver.saved.id);
  // Read this window's strokes after the fetch, so strokes drawn meanwhile are merged too.
  const ours = saver.current.body, title = saver.current.title;
  const body = mergeInkBody(base, ours, full.body);
  await saver.discard();
  saver.rebase(full);
  saver.update({ title, body });
  redraw(body);
  toast(t('其他窗口也修改了笔迹，已合并两边的笔画。', 'Ink was also changed in another window; both sets of strokes were merged.'));
}

export class InkLayer {
  constructor(canvas, { width, height, strokes = [], onChange = () => {}, background = null }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.width = width;
    this.height = height;
    this.strokes = copyStrokes(strokes);
    this.onChange = onChange;
    this.background = background;
    this.undoStack = [];
    this.redoStack = [];
    this.selection = new Set();
    this.scale = 1;
    this.bind();
    this.sync = () => this.updateCursor();
    tools.listeners.add(this.sync);
    this.updateCursor();
  }

  destroy() { tools.listeners.delete(this.sync); }

  setScale(scale) {
    this.scale = scale;
    const ratio = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.width * scale * ratio);
    this.canvas.height = Math.round(this.height * scale * ratio);
    this.canvas.style.width = this.width * scale + 'px';
    this.canvas.style.height = this.height * scale + 'px';
    this.ratio = ratio;
    this.render();
  }

  updateCursor() {
    const active = tools.tool !== 'none';
    this.canvas.classList.toggle('is-drawing', active);
    this.canvas.style.touchAction = active && !tools.penOnly ? 'none' : active ? 'pan-x pan-y pinch-zoom' : 'auto';
    this.canvas.style.pointerEvents = active ? 'auto' : 'none';
    if (tools.tool !== 'lasso' && this.selection.size) { this.selection.clear(); this.render(); }
  }

  render(extra) {
    const { ctx } = this;
    ctx.setTransform(this.ratio || 1, 0, 0, this.ratio || 1, 0, 0);
    ctx.clearRect(0, 0, this.width * this.scale, this.height * this.scale);
    if (this.background) this.background(ctx, this.scale);
    for (const s of this.strokes) drawStroke(ctx, s, this.scale);
    if (this.selection.size) {
      const b = bounds(this.strokes.filter(s => this.selection.has(s.id)));
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = '#1565c0';
      ctx.lineWidth = 1;
      ctx.strokeRect((b.x0 - 4) * this.scale, (b.y0 - 4) * this.scale, (b.x1 - b.x0 + 8) * this.scale, (b.y1 - b.y0 + 8) * this.scale);
      ctx.restore();
    }
    extra?.(ctx);
  }

  snapshot() {
    this.undoStack.push(JSON.stringify(this.strokes));
    if (this.undoStack.length > 150) this.undoStack.shift();
    this.redoStack = [];
  }

  commit() { this.render(); this.onChange(copyStrokes(this.strokes)); }

  // Strokes from a merge with another window. Undo and redo keep working on this window's own
  // edits only: every saved history state is rebased onto the merged strokes, so undoing
  // never brings back a stroke the other window erased or removes one it added (P1-02).
  replaceStrokes(next) {
    const before = this.strokes;
    const rebase = state => JSON.stringify(mergeStrokes(before, JSON.parse(state), next));
    this.undoStack = this.undoStack.map(rebase);
    this.redoStack = this.redoStack.map(rebase);
    this.strokes = copyStrokes(next);
    this.selection.clear();
    this.render();
  }

  undo() {
    if (!this.undoStack.length) return false;
    this.redoStack.push(JSON.stringify(this.strokes));
    this.strokes = JSON.parse(this.undoStack.pop());
    this.selection.clear();
    this.commit();
    return true;
  }

  redo() {
    if (!this.redoStack.length) return false;
    this.undoStack.push(JSON.stringify(this.strokes));
    this.strokes = JSON.parse(this.redoStack.pop());
    this.commit();
    return true;
  }

  deleteSelection() {
    if (!this.selection.size) return;
    this.snapshot();
    this.strokes = this.strokes.filter(s => !this.selection.has(s.id));
    this.selection.clear();
    this.commit();
  }

  recolorSelection(color) {
    if (!this.selection.size) return;
    this.snapshot();
    for (const s of this.strokes) if (this.selection.has(s.id)) s.color = color;
    this.commit();
  }

  point(event) {
    const box = this.canvas.getBoundingClientRect();
    const pressure = event.pointerType === 'mouse' ? 0.5 : event.pressure || 0.5;
    return [+((event.clientX - box.left) / this.scale).toFixed(2), +((event.clientY - box.top) / this.scale).toFixed(2), +pressure.toFixed(3)];
  }

  bind() {
    const c = this.canvas;
    let penDown = false, penSeen = 0;
    let drawing = null, lasso = null, moving = null, erasing = false;
    // The pointer that started the current stroke (or lasso, move, erase). Every other pointer's
    // moves, lifts and cancels are ignored, so a palm or second finger cannot add points to the
    // pencil's stroke or end it. `owner` is { id, type }.
    let owner = null;
    const mine = event => owner && event.pointerId === owner.id;
    c.addEventListener('pointerdown', event => {
      if (tools.tool === 'none') return;
      if (event.pointerType === 'pen') penSeen = Date.now();
      if (tools.penOnly && event.pointerType === 'touch') return; // palm rejection: fingers scroll
      // A palm resting while the pencil writes (or just lifted) never draws, even without "pencil only".
      if (event.pointerType === 'touch' && (penDown || Date.now() - penSeen < 600)) return;
      if (event.button > 0) return;
      if (owner) {
        // The pencil lands while a touch is drawing: that touch was the palm. Drop what it drew
        // (nothing of it was saved) and let the pencil draw. Any other second pointer is ignored.
        if (!(event.pointerType === 'pen' && owner.type === 'touch' && drawing)) return;
        drawing = null;
        this.render();
      }
      if (event.pointerType === 'pen') penDown = true;
      owner = { id: event.pointerId, type: event.pointerType };
      event.preventDefault();
      try { c.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ }
      const p = this.point(event);
      if (tools.tool === 'pen' || tools.tool === 'highlighter') {
        drawing = { id: uidStroke(), tool: tools.tool, color: tools.color, width: tools.width, points: [p] };
      } else if (tools.tool === 'eraser' || tools.tool === 'erase-part') {
        this.snapshot();
        erasing = true;
        this.erase(p, tools.tool === 'erase-part');
      } else if (tools.tool === 'lasso') {
        const selected = this.strokes.filter(s => this.selection.has(s.id));
        const b = selected.length && bounds(selected);
        if (b && p[0] >= b.x0 - 6 && p[0] <= b.x1 + 6 && p[1] >= b.y0 - 6 && p[1] <= b.y1 + 6) {
          this.snapshot();
          moving = { last: p };
        } else {
          this.selection.clear();
          lasso = [p];
        }
      }
    });
    c.addEventListener('pointermove', event => {
      if (!drawing && !lasso && !moving && !erasing) return;
      if (!mine(event)) return;
      // Some browsers return an empty list instead of the event itself.
      const coalesced = event.getCoalescedEvents?.();
      const events = coalesced?.length ? coalesced : [event];
      for (const e of events) {
        const p = this.point(e);
        if (drawing) {
          const last = drawing.points[drawing.points.length - 1];
          const d = Math.hypot(p[0] - last[0], p[1] - last[1]);
          if (d > 0.6 / this.scale) {
            // Light stabilisation of hand jitter on short moves; fast strokes follow the pen exactly.
            const k = d < 3 ? 0.55 : 1;
            drawing.points.push([+(last[0] + (p[0] - last[0]) * k).toFixed(2), +(last[1] + (p[1] - last[1]) * k).toFixed(2), p[2]]);
          }
        } else if (lasso) lasso.push(p);
        else if (erasing) this.erase(p, tools.tool === 'erase-part');
        else if (moving) {
          const dx = p[0] - moving.last[0], dy = p[1] - moving.last[1];
          for (const s of this.strokes) if (this.selection.has(s.id)) for (const q of s.points) { q[0] += dx; q[1] += dy; }
          moving.last = p;
        }
      }
      this.render(ctx => {
        if (drawing) drawStroke(ctx, drawing, this.scale);
        if (lasso) {
          ctx.save(); ctx.setLineDash([4, 4]); ctx.strokeStyle = '#1565c0'; ctx.beginPath();
          lasso.forEach(([x, y], i) => i ? ctx.lineTo(x * this.scale, y * this.scale) : ctx.moveTo(x * this.scale, y * this.scale));
          ctx.stroke(); ctx.restore();
        }
      });
    });
    const finish = event => {
      if (event?.pointerType === 'pen' && (!owner || mine(event))) { penDown = false; penSeen = Date.now(); }
      if (!mine(event)) return;
      owner = null;
      if (drawing) {
        this.snapshot();
        this.strokes.push(drawing);
        drawing = null;
        this.commit();
      } else if (lasso) {
        if (lasso.length > 2) {
          for (const s of this.strokes) {
            const hits = s.points.filter(([x, y]) => inside(lasso, x, y)).length;
            if (hits / s.points.length > 0.5) this.selection.add(s.id);
          }
        }
        lasso = null;
        this.render();
        this.canvas.dispatchEvent(new CustomEvent('ink-selection', { bubbles: true, detail: this.selection.size }));
      } else if (moving) {
        moving = null;
        this.commit();
      } else if (erasing) {
        erasing = false;
        if (this.undoStack.length && this.undoStack[this.undoStack.length - 1] === JSON.stringify(this.strokes)) this.undoStack.pop();
        else this.commit();
      }
    };
    c.addEventListener('pointerup', finish);
    c.addEventListener('pointercancel', finish);
    // Capture taken away (the system claimed the touch, the canvas was redrawn): end the stroke
    // with the points it has; that pointer's later moves are ignored.
    c.addEventListener('lostpointercapture', finish);
  }

  // Whole-stroke eraser, or a partial eraser that cuts strokes where it passes and keeps
  // the remaining pieces as separate strokes.
  erase(p, partial = false) {
    const radius = Math.max(4, tools.width * 3);
    const near = q => Math.hypot(q[0] - p[0], q[1] - p[1]) < radius;
    let changed = false;
    const next = [];
    for (const s of this.strokes) {
      if (!s.points.some(near)) { next.push(s); continue; }
      changed = true;
      if (!partial) continue;
      let run = [];
      const pieces = [];
      for (const q of s.points) {
        if (near(q)) { if (run.length) pieces.push(run); run = []; }
        else run.push(q);
      }
      if (run.length) pieces.push(run);
      for (const points of pieces.filter(run => run.length > 1)) next.push({ ...s, id: uidStroke(), points });
    }
    if (changed) { this.strokes = next; this.render(); }
  }

  // Lasso: scale the selection around its centre (strokes and their widths).
  scaleSelection(factor) {
    if (!this.selection.size) return;
    const chosen = this.strokes.filter(s => this.selection.has(s.id));
    const b = bounds(chosen), cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    this.snapshot();
    for (const s of chosen) {
      s.width = +(s.width * factor).toFixed(2);
      for (const q of s.points) { q[0] = +(cx + (q[0] - cx) * factor).toFixed(2); q[1] = +(cy + (q[1] - cy) * factor).toFixed(2); }
    }
    this.commit();
  }
}

// Toolbar shared by PDF ink and handwriting pages. layer() returns the active layer.
export function inkToolbar(layer, { compact = false } = {}) {
  const node = el(`<div class="rs-inkbar" role="toolbar" aria-label="${t('手写工具', 'Ink tools')}">
    ${[['none', t('浏览', 'Browse'), '↖'], ['pen', t('画笔', 'Pen'), '✎'], ['highlighter', t('荧光笔', 'Highlighter'), '▍'],
      ['eraser', t('橡皮擦（整笔）', 'Eraser (strokes)'), '⌫'], ['erase-part', t('局部擦除', 'Partial eraser'), '✂'], ['lasso', t('套索', 'Lasso'), '◌']].map(([key, label, icon]) =>
      `<button class="rs-tool" data-tool="${key}" title="${label}" aria-label="${label}" aria-pressed="${tools.tool === key}">${icon}${compact ? '' : `<span>${label}</span>`}</button>`).join('')}
    <span class="rs-sep"></span>
    ${COLORS.map(c => `<button class="rs-swatch" data-color="${c}" style="--sw:${c}" aria-label="${c}" aria-pressed="${tools.color === c}"></button>`).join('')}
    <label class="rs-width" title="${t('粗细', 'Width')}"><input type="range" min="0.6" max="8" step="0.2" value="${tools.width}" aria-label="${t('粗细', 'Width')}"></label>
    <label class="rs-check" title="${t('仅触控笔书写，手指用于滚动', 'Pencil only: fingers scroll')}"><input type="checkbox" data-pen-only ${tools.penOnly ? 'checked' : ''}> ${t('仅笔', 'Pencil only')}</label>
    <span class="rs-sep"></span>
    <button class="rs-tool" data-ink="undo" title="${t('撤销', 'Undo')} (⌘Z)" aria-label="${t('撤销', 'Undo')}">↶</button>
    <button class="rs-tool" data-ink="redo" title="${t('重做', 'Redo')} (⇧⌘Z)" aria-label="${t('重做', 'Redo')}">↷</button>
    <button class="rs-tool" data-ink="delete" title="${t('删除所选', 'Delete selection')}" aria-label="${t('删除所选', 'Delete selection')}" hidden>🗑</button>
    <button class="rs-tool" data-ink="grow" data-sel-only title="${t('放大所选', 'Enlarge selection')}" aria-label="${t('放大所选', 'Enlarge selection')}" hidden>⊕</button>
    <button class="rs-tool" data-ink="shrink" data-sel-only title="${t('缩小所选', 'Shrink selection')}" aria-label="${t('缩小所选', 'Shrink selection')}" hidden>⊖</button>
  </div>`);
  const persist = () => { try { localStorage.setItem('omni.research.ink', JSON.stringify({ color: tools.color, width: tools.width, penOnly: tools.penOnly })); } catch { /* ignore */ } };
  const refresh = () => {
    for (const b of node.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', tools.tool === b.dataset.tool);
    for (const b of node.querySelectorAll('[data-color]')) b.setAttribute('aria-pressed', tools.color === b.dataset.color);
  };
  node.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.tool) tools.set({ tool: b.dataset.tool });
    if (b.dataset.color) { tools.set({ color: b.dataset.color }); layer()?.recolorSelection(b.dataset.color); }
    if (b.dataset.ink === 'undo') layer()?.undo();
    if (b.dataset.ink === 'redo') layer()?.redo();
    if (b.dataset.ink === 'delete') { layer()?.deleteSelection(); for (const x of node.querySelectorAll('[data-ink=delete], [data-sel-only]')) x.hidden = true; }
    if (b.dataset.ink === 'grow') layer()?.scaleSelection(1.15);
    if (b.dataset.ink === 'shrink') layer()?.scaleSelection(1 / 1.15);
    persist();
    refresh();
  });
  node.querySelector('input[type=range]').addEventListener('input', e => { tools.set({ width: +e.target.value }); persist(); });
  node.querySelector('[data-pen-only]').addEventListener('change', e => { tools.set({ penOnly: e.target.checked }); persist(); });
  document.addEventListener('ink-selection', e => { for (const x of node.querySelectorAll('[data-ink=delete], [data-sel-only]')) x.hidden = !e.detail; });
  node.keyHandler = e => {
    if (!node.isConnected) return document.removeEventListener('keydown', node.keyHandler);
    if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? layer()?.redo() : layer()?.undo(); }
    if ((e.key === 'Delete' || e.key === 'Backspace') && tools.tool === 'lasso') layer()?.deleteSelection();
  };
  document.addEventListener('keydown', node.keyHandler);
  return node;
}

// ---------- handwriting pages ----------

const BACKGROUNDS = { plain: t('空白', 'Plain'), lined: t('横线', 'Lined'), grid: t('方格', 'Grid'), dots: t('点阵', 'Dots') };
function paper(kind) {
  return (ctx, scale) => {
    ctx.save();
    ctx.fillStyle = '#fffdf8';
    ctx.fillRect(0, 0, 794 * scale, 1123 * scale);
    ctx.strokeStyle = ctx.fillStyle = 'rgba(80,90,120,.22)';
    ctx.lineWidth = 0.7;
    const step = 28 * scale;
    if (kind === 'lined') for (let y = 90 * scale; y < 1123 * scale; y += step) { ctx.beginPath(); ctx.moveTo(40 * scale, y); ctx.lineTo(754 * scale, y); ctx.stroke(); }
    if (kind === 'grid') {
      for (let y = step; y < 1123 * scale; y += step) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(794 * scale, y); ctx.stroke(); }
      for (let x = step; x < 794 * scale; x += step) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 1123 * scale); ctx.stroke(); }
    }
    if (kind === 'dots') for (let y = step; y < 1123 * scale; y += step) for (let x = step; x < 794 * scale; x += step) { ctx.beginPath(); ctx.arc(x, y, 1.1, 0, 6.3); ctx.fill(); }
    ctx.restore();
  };
}

export async function inkPagesView(root, id, { paperId } = {}) {
  let ink;
  if (id === 'new') {
    ink = await R.create('ink', { title: t('手写笔记', 'Handwritten note'), parent: paperId || null,
      body: { mode: 'pages', pages: [{ bg: 'lined', strokes: [] }], links: paperId ? [paperId] : [] } });
    history.replaceState(null, '', paperId ? `#/research/paper/${paperId}/ink/${ink.id}` : '#/research/ink/' + ink.id);
  } else ink = await R.get(id);
  const saver = R.autosaver(ink, { delay: 700, onStatus: s => {
    saveState(root.querySelector('[data-save]'), s);
    if (s === 'conflict') setTimeout(() => resolveInkConflict(saver, redraw).catch(error => toast(errorText(error), true)));
  } });
  // Show a merged version: existing pages get the merged strokes, new pages are appended.
  function redraw(merged) {
    merged.pages.forEach((page, i) => {
      if (!layers[i]) return addPage(page);
      layers[i].replaceStrokes(page.strokes);
    });
  }
  const linked = (ink.body.links || []).map(R.item).find(x => x?.kind === 'paper');
  root.innerHTML = '';
  const view = el(`<div class="rs-ink-view">
    <header class="rs-toolbar">
      <input class="rs-title-input" value="${esc(ink.title)}" aria-label="${t('标题', 'Title')}">
      ${linked ? `<a class="chip" href="#/research/paper/${linked.id}">${esc(linked.title.slice(0, 40))}</a>` : ''}
      <span class="panel__note" data-save></span><span class="spacer"></span>
      <select data-bg aria-label="${t('页面背景', 'Page background')}">${Object.entries(BACKGROUNDS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
      <button class="btn btn--sm" data-act="add">${t('添加页面', 'Add page')}</button>
      <button class="btn btn--sm" data-act="png">${t('导出当前页 PNG', 'Export page as PNG')}</button>
      <button class="btn btn--sm" data-act="svg">${t('导出 SVG', 'Export SVG')}</button>
      <button class="btn btn--sm btn--ghost" data-act="full">${t('全屏', 'Full screen')}</button>
      <button class="btn btn--sm btn--danger" data-act="trash">${t('删除', 'Delete')}</button>
    </header>
    <div class="rs-ink-bar"></div>
    <div class="rs-ink-pages"></div>
  </div>`);
  root.append(view);
  let active = null;
  const layers = [];
  view.querySelector('.rs-ink-bar').append(inkToolbar(() => active));
  if (tools.tool === 'none') tools.set({ tool: 'pen' });
  const pages = view.querySelector('.rs-ink-pages');
  const body = () => ({ ...saver.current.body, pages: layers.map(l => ({ bg: l.bg, strokes: copyStrokes(l.strokes) })) });
  const fit = () => Math.min(1.25, Math.max(0.35, (pages.clientWidth - 32) / 794));
  function addPage(page) {
    const wrap = el(`<div class="rs-ink-page"><canvas></canvas><span class="rs-pageno">${layers.length + 1}</span></div>`);
    pages.append(wrap);
    const layer = new InkLayer(wrap.querySelector('canvas'), { width: 794, height: 1123, strokes: page.strokes || [],
      background: paper(page.bg || 'lined'), onChange: () => saver.update({ body: body() }) });
    layer.bg = page.bg || 'lined';
    layer.setScale(fit());
    wrap.addEventListener('pointerdown', () => { active = layer; view.querySelector('[data-bg]').value = layer.bg; }, true);
    layers.push(layer);
    active = layer;
  }
  (saver.current.body.pages || [{ bg: 'lined', strokes: [] }]).forEach(addPage);
  active = layers[0];
  view.querySelector('[data-bg]').value = active?.bg || 'lined';
  new ResizeObserver(() => { const s = fit(); for (const l of layers) if (Math.abs(l.scale - s) > 0.01) l.setScale(s); }).observe(pages);
  view.querySelector('.rs-title-input').addEventListener('input', e => saver.update({ title: e.target.value }));
  view.querySelector('[data-bg]').addEventListener('change', e => {
    if (!active) return;
    active.bg = e.target.value;
    active.background = paper(active.bg);
    active.render();
    saver.update({ body: body() });
  });
  view.addEventListener('click', async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    if (act === 'add') { addPage({ bg: active?.bg || 'lined', strokes: [] }); saver.update({ body: body() }); active.canvas.scrollIntoView({ behavior: 'smooth' }); }
    if (act === 'png' && active) {
      const blob = await new Promise(r => active.canvas.toBlob(r, 'image/png'));
      R.download(R.safeName(saver.current.title) + '-' + (layers.indexOf(active) + 1) + '.png', blob);
    }
    if (act === 'svg') R.download(R.safeName(saver.current.title) + '.svg', toSvg(layers), 'image/svg+xml');
    if (act === 'full') fullscreen(view);
    if (act === 'trash' && await confirmAction(t('将这份手写笔记移到回收站？', 'Move this handwritten note to the trash?'), t('删除', 'Delete'))) {
      await saver.flush(); await R.trash(ink.id); location.hash = paperId ? `#/research/paper/${paperId}/ink` : '#/research/ink';
    }
  });
  return { leave: () => { for (const l of layers) l.destroy(); return saver.flush(); }, dirty: () => saver.dirty };
}

export function strokePath(s) {
  return s.points.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
}

function toSvg(layers) {
  const gap = 24, h = 1123;
  const parts = layers.map((l, i) => `<g transform="translate(0 ${i * (h + gap)})"><rect width="794" height="1123" fill="#fffdf8" stroke="#ccc"/>` +
    l.strokes.map(s => `<path d="${strokePath(s)}" fill="none" stroke="${esc(s.color)}" stroke-linecap="round" stroke-linejoin="round" ` +
      (s.tool === 'highlighter' ? `stroke-opacity=".32" stroke-width="${s.width * 5}"` : `stroke-width="${s.width}"`) + '/>').join('') + '</g>');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 794 ${layers.length * (h + gap) - gap}">${parts.join('')}</svg>`;
}

// A copy of the PDF with Omni's marks written as standard PDF annotations (Ink for pen,
// highlighter and underlines, Highlight for text highlights), so other readers, Goodnotes
// and printing see them. The original file is never changed. Comments are kept as the
// annotation's author-independent colour only; long comments stay in Omni's notes.
const rgb = value => {
  if (/^#[0-9a-f]{6}$/i.test(value)) return [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16));
  const m = /rgba?\(([^)]+)\)/.exec(value || '');
  return m ? m[1].split(',').slice(0, 3).map(v => Math.round(+v)) : [255, 213, 0];
};
export async function annotatedPdf(bytes, { ink = {}, marks = [], colors = {} } = {}) {
  const { open } = await import('./pdf.js');
  const task = open(new Uint8Array(bytes));
  try {
    const doc = await task.promise;
    let n = 0;
    const put = value => doc.annotationStorage.setValue('pdfjs_internal_editor_omni' + (n++), value);
    const pages = new Set([...Object.keys(ink).map(Number), ...marks.map(m => +m.page)]);
    for (const number of pages) {
      if (!(number >= 1 && number <= doc.numPages)) continue;
      const page = await doc.getPage(number);
      // Marks and ink are stored as drawn on the page as shown at scale 1: rotated by /Rotate,
      // measured from the top-left of the visible (crop) box, in /UserUnit units. The same
      // viewport maps them back to PDF user space, so every rotation and box comes out in place.
      const viewport = page.getViewport({ scale: 1 });
      const P = (x, y) => viewport.convertToPdfPoint(x, y).map(v => +v.toFixed(2));
      const inkLine = (points, color, thickness, opacity) => {
        const flat = points.flatMap(([x, y]) => P(x, y));
        if (flat.length === 2) flat.push(flat[0] + 0.01, flat[1]);
        const line = [NaN, NaN, NaN, NaN, flat[0], flat[1]];
        for (let i = 2; i < flat.length; i += 2) line.push(NaN, NaN, NaN, NaN, flat[i], flat[i + 1]);
        const xs = flat.filter((_, i) => i % 2 === 0), ys = flat.filter((_, i) => i % 2 === 1), pad = thickness;
        put({ annotationType: 15, pageIndex: number - 1, rotation: 0, color, thickness, opacity,
          rect: [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad],
          paths: { lines: [line], points: [flat] } });
      };
      for (const stroke of ink[number] || []) {
        if (!stroke.points?.length) continue;
        const pressure = stroke.points.reduce((sum, p) => sum + (p[2] ?? 0.5), 0) / stroke.points.length;
        if (stroke.tool === 'highlighter') inkLine(stroke.points, rgb(stroke.color), stroke.width * 5, 0.32);
        else inkLine(stroke.points, rgb(stroke.color), +(stroke.width * (0.35 + 0.9 * pressure)).toFixed(2), 1);
      }
      for (const mark of marks.filter(m => +m.page === number)) {
        const color = rgb(colors[mark.color] || mark.color);
        if (mark.type === 'underline') {
          for (const [x, y, w, h] of mark.rects || []) inkLine([[x, y + h], [x + w, y + h]], color, 1.2, 1);
          continue;
        }
        const quads = [], outlines = [], xs = [], ys = [];
        for (const [x, y, w, h] of mark.rects || []) {
          // Corners as drawn (top-left, top-right, bottom-left, bottom-right), each mapped.
          const [tl, tr, bl, br] = [P(x, y), P(x + w, y), P(x, y + h), P(x + w, y + h)];
          quads.push(...tl, ...tr, ...bl, ...br);
          outlines.push([...tl, ...tr, ...br, ...bl]);
          for (const [px, py] of [tl, tr, bl, br]) { xs.push(px); ys.push(py); }
        }
        if (!quads.length) continue;
        put({ annotationType: 9, pageIndex: number - 1, rotation: 0, color, opacity: 0.4, quadPoints: quads, outlines,
          rect: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] });
      }
    }
    return await doc.saveDocument();
  } finally {
    task.destroy();
  }
}
