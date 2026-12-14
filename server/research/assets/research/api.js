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

export async function call(path, { method = 'GET', json, raw, type, signal } = {}) {
  const headers = { 'X-Omni-User': uid() };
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

export async function get(id) {
  const full = await call('items/' + encodeURIComponent(id));
  const known = state.items.get(id);
  if (!known || known.version <= full.version) state.items.set(id, { ...known, ...full });
  return full;
}

// Create or update. The caller passes the version it last saw; a 409 means another
// window or device saved first, and nothing is overwritten.
export async function save(entry) {
  const { id, kind, title = '', body = {}, parent = null, version = 0 } = entry;
  const result = await call('items/' + encodeURIComponent(id), { method: 'PUT',
    json: { kind, title, body, parent, version } });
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

export async function upload(file, type) {
  const mime = type || file.type || guessType(file.name);
  return call('files', { method: 'POST', raw: file, type: mime });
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
const draftKey = id => 'omni.research.draft.' + uid() + '.' + id;
export function saveDraft(id, value) {
  try { localStorage.setItem(draftKey(id), JSON.stringify({ ...value, at: Date.now() })); return true; }
  catch { return false; }
}
export function readDraft(id) {
  try { return JSON.parse(localStorage.getItem(draftKey(id))); } catch { return null; }
}
export function clearDraft(id) {
  try { localStorage.removeItem(draftKey(id)); } catch { /* storage disabled */ }
}

// One autosave loop per open document: debounce, retry on network errors, stop on conflicts.
export function autosaver(entry, { delay = 900, onStatus = () => {} } = {}) {
  let current = entry, pending = null, timer = null, running = null, failed = 0, conflict = false;
  const status = s => onStatus(s, current);
  async function flush() {
    clearTimeout(timer);
    timer = null;
    if (!pending || conflict) return running;
    if (running) { await running; return flush(); }
    const next = pending;
    pending = null;
    status('saving');
    running = (async () => {
      try {
        current = await save({ ...current, ...next, version: current.version });
        failed = 0;
        if (!pending) { clearDraft(current.id); status('saved'); }
      } catch (error) {
        if (error.code === 'conflict') { conflict = true; pending = next; status('conflict'); return; }
        pending = { ...next, ...(pending || {}) };
        failed++;
        status(error.code === 'offline' ? 'offline' : 'error');
        clearTimeout(timer);
        timer = setTimeout(flush, Math.min(30000, 1500 * 2 ** failed));
      } finally { running = null; }
    })();
    return running;
  }
  return {
    // The latest state, including edits not yet saved, so that successive updates
    // build on each other instead of on the last saved copy.
    get current() { return pending ? { ...current, ...pending } : current; },
    get saved() { return current; },
    get dirty() { return !!pending || !!running; },
    get conflict() { return conflict; },
    update(fields) {
      pending = { ...(pending || {}), ...fields };
      saveDraft(current.id, { ...pending, base: current.version });
      status('dirty');
      clearTimeout(timer);
      timer = setTimeout(flush, delay);
    },
    flush,
    async reload() {
      const full = await get(current.id);
      current = full;
      conflict = false;
      return full;
    },
    rebase(full) { current = full; conflict = false; if (pending) return flush(); }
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
