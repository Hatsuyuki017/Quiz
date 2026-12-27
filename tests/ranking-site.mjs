// Shared harness for the rankings DOM flows (tests/rankings-ui.mjs, tests/recheck-ui.mjs): one in-memory
// account server and simulated browser pages that load index.html with a faked fetch and storage.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInContext, createContext } from 'node:vm';
import { setTimeout as wait } from 'node:timers/promises';
export { wait };
import { createApp } from '../server/app.mjs';
import { token, digest } from '../server/secrets.mjs';
import { readConfig } from '../server/config.mjs';
const {parseHTML} = await import(process.env.QL_TEST_DOM || 'linkedom/worker');
const origin = 'https://ranking-ui.invalid';
const config = readConfig({DATA_KEY: token(), OWNER_SETUP_HASH: digest(token()), APP_ORIGIN: origin});
export const app = createApp(':memory:', config);
const html = readFileSync('index.html', 'utf8');
export const password = 'Q7' + token().slice(0, 16);
const event = type => new parseHTML('<p></p>').window.Event(type, {bubbles: true, cancelable: true});

export async function until(predicate, label = predicate.toString(), attempts = 300) {
  for (let i = 0; i < attempts; i++) { if (await predicate()) return; await wait(10); }
  assert.fail('Timed out waiting for ' + label);
}
export async function api(path, cookie, data) {
  const res = await app.fetch(new Request(origin + '/api/' + path, {method: data === undefined ? 'GET' : 'POST',
    headers: {origin, cookie, 'Content-Type': 'application/json'}, body: data === undefined ? undefined : JSON.stringify(data)}));
  const value = await res.json();
  return {value, status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] || cookie};
}
export async function register(username, ack = true) {
  const {cookie} = await api('register', '', {username, password, school: '北京大学', department: '法学院', major: '法学', grade: '2026级'});
  if (ack) await api('rankings/settings', cookie, {ack: true});
  return cookie;
}
export const bank = JSON.parse(readFileSync('banks/sizheng/mao.json', 'utf8'));
export const singles = bank.questions.filter(q => q.type === 'single_choice');
export async function score(cookie, correct, wrong) {
  for (let i = 0; i < correct + wrong; i++) {
    const q = singles[i % singles.length], key = 'mao:' + q.id;
    const {value: round} = await api('rankings/rounds', cookie, {nonce: 'seed' + token().slice(0, 12), items: [key]});
    const response = i < correct ? q.answer : q.options.map(o => o.label ?? o).find(l => l !== q.answer);
    const {value} = await api('rankings/answers', cookie, {round: round.round, key, response});
    assert.equal(value.status, 'counted');
  }
}

export const window_online = site => site.listeners?.online?.forEach(fn => fn());
// opts.session reuses another page's sessionStorage (a reload of the same tab); opts.gate is view.gate from the first request.
export async function page(hash, cookie = '', mode = 'host', opts = {}) {
  const {document, window: dom} = parseHTML(html);
  Object.defineProperty(document, 'compatMode', {value: 'CSS1Compat'});
  const calls = [], view = {cookie, session: opts.session, gate: opts.gate, fail: opts.fail};
  const location = {protocol: mode === 'disk' ? 'file:' : 'https:', origin, hash, href: origin + '/' + hash, search: '',
    replace(h) { this.hash = h; }, reload() { view.reload = true; }, assign(url) { view.assigned = url; }};
  const values = new Map();
  const window = {
    document, location, console, AbortController, TextDecoder, URL, crypto,
    history: {replaceState: (_, __, url) => { location.hash = new URL(url, origin).hash; }},
    addEventListener(type, fn) { ((view.listeners ||= {})[type] ||= []).push(fn); }, removeEventListener() {}, scrollTo() {}, scrollY: 0, clearTimeout,
    setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
    localStorage: {getItem: k => values.get(k), setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k)},
    sessionStorage: view.session || (view.session = (() => { const m = new Map(); return {getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k), keys: () => [...m.keys()]}; })()),
    async fetch(url, opts = {}) {
      const path = new URL(url, origin + '/').pathname + new URL(url, origin + '/').search;
      calls.push(path);
      try { view.lastBody = opts.body ? JSON.parse(opts.body) : null; } catch { view.lastBody = null; }
      // Fault knobs for the acceptance scenarios: a slow registration, scoring outages,
      // rate limits and a practice store that refuses writes.
      if (view.lag && path === '/api/rankings/rounds') await wait(view.lag);
      // view.gate(path, phase) may return a promise that holds a request before the server sees
      // it ('before') or after the server answered but before the page gets the reply ('after').
      const held = view.gate && view.gate(path, 'before'); if (held) await held;
      if (view.fail && view.fail(path, opts.method || 'GET')) return new Response(JSON.stringify({error: 'test outage'}), {status: 503});
      const forced = view.respond && view.respond(path, opts.method || 'GET'); if (forced) return forced;
      if (view.force503 && path === '/api/rankings/answers') return new Response(JSON.stringify({error: 'test outage'}), {status: 503});
      if (view.limit429 && path === '/api/rankings/answers') { view.limited = (view.limited || []).concat(Date.now()); return new Response(JSON.stringify({error: '请求过多', retryAfter: view.limit429}), {status: 429, headers: {'Retry-After': String(view.limit429)}}); }
      if (view.blockPractice && path.startsWith('/api/practice')) return new Response(JSON.stringify({error: 'test storage'}), {status: 413});
      const headers = {...opts.headers, origin};
      if (opts.credentials !== 'omit') headers.cookie = view.cookie;
      const res = await app.fetch(new Request(origin + path, {...opts, headers}));
      if (res.headers.has('set-cookie')) view.cookie = res.headers.get('set-cookie').split(';')[0];
      const late = view.gate && view.gate(path, 'after'); if (late) await late;
      return res;
    }
  };
  window.window = window;
  const ctx = createContext(window);
  for (const dia of document.querySelectorAll('dialog')) {
    dia.showModal = () => { dia.open = true; };
    dia.close = () => { dia.open = false; dia.dispatchEvent(new dom.Event('close')); };
  }
  // js/offline.js writes the banks/bundle.js tag on file:// pages; run it in place like a parser would.
  document.write = html => { const m = /src="([^"]+)"/.exec(html); if (m) runInContext(readFileSync(m[1], 'utf8'), ctx, {filename: m[1]}); };
  for (const script of document.querySelectorAll('script[src]')) {
    const src = script.getAttribute('src');
    if (src === 'js/config.js' && mode === 'pages') { window.QL_CONFIG = {accountOrigin: origin}; continue; }
    const source = mode === 'host' ? await (await window.fetch(src)).text() : readFileSync(src, 'utf8');
    runInContext(source, ctx, {filename: src});
  }
  const QL = window.QL;
  await until(() => QL.app.isReady(), 'app ready');
  const $ = id => document.getElementById(id);
  const text = () => $('view').textContent;
  const click = selector => { const el = document.querySelector(selector); assert(el, 'Missing ' + selector); el.dispatchEvent(new dom.Event('click', {bubbles: true})); };
  const confirm = async () => { await until(() => $('confirmSheet').open, 'confirm dialog'); $('confirmYes').onclick(); };
  return Object.assign(view, {QL, $, text, click, confirm, calls, document, location, Event: dom.Event});
}

export const board = async (cookie, bankId = 'mao') => (await api('rankings/accuracy?bankId=' + bankId, cookie)).value.me;
export const answerNow = site => { const q = site.QL.quiz.current(); site.QL.quiz.answer(q.answer); return q; };
