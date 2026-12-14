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

// Local drafts survive a failed save, a lost connection or a closed tab. They are
// keyed by account and item so another account on this browser never sees them.
const draftKey = (id, user) => 'omni.research.draft.' + (user || uid()) + '.' + id;
export function saveDraft(id, value, user) {
  try { localStorage.setItem(draftKey(id, user), JSON.stringify({ ...value, at: Date.now() })); return true; }
  catch { return false; }
}
export function readDraft(id, user) {
  try { return JSON.parse(localStorage.getItem(draftKey(id, user))); } catch { return null; }
}
export function clearDraft(id, user) {
  try { localStorage.removeItem(draftKey(id, user)); } catch { /* storage disabled */ }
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
  let conflict = false, stopped = false, epoch = 0;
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
    if (!pending || conflict || stopped) return;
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
    update(fields) {
      pending = { ...(pending || {}), ...fields };
      keepDraft();
      if (stopped) return status('signed_out');
      // Keep the conflict visible: nothing is sent until the user chooses.
      if (conflict) return status('conflict');
      status('dirty');
      schedule(delay);
    },
    flush,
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
