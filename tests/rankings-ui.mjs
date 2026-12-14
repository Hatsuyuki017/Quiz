// DOM flow for the rankings page and practice scoring. node tests/rankings-ui.mjs after installing linkedom.
// Four views from §31: guest, participating, below the threshold and opted out.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInContext, createContext } from 'node:vm';
import { setTimeout as wait } from 'node:timers/promises';
import { createApp } from '../server/app.mjs';
import { token, digest } from '../server/secrets.mjs';
import { readConfig } from '../server/config.mjs';
const {parseHTML} = await import(process.env.QL_TEST_DOM || 'linkedom/worker');
const origin = 'https://ranking-ui.invalid';
const config = readConfig({DATA_KEY: token(), OWNER_SETUP_HASH: digest(token()), APP_ORIGIN: origin});
const app = createApp(':memory:', config);
const html = readFileSync('index.html', 'utf8');
const password = 'Q7' + token().slice(0, 16);
const event = type => new parseHTML('<p></p>').window.Event(type, {bubbles: true, cancelable: true});

async function until(predicate, label = predicate.toString(), attempts = 300) {
  for (let i = 0; i < attempts; i++) { if (await predicate()) return; await wait(10); }
  assert.fail('Timed out waiting for ' + label);
}
async function api(path, cookie, data) {
  const res = await app.fetch(new Request(origin + '/api/' + path, {method: data === undefined ? 'GET' : 'POST',
    headers: {origin, cookie, 'Content-Type': 'application/json'}, body: data === undefined ? undefined : JSON.stringify(data)}));
  const value = await res.json();
  return {value, status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] || cookie};
}
async function register(username, ack = true) {
  const {cookie} = await api('register', '', {username, password, school: '北京大学', department: '法学院', major: '法学', grade: '2026级'});
  if (ack) await api('rankings/settings', cookie, {ack: true});
  return cookie;
}
const bank = JSON.parse(readFileSync('banks/sizheng/mao.json', 'utf8'));
const singles = bank.questions.filter(q => q.type === 'single_choice');
async function score(cookie, correct, wrong) {
  for (let i = 0; i < correct + wrong; i++) {
    const q = singles[i % singles.length], key = 'mao:' + q.id;
    const {value: round} = await api('rankings/rounds', cookie, {nonce: 'seed' + token().slice(0, 12), items: [key]});
    const response = i < correct ? q.answer : q.options.map(o => o.label ?? o).find(l => l !== q.answer);
    const {value} = await api('rankings/answers', cookie, {round: round.round, key, response});
    assert.equal(value.status, 'counted');
  }
}

async function page(hash, cookie = '', mode = 'host') {
  const {document, window: dom} = parseHTML(html);
  Object.defineProperty(document, 'compatMode', {value: 'CSS1Compat'});
  const calls = [], view = {cookie};
  const location = {protocol: mode === 'disk' ? 'file:' : 'https:', origin, hash, href: origin + '/' + hash, search: '',
    replace(h) { this.hash = h; }, reload() { view.reload = true; }, assign(url) { view.assigned = url; }};
  const values = new Map();
  const window = {
    document, location, console, AbortController, TextDecoder, URL, crypto,
    history: {replaceState: (_, __, url) => { location.hash = new URL(url, origin).hash; }},
    addEventListener() {}, removeEventListener() {}, scrollTo() {}, scrollY: 0, clearTimeout,
    setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
    localStorage: {getItem: k => values.get(k), setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k)},
    async fetch(url, opts = {}) {
      const path = new URL(url, origin + '/').pathname + new URL(url, origin + '/').search;
      calls.push(path);
      const headers = {...opts.headers, origin};
      if (opts.credentials !== 'omit') headers.cookie = view.cookie;
      const res = await app.fetch(new Request(origin + path, {...opts, headers}));
      if (res.headers.has('set-cookie')) view.cookie = res.headers.get('set-cookie').split(';')[0];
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
  return Object.assign(view, {QL, $, text, click, confirm, calls, document, location});
}

// Seed: 学员甲 7/10 (exactly 70%), 学员丙 6/10, 学员戊 10/10 then opts out.
const jia = await register('学员甲'), bing = await register('学员丙'), wu = await register('学员戊');
const longName = '很长的用户名_' + 'x'.repeat(20);
const tall = await register(longName);
await score(jia, 7, 3); await score(bing, 6, 4); await score(wu, 10, 0); await score(tall, 9, 1);
const wuSettings = (await api('rankings/settings', wu)).value;
await api('rankings/settings', wu, {enabled: false, version: wuSettings.version});

// 1. Guest on the account site, on Pages and offline: practice works, no ranking request is made.
for (const mode of ['host', 'pages', 'disk']) {
  const guest = await page('#rankings', '', mode);
  assert.match(guest.text(), /排行榜只在账号站登录后显示/);
  assert.equal(guest.calls.some(p => p.includes('/api/rankings')), false, mode + ' made a ranking request');
  assert.equal(guest.document.querySelector('.ranking-table'), null);
  assert.ok(guest.QL.quiz.start({courses: ['mao'], limit: 1}), 'guests can still practise');
}

// 2. A participating account sees real usernames and its own position.
const viewer = await page('#rankings', jia);
await until(() => viewer.document.querySelector('.ranking-table'), 'accuracy table');
const rows = () => [...viewer.document.querySelectorAll('.ranking-table tbody tr')].map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent.trim()));
assert.deepEqual(rows().map(r => r[1]), [longName, '学员甲 我', '学员丙']);
assert.deepEqual(rows()[1].slice(2), ['70.00%', '7', '10']);
assert.match(viewer.text(), /你的名次：第 2 名/);
assert.doesNotMatch(viewer.text(), /学员戊/);
viewer.click('[data-act="rank-tab"][data-arg="volume"]');
await until(() => viewer.text().includes('全站刷题量榜') && viewer.document.querySelector('.ranking-table th')?.textContent === '名次' && rows().length === 2, 'volume table');
assert.deepEqual(rows().map(r => r.slice(0, 2)), [['1', '学员甲 我'], ['1', longName]]);

// 3. Practice with scoring: the answer is saved privately and then confirmed by the server.
viewer.QL.quiz.start({courses: ['mao'], types: ['single_choice'], limit: 2, order: 'seq'});
await until(() => viewer.QL.quiz.round.rk?.id, 'round registered');
const q = viewer.QL.quiz.current();
viewer.QL.quiz.answer(q.answer);
viewer.location.hash = '#quiz'; viewer.QL.render();
await until(() => { viewer.QL.render(true); return viewer.text().includes('已计入排名'); }, 'counted badge');
assert.equal((await api('rankings/accuracy?bankId=mao', jia)).value.me.attempts, 11);

// 4. Leaving the rankings from the page removes the account at once; the other account sees the change.
viewer.location.hash = '#rankings'; viewer.QL.render();
viewer.click('[data-act="rank-toggle"]');
await viewer.confirm();
await until(() => viewer.text().includes('当前：已退出排行榜'), 'switch updated');
assert.equal((await api('rankings/accuracy?bankId=mao', bing)).value.rows.some(r => r.username === '学员甲'), false);
await until(() => viewer.text().includes('你已关闭参榜'), 'own status updated');
// An answer while away is not counted.
viewer.QL.quiz.next();
const away = viewer.QL.quiz.current();
viewer.QL.quiz.answer(away.answer);
viewer.location.hash = '#quiz'; viewer.QL.render(true);
assert.match(viewer.text(), /未参与排行榜，个人练习已保存/);
assert.equal((await api('rankings/accuracy?bankId=mao', jia)).value.me.attempts, 11);

// 5. Below the threshold and opted out.
const below = await page('#rankings', bing);
below.click('[data-act="rank-tab"][data-arg="volume"]');
await until(() => below.text().includes('总正确率未达 70%'), 'below threshold reason');
assert.match(below.text(), /6 \/ 10 = 60\.00%/);
const out = await page('#rankings', wu);
await until(() => out.text().includes('你已关闭参榜'), 'opted out reason');
assert.ok(out.document.querySelector('.ranking-table'), 'opted-out users can still read boards');

// 6. First-time notice before scoring, with a direct opt-out.
const fresh = await register('新同学', false);
const newcomer = await page('#rankings', fresh);
await until(() => newcomer.text().includes('默认参与排行榜，其他登录用户可以看到你的账号用户名和榜单成绩'), 'notice');
newcomer.QL.quiz.start({courses: ['mao'], limit: 1});
await wait(50);
assert.equal(newcomer.QL.quiz.round.rk, undefined, 'no scoring round before the notice is acknowledged');
newcomer.click('[data-act="rank-ack"]');
await until(() => newcomer.QL.quiz.round.rk?.id, 'round after acknowledgement');

// Submit an entire sheet of drafts at once, without waiting for the round registration.
const sheet = await page('#quiz', fresh);
const current = sheet.QL.quiz.start({courses: ['mao'], types: ['single_choice'], limit: 3});
for (const key of current.items) sheet.QL.quiz.setDraft(key, [sheet.QL.catalog.question(key).answer]);
assert.equal(sheet.QL.quiz.finish().correct, 3);
await until(() => sheet.calls.some(path => /rankings\/rounds\/[^/]+\/finish$/.test(path)), 'finish after scoring');
assert.equal((await api('rankings/accuracy?bankId=mao', fresh)).value.me.attempts, 3);

// 7. Signing out reloads the page and clears the board.
viewer.location.hash = '#account'; viewer.QL.render();
assert.match(viewer.text(), /当前：已退出排行榜/, 'the account page shows the same switch');
viewer.click('[data-act="logout"]');
await until(() => viewer.reload, 'reload after logout');
console.log('Rankings DOM flow passed: guest, Pages, offline, participating, scoring, opt-out, below threshold, notice and logout.');
app.close();
