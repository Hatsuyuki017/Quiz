// Research API client. All requests carry the session cookie and the account ID,
// so a stale tab from another account can never read or write this account's data.
const listeners = new Set();
export const state = { items: new Map(), links: [], loaded: null, uid: null };

export function uid() {
  return window.omniUser?.id || 'guest';
}

export function newId(prefix = 'r') {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return prefix + '-' + btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_');
}

export class ApiError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

export async function call(path, { method = 'GET', json, raw, type, signal, user } = {}) {
  const headers = { 'X-Omni-User': user || uid() };
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (raw !== undefined) { headers['Content-Type'] = type || 'application/octet-stream'; body = raw; }
  let response;
  try {
    response = await fetch('/api/research/' + path, { method, headers, body, cache: 'no-store', signal });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new ApiError('offline', 0);
  }
  if (response.status === 204) return null;
  const ctype = response.headers.get('Content-Type') || '';
  if (!response.ok) {
    let code = 'http_' + response.status;
    if (ctype.startsWith('application/json')) code = (await response.json()).error || code;
    if (code === 'signed_out') location.reload();
    throw new ApiError(code, response.status);
  }
  if (ctype.startsWith('application/json')) return response.json();
  return response.blob();
}

export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit(detail) { for (const fn of listeners) { try { fn(detail); } catch (e) { console.error(e); } } }

export async function load(force = false) {
  if (state.loaded && !force && state.uid === uid()) return state.loaded;
  state.uid = uid();
  state.loaded = call('items').then(data => {
    state.items = new Map(data.items.map(i => [i.id, i]));
    state.links = data.links;
    state.search = data.search || { missing: 0, complete: true };
    emit({ type: 'load' });
    return state;
  }).catch(error => { state.loaded = null; throw error; });
  return state.loaded;
}

export const items = kind => [...state.items.values()].filter(i => !kind || i.kind === kind);
export const children = (parent, kind) => items(kind).filter(i => i.parent === parent);
export const item = id => state.items.get(id);
export const backlinks = id => state.links.filter(([, dst]) => dst === id).map(([src]) => src);
export const outlinks = id => state.links.filter(([src]) => src === id).map(([, dst]) => dst);

// Everything that serves as a reading note for a paper: its own notes and the Markdown
// documents linked to it (imported from the paper page or linked later). The library,
// the paper's note list and the reader's split pane all use this one query.
export function paperNotes(paperId) {
  const seen = new Map();
  for (const n of children(paperId, 'note')) seen.set(n.id, n);
  for (const d of [...children(paperId, 'doc'), ...backlinks(paperId).map(item)]) if (d?.kind === 'doc') seen.set(d.id, d);
  return [...seen.values()].sort((a, b) => b.updated - a.updated);
}


export async function get(id, user) {
  const full = await call('items/' + encodeURIComponent(id), { user });
  if (user && user !== uid()) return full;
  const known = state.items.get(id);
  if (!known || known.version <= full.version) state.items.set(id, { ...known, ...full });
  return full;
}

// Create or update. The caller passes the version it last saw; a 409 means another
// window or device saved first, and nothing is overwritten.
export async function save(entry, user) {
  const { id, kind, title = '', body = {}, parent = null, version = 0 } = entry;
  const result = await call('items/' + encodeURIComponent(id), { method: 'PUT', user,
    json: { kind, title, body, parent, version } });
  if (user && user !== uid()) return { ...entry, title: title.trim(), version: result.version, updated: result.updated };
  const next = { ...state.items.get(id), id, kind, title: title.trim(), parent, body, version: result.version,
    updated: result.updated, created: state.items.get(id)?.created || result.updated };
  state.items.set(id, next);
  const links = Array.isArray(body.links) ? body.links : [];
  state.links = state.links.filter(([src]) => src !== id).concat(links.map(dst => [id, dst]));
  emit({ type: 'save', id });
  return next;
}

export async function create(kind, fields = {}) {
  return save({ id: newId(kind.slice(0, 3)), kind, version: 0, body: {}, ...fields });
}

export async function trash(id) {
  const result = await call('items/' + encodeURIComponent(id), { method: 'DELETE' });
  for (const x of result.ids) state.items.delete(x);
  emit({ type: 'trash', ids: result.ids });
  return result;
}

export async function restore(id) {
  const result = await call('items/' + encodeURIComponent(id) + '/restore', { method: 'POST', json: {} });
  await load(true);
  return result;
}

export async function purge(id) {
  return call('items/' + encodeURIComponent(id) + '?purge=1', { method: 'DELETE' });
}

export const history = (id, version) => call('items/' + encodeURIComponent(id) + '/history' + (version ? '/' + version : ''));
export const search = (q, kinds) => call('search?q=' + encodeURIComponent(q) + (kinds ? '&kinds=' + kinds.join(',') : ''));
export const position = id => call('positions/' + encodeURIComponent(id)).catch(() => ({}));
export const savePosition = (id, value) => call('positions/' + encodeURIComponent(id), { method: 'PUT', json: value });
export const metadata = id => call('metadata', { method: 'POST', json: { id } });
export const fetchArxivPdf = url => call('fetch-pdf', { method: 'POST', json: { url } });
export const fileUrl = (sha, name = '') => '/api/research/files/' + sha + '?account=' + uid() + (name ? '&name=' + encodeURIComponent(name) : '');

// Files up to one chunk go in a single request. Larger ones use the resumable protocol: the
// browser hashes the file, the server answers at once if it already holds those bytes, and
// otherwise receives 4 MiB chunks; after a lost connection or a refused offset the upload
// continues from the offset the server reports. onProgress(sent, total); signal cancels.
export const CHUNK = 4 * 1024 * 1024;

export async function sha256Hex(blob) {
  const digest = await crypto.subtle.digest('SHA-256', blob instanceof ArrayBuffer ? blob : await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const pause = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason || new DOMException('Aborted', 'AbortError')); }, { once: true });
});
const retryable = error => error.code === 'offline' || error.code === 'offset_mismatch' || error.status >= 500;

export async function upload(file, type, { onProgress, signal } = {}) {
  const mime = type || file.type || guessType(file.name);
  const total = file.size;
  if (total <= CHUNK) {
    onProgress?.(0, total);
    const stored = await call('files', { method: 'POST', raw: file, type: mime, signal });
    onProgress?.(total, total);
    return stored;
  }
  const sha = await sha256Hex(file);
  signal?.throwIfAborted();
  let session;
  try { session = await call('uploads', { method: 'POST', json: { sha256: sha, size: total, mime }, signal }); }
  catch (error) {
    // A host without the resumable routes still takes the whole file in one request.
    if (error.status !== 404 && error.status !== 405) throw error;
    onProgress?.(0, total);
    const stored = await call('files', { method: 'POST', raw: file, type: mime, signal });
    onProgress?.(total, total);
    return stored;
  }
  if (session.complete) {
    onProgress?.(total, total);
    return { sha256: session.sha256, size: session.size, mime: session.mime };
  }
  const path = 'uploads/' + encodeURIComponent(session.id);
  let offset = session.offset, failures = 0;
  try {
    while (offset === null || offset < total) {
      try {
        if (offset === null) offset = (await call(path, { signal })).offset;  // resume where the server is
        onProgress?.(offset, total);
        const end = Math.min(total, offset + (session.chunk || CHUNK));
        offset = (await call(path + '?offset=' + offset, { method: 'PUT', raw: file.slice(offset, end),
          type: 'application/octet-stream', signal })).offset;
        failures = 0;
      } catch (error) {
        if (error.name === 'AbortError' || !retryable(error) || ++failures > 6) throw error;
        if (error.code !== 'offset_mismatch') await pause(Math.min(8000, 400 * 2 ** failures), signal);
        offset = null;
      }
    }
    onProgress?.(total, total);
    return await call(path + '/complete', { method: 'POST', json: {}, signal });
  } catch (error) {
    // A cancelled upload frees its reserved space; one that failed can be resumed later.
    if (error.name === 'AbortError') call(path, { method: 'DELETE' }).catch(() => {});
    throw error;
  }
}

export function guessType(name = '') {
  const ext = name.toLowerCase().split('.').pop();
  return { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', csv: 'text/csv', txt: 'text/plain', json: 'application/json', md: 'text/plain',
    ipynb: 'application/json' }[ext] || 'application/octet-stream';
}

export async function readFile(sha) {
  const response = await fetch(fileUrl(sha), { headers: { 'X-Omni-User': uid() }, cache: 'no-store' });
  if (!response.ok) throw new ApiError('file_unavailable', response.status);
  return response.arrayBuffer();
}

// Local drafts survive a failed save, a lost connection or a closed tab. They are keyed by
// account, item and browser tab, so another account never sees them and a save in one window
// never deletes the unsaved draft of another window (P1-03). A tab keeps its ID across reloads
// (sessionStorage) and marks itself alive in localStorage; a draft whose tab is gone (closed,
// or crashed and silent for LIVE ms) is offered to whichever window opens the item next.
const LIVE = 15000;
const randomId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const PAGE = randomId();
const liveKey = tab => 'omni.research.live.' + tab;
const alive = tab => {
  try {
    const mark = JSON.parse(localStorage.getItem(liveKey(tab)) || 'null');
    return !!mark && Math.abs(Date.now() - mark.at) < LIVE;
  } catch { return false; }
};
const TAB = (() => {
  try {
    let tab = sessionStorage.getItem('omni.research.tab');
    const mark = tab && JSON.parse(localStorage.getItem(liveKey(tab)) || 'null');
    // A duplicated tab copies sessionStorage: it must not share the original tab's drafts.
    if (!tab || (mark && mark.page !== PAGE && alive(tab))) tab = randomId();
    sessionStorage.setItem('omni.research.tab', tab);
    return tab;
  } catch { return randomId(); }
})();
export const draftTab = TAB;
const beat = () => { try { localStorage.setItem(liveKey(TAB), JSON.stringify({ page: PAGE, at: Date.now() })); } catch { /* storage disabled */ } };
beat();
setInterval(beat, LIVE / 3)?.unref?.();
globalThis.addEventListener?.('pagehide', () => { try { localStorage.removeItem(liveKey(TAB)); } catch { /* storage disabled */ } });
globalThis.addEventListener?.('pageshow', beat);

const draftPrefix = (id, user) => 'omni.research.draft.' + (user || uid()) + '.' + id;
const draftKey = (id, user) => draftPrefix(id, user) + '#' + TAB;
export function saveDraft(id, value, user) {
  try { localStorage.setItem(draftKey(id, user), JSON.stringify({ ...value, at: Date.now() })); return true; }
  catch { return false; }
}
// This tab's draft of the item, or else the newest draft left by a tab that is gone (or by an
// older Omni, which kept one draft per item). Drafts of other open windows are never returned.
// The result carries `key`, which clearDraft takes to remove exactly that draft.
export function readDraft(id, user) {
  try {
    const prefix = draftPrefix(id, user), own = draftKey(id, user);
    const mine = localStorage.getItem(own);
    if (mine) return { ...JSON.parse(mine), key: own };
    let best = null;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key !== prefix && !key?.startsWith(prefix + '#')) continue;
      const tab = key.slice(prefix.length + 1);
      if (tab && alive(tab)) continue;
      const draft = JSON.parse(localStorage.getItem(key));
      if (draft && (!best || (draft.at || 0) > (best.at || 0))) best = { ...draft, key };
    }
    return best;
  } catch { return null; }
}
// Move a draft that the user has not decided about yet out of this tab's slot, so this tab's
// next edits do not overwrite it. It stays available (to this and any later window) until
// it is kept as a copy or discarded. Returns the draft with its new key.
export function parkDraft(id, draft, user) {
  try {
    const { key, ...value } = draft;
    const parked = draftPrefix(id, user) + '#parked-' + randomId();
    localStorage.setItem(parked, JSON.stringify(value));
    if (key) clearDraft(id, user, key);
    return { ...value, key: parked };
  } catch { return draft; }
}
// Without `key`, removes this tab's draft only: a confirmed save or an explicit discard here.
export function clearDraft(id, user, key) {
  try {
    const target = key || draftKey(id, user), prefix = draftPrefix(id, user);
    if (target !== prefix && !target.startsWith(prefix + '#')) return;
    localStorage.removeItem(target);
  } catch { /* storage disabled */ }
}

// One autosave loop per open document: debounce, retry on network errors, stop on conflicts.
//
// State: `current` is the last copy the server confirmed, `pending` the edits not yet sent,
// `running` the request in flight, `timer` the next scheduled flush. Every discard, reload
// or stop advances `epoch`; a timer or request that started in an older epoch can update
// what the server confirmed but never sends, merges or re-queues edits the user discarded.
// The saver is bound to the account that opened the document: after a sign-out or an
// account switch it stops and keeps the edits only as that account's local draft.
//
// Conflict choices: reload() loads the newer version and discards local edits; overwrite()
// saves the local edits on top of the newer version; saving a copy is done by the caller
// with create() followed by discard().
export function autosaver(entry, { delay = 900, retry = 1500, onStatus = () => {} } = {}) {
  const owner = uid();
  let current = entry, pending = null, timer = null, running = null, failed = 0;
  let conflict = false, stopped = false, epoch = 0, storageFull = false;
  const status = s => onStatus(s, current);
  const keepDraft = () => pending ? saveDraft(current.id, { ...pending, base: current.version }, owner) : clearDraft(current.id, owner);
  const schedule = ms => {
    clearTimeout(timer);
    const at = epoch;
    timer = setTimeout(() => { timer = null; if (at === epoch) flush(); }, ms);
  };
  function halt() {
    stopped = true;
    epoch++;
    clearTimeout(timer);
    timer = null;
    keepDraft();
    status('signed_out');
  }
  async function flush() {
    clearTimeout(timer);
    timer = null;
    if (running) { await running; return flush(); }
    if (!pending || conflict || stopped || storageFull) return;
    if (uid() !== owner) return halt();
    const next = pending, at = epoch;
    pending = null;
    status('saving');
    running = (async () => {
      try {
        const saved = await save({ ...current, ...next, version: current.version }, owner);
        current = saved;
        if (at !== epoch) return;
        failed = 0;
        if (!pending) { clearDraft(current.id, owner); status('saved'); }
      } catch (error) {
        if (at !== epoch || stopped) return;
        // Edits typed while this request was in flight are newer and take precedence.
        pending = { ...next, ...(pending || {}) };
        keepDraft();
        if (error.code === 'conflict') { conflict = true; status('conflict'); return; }
        if (['signed_out', 'account_changed', 'forbidden'].includes(error.code) || error.status === 401) { halt(); return; }
        // Out of storage or too large: retrying the same request cannot succeed. Keep the edits
        // (draft) and wait for the user: their next edit, flush() or a retry button tries again.
        if (error.code === 'quota' || error.code === 'size_limit' || error.code === 'item_too_large' || error.status === 507 || error.status === 413) {
          failed = 0;
          storageFull = true;
          status('quota');
          return;
        }
        failed++;
        status(error.code === 'offline' ? 'offline' : 'error');
        schedule(Math.min(30000, retry * 2 ** failed));
      } finally { running = null; }
    })();
    return running;
  }
  async function discard() {
    epoch++;
    clearTimeout(timer);
    timer = null;
    if (running) await running;
    pending = null;
    conflict = false;
    storageFull = false;
    failed = 0;
    clearDraft(current.id, owner);
  }
  return {
    // The latest state, including edits not yet saved, so that successive updates
    // build on each other instead of on the last saved copy.
    get current() { return pending ? { ...current, ...pending } : current; },
    get saved() { return current; },
    get dirty() { return !!pending || !!running; },
    get conflict() { return conflict; },
    get stopped() { return stopped; },
    // `automatic`: an update the user did not make (for example new outputs of a running cell).
    // After an out-of-storage answer only the user's own edits or flush() try again.
    update(fields, { automatic = false } = {}) {
      pending = { ...(pending || {}), ...fields };
      if (!automatic) storageFull = false;
      keepDraft();
      if (storageFull) return status('quota');
      if (stopped) return status('signed_out');
      // Keep the conflict visible: nothing is sent until the user chooses.
      if (conflict) return status('conflict');
      status('dirty');
      schedule(delay);
    },
    flush() { storageFull = false; return flush(); },
    discard,
    // 「载入新版本」: drop local edits and their draft, then show the server's copy.
    async reload() {
      await discard();
      const full = await get(current.id, owner);
      current = full;
      status('saved');
      return full;
    },
    // 「用本页内容覆盖」: keep local edits and save them on top of the newer version.
    async overwrite() {
      if (running) await running;
      const full = await get(current.id, owner);
      return this.rebase(full);
    },
    rebase(full) { current = full; conflict = false; if (pending) return flush(); status('saved'); },
    // Stop without sending anything else; unsaved edits stay as a local draft.
    stop() { if (!stopped) halt(); }
  };
}

// Address of a backup download (the cloud build adds the account to it).
export const exportHref = query => '/api/research/export?account=' + uid() + (query ? '&' + query : '');

// Back up the library, or one paper with everything under it. A backup that fits one request
// downloads as one .zip, as before. A larger one comes as volumes of one consistent set
// (name.part1of3.zip, ...): if anything changes between two volumes, all are fetched again.
// Returns { volumes, names }.
export async function backup(id = null, name = null) {
  const scope = id ? 'id=' + encodeURIComponent(id) : '';
  const base = name || 'omni-research-' + (id || 'library');
  for (let attempt = 0; attempt < 3; attempt++) {
    const plan = await call('export/plan' + (scope ? '?' + scope : ''));
    if (plan.volumes === 1) {
      const link = document.createElement('a');
      link.href = exportHref(scope);
      link.download = base + '.zip';
      document.body.append(link);
      link.click();
      link.remove();
      return { volumes: 1, names: [base + '.zip'] };
    }
    const parts = [];
    try {
      for (let n = 1; n <= plan.volumes; n++) parts.push(await call(`export?${scope ? scope + '&' : ''}volume=${n}&set=${plan.set}`));
    } catch (error) {
      if (error.code === 'export_changed') continue;
      throw error;
    }
    const names = parts.map((_, i) => `${base}.part${i + 1}of${plan.volumes}.zip`);
    parts.forEach((blob, i) => download(names[i], blob, 'application/zip'));
    return { volumes: plan.volumes, names };
  }
  throw new ApiError('export_changed', 409);
}

// Restore backup files: a single .zip, or every volume of a split backup in any order (volumes
// with only files go first; the one with the items follows once all its files are there).
export async function restoreBackup(files, overwrite = false) {
  const path = 'import' + (overwrite ? '?overwrite=1' : '');
  const total = { created: 0, replaced: 0, kept: 0, files: 0, volumes: 0 };
  const add = result => { for (const k of ['created', 'replaced', 'kept', 'files']) total[k] += result[k] || 0; total.volumes++; };
  const later = [];
  for (const file of files) {
    try { add(await call(path, { method: 'POST', raw: file, type: 'application/zip' })); }
    catch (error) { if (error.code === 'missing_volume') later.push(file); else throw error; }
  }
  for (const file of later) add(await call(path, { method: 'POST', raw: file, type: 'application/zip' }));
  return total;
}

export function download(name, content, type = 'application/octet-stream') {
  const link = document.createElement('a');
  link.download = name;
  link.href = URL.createObjectURL(content instanceof Blob ? content : new Blob([content], { type }));
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export const safeName = s => (s || 'untitled').slice(0, 80).replace(/[\\/:*?"<>|\n\r]/g, '_').trim() || 'untitled';
export const positions = () => call("positions").catch(() => ({}));
