// Real-browser check of the Omni research workspace inside this host (P0-2, P1-3).
// Research and practice share one document here, so this test counts every download
// and snapshots the practice state while research controls are used.
// Every request is answered in process by a temporary app with a temporary research
// directory; nothing leaves the machine. Needs Playwright with Chrome, python3 ≥ 3.11
// with `cryptography` on PATH (the research worker), and the Omni checkout that built
// server/omni and server/research (OMNI=<path>, default ../Omni) for its PDF fixture.
//   PATH=<venv>/bin:$PATH node --test tests/browser/research.e2e.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { createApp } from '../../server/app.mjs';
import { readConfig } from '../../server/config.mjs';
import { token, digest } from '../../server/secrets.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const omni = resolve(process.env.OMNI || '../Omni');
const origin = 'https://research-e2e.invalid';
const password = 'Q7' + token().slice(0, 16);

function makePdf(dir, pages = 10, title = 'Synthetic Krill Acoustics Study') {
  const file = join(dir, 'paper.pdf');
  execFileSync('python3', [join(omni, 'tests/make_pdf.py'), file, String(pages), title]);
  return file;
}

async function cloud(t) {
  const dir = mkdtempSync(join(tmpdir(), 'research-e2e-'));
  const config = readConfig({ DATA_KEY: token(), OWNER_SETUP_HASH: digest(token()), APP_ORIGIN: origin });
  config.researchDir = join(dir, 'research');
  const app = createApp(join(dir, 'ledger.sqlite'), config);
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(async () => { await browser.close(); app.close(); rmSync(dir, { recursive: true, force: true }); });
  const call = async (path, cookie, data) => {
    const res = await app.fetch(new Request(origin + '/api/' + path, { method: data === undefined ? 'GET' : 'POST',
      headers: { origin, cookie: cookie || '', 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) }));
    return { value: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] || cookie };
  };
  async function account(username) {
    const { cookie, value } = await call('register', '', { username, password, school: '北京大学', department: '法学院', major: '法学', grade: '2026级' });
    assert.ok(cookie, JSON.stringify(value));
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true });
    await context.route('**/*', async route => {
      const req = route.request();
      if (!req.url().startsWith(origin + '/')) return route.abort();
      const res = await app.fetch(new Request(req.url(), { method: req.method(), headers: req.headers(),
        body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer() }));
      await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
    });
    const [name, value2] = cookie.split('=');
    await context.addCookies([{ name, value: value2, url: origin, secure: true, httpOnly: true }]);
    // Every file the page tries to save: browser downloads and anchor clicks with a download name.
    await context.addInitScript(() => {
      window.__saves = [];
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download')) window.__saves.push(this.download); return click.call(this); };
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [], downloads = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    page.on('download', d => downloads.push(d.suggestedFilename()));
    return { page, context, errors, downloads, dir };
  }
  return { account, dir };
}

const research = (page, path, init) => page.evaluate(async ([p, i]) => {
  const r = await fetch('/api/research/' + p, { ...i, headers: { 'Content-Type': 'application/json', 'X-Omni-User': window.omniUser?.id || '' } });
  return r.status === 204 ? null : r.json();
}, [path, init || {}]);
const put = (page, id, entry) => research(page, 'items/' + id, { method: 'PUT', body: JSON.stringify({ version: 0, ...entry }) });

async function open(page, hash) {
  await page.evaluate(h => { location.hash = h; }, hash);
}
async function settle(page) { await page.waitForTimeout(1500); }

// Practice state that research must never touch.
const practice = page => page.evaluate(() => JSON.stringify({
  round: window.QL.quiz.round ? { index: window.QL.quiz.round.index, items: window.QL.quiz.round.items, answers: window.QL.quiz.round.answers || null } : null,
  saved: window.QL.store.round(),
  history: window.QL.store.history ? window.QL.store.history().length : null
}));

test('research exports save exactly one file each, and nothing from practice', { timeout: 180000 }, async t => {
  const { account } = await cloud(t);
  const { page, errors, downloads } = await account('科研导出');
  await page.goto(origin + '/omni/#research');
  await page.locator('.rs-root').waitFor({ timeout: 20000 });
  const before = await practice(page);

  await put(page, 'doc-export-plain', { kind: 'doc', title: 'Plain doc', body: { text: '# Plain\n\n$E=mc^2$' } });
  await open(page, '#research/doc/doc-export-plain');
  await page.locator('.rs-editor [data-act=export]').click();
  await settle(page);
  assert.deepEqual(downloads, ['Plain doc.md']);
  assert.deepEqual(await page.evaluate(() => window.__saves), ['Plain doc.md']);

  // Markdown with an image is one .zip.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const sha = await page.evaluate(async bytes => {
    const r = await fetch('/api/research/files', { method: 'POST', headers: { 'Content-Type': 'image/png', 'X-Omni-User': window.omniUser.id }, body: new Uint8Array(bytes) });
    return (await r.json()).sha256;
  }, [...png]);
  await put(page, 'doc-export-image', { kind: 'doc', title: 'Image doc', body: { text: '![dot](omni-file:' + sha + ')' } });
  await open(page, '#research/doc/doc-export-image');
  await page.locator('.rs-editor .rs-source').waitFor();
  await page.waitForFunction(() => document.querySelector('.rs-editor .rs-source').value.includes('omni-file'));
  await page.locator('.rs-editor [data-act=export]').click();
  await settle(page);
  assert.deepEqual(downloads, ['Plain doc.md', 'Image doc.zip']);

  // A notebook is one .ipynb, and importing never runs it.
  await put(page, 'nbk-export-1', { kind: 'notebook', title: 'Exported', body: { notebook: { nbformat: 4, nbformat_minor: 5, metadata: {},
    cells: [{ id: 'c1', cell_type: 'code', metadata: {}, execution_count: null, outputs: [], source: 'print(1)' }] } } });
  await open(page, '#research/notebook/nbk-export-1');
  await page.locator('.rs-nb-head [data-act=export], [data-act=export]').first().click();
  await settle(page);
  assert.deepEqual(downloads, ['Plain doc.md', 'Image doc.zip', 'Exported.ipynb']);
  assert.equal(downloads.filter(n => /quiz-ledger-backup/.test(n)).length, 0);

  // The conflict banner's "save a copy" shares the practice "copy" action name.
  await open(page, '#research/doc/doc-export-plain');
  await page.locator('.rs-editor .rs-source').waitFor();
  await page.locator('.rs-conflict [data-act=copy]').evaluate(b => { b.closest('.rs-conflict').hidden = false; });
  assert.equal(await practice(page), before);
  assert.deepEqual(errors, []);
});

for (const mode of ['not started', 'in progress', 'paused']) {
  test(`PDF reader paging leaves practice untouched (${mode})`, { timeout: 240000 }, async t => {
    const { account, dir } = await cloud(t);
    const { page, errors, downloads } = await account('读者' + mode.length);
    await page.goto(origin + '/omni/#practice');
    await page.waitForFunction(() => window.QL?.app?.isReady?.());
    if (mode !== 'not started') {
      await page.evaluate(async () => {
        await window.QL.catalog.load('mao');
        window.QL.quiz.start({ courses: ['mao'], types: ['single_choice'], limit: 4, order: 'seq' });
        location.hash = 'quiz';
      });
      await page.waitForFunction(() => window.QL.quiz.round && document.querySelector('#view .opt'));
      const answer = await page.evaluate(() => window.QL.quiz.current().answer);
      await page.locator('#view .opt[data-arg="' + answer + '"]').first().click();
      await page.locator('[data-act=submit]').first().click().catch(() => {});
      await page.waitForTimeout(500);
      await page.locator('[data-act=next]').first().click();
      await page.waitForFunction(() => window.QL.quiz.round.index === 1);
      if (mode === 'paused') { await page.reload(); await page.waitForFunction(() => window.QL?.app?.isReady?.() && window.QL.quiz.round); }
    }
    const before = await practice(page);
    if (mode !== 'not started') assert.notEqual(JSON.parse(before).round, null);

    await open(page, '#research/library');
    await page.locator('.rs-root').waitFor({ timeout: 20000 });
    const chooser = page.waitForEvent('filechooser');
    await page.locator('[data-act=pdf]').click();
    await (await chooser).setFiles(makePdf(dir));
    await page.locator('.rs-row').first().waitFor({ timeout: 15000 });
    const id = await page.evaluate(async () => (await (await fetch('/api/research/items', { headers: { 'X-Omni-User': window.omniUser.id } })).json()).items.find(i => i.kind === 'paper').id);
    await open(page, `#research/paper/${id}/read`);
    await page.locator('.rs-reader[data-ready]').waitFor({ timeout: 20000 });
    await page.locator('input[data-page]').fill('7');
    await page.locator('input[data-page]').press('Enter');
    await page.waitForFunction(() => document.querySelector('input[data-page]').value === '7');
    await page.locator('.rs-pager [data-act=next]').click();
    await page.waitForFunction(() => document.querySelector('input[data-page]').value === '8');
    await page.locator('.rs-pager [data-act=prev]').click();
    await page.locator('.rs-pager [data-act=prev]').click();
    await page.waitForFunction(() => document.querySelector('input[data-page]').value === '6');
    await page.locator('.rs-pdf__pages').focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Enter');
    await page.keyboard.press('1');
    await settle(page);
    assert.equal(await practice(page), before, 'practice round, saved round and history are unchanged');
    assert.deepEqual(downloads, []);
    assert.deepEqual(errors, []);
    // Back in practice, the round continues where it was.
    if (mode !== 'not started') {
      await open(page, '#quiz');
      await page.waitForFunction(() => document.querySelector('#view .opt'));
      assert.equal(await page.evaluate(() => window.QL.quiz.round.index), 1);
    }
  });
}

test('the practice shortcuts still work after visiting research', { timeout: 120000 }, async t => {
  const { account } = await cloud(t);
  const { page, errors } = await account('快捷键');
  await page.goto(origin + '/omni/#research');
  await page.locator('.rs-root').waitFor({ timeout: 20000 });
  await page.evaluate(async () => {
    await window.QL.catalog.load('mao');
    window.QL.quiz.start({ courses: ['mao'], types: ['single_choice'], limit: 3, order: 'seq' });
    location.hash = 'quiz';
  });
  await page.waitForFunction(() => document.querySelector('#view .opt'));
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => window.QL.quiz.round.index === 1);
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => window.QL.quiz.round.index === 0);
  await page.locator('[data-act=next]').first().click();
  await page.waitForFunction(() => window.QL.quiz.round.index === 1);
  assert.deepEqual(errors, []);
});
