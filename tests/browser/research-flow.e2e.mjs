// The research acceptance flow, end to end in this host (the cloud build), with synthetic
// data in a temporary app: two accounts, Chinese and English papers, BibTeX with same-title
// papers of different DOIs, page-7 marks quoted into a linked Markdown document, two windows
// editing one document, the annotated PDF, a chunked large upload and an oversized one,
// single-paper and whole-library backups restored into a blank account, and isolation.
// Every file the page saves is counted: research never triggers a practice backup.
//   PATH=<venv>/bin:$PATH OMNI=../Omni node --test tests/browser/research-flow.e2e.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cloud, research, put, open, settle, practice, makePdf, makeLargePdf, origin } from './research-cloud.mjs';

const items = async page => (await research(page, 'items')).items;
const count = async (page, kind) => (await items(page)).filter(i => i.kind === kind).length;
async function until(fn, what, tries = 60) {
  for (let i = 0; i < tries; i++) { if (await fn()) return; await new Promise(r => setTimeout(r, 250)); }
  assert.fail('timed out: ' + what);
}
async function selectText(page, n, phrase) {
  await page.locator(`.rs-page[data-page="${n}"] .textLayer span`, { hasText: phrase }).first().waitFor({ timeout: 15000 });
  await page.evaluate(([n, text]) => {
    const span = [...document.querySelectorAll(`.rs-page[data-page="${n}"] .textLayer span`)].find(s => s.textContent.includes(text));
    const node = span.firstChild, start = node.textContent.indexOf(text);
    const range = document.createRange();
    range.setStart(node, start); range.setEnd(node, start + text.length);
    document.getSelection().removeAllRanges(); document.getSelection().addRange(range);
    span.closest('.rs-pdf__pages').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  }, [n, phrase]);
  await page.locator('.rs-selmenu:not([hidden])').waitFor();
}
async function importPdf(page, file) {
  const before = await count(page, 'paper');
  await open(page, '#research/library');
  await page.locator('.rs-root [data-act=pdf]').waitFor({ timeout: 20000 });
  const chooser = page.waitForEvent('filechooser');
  await page.locator('[data-act=pdf]').click();
  await (await chooser).setFiles(file);
  return before;
}
async function saveOf(page, click, pattern) {
  const download = page.waitForEvent('download');
  await click();
  const file = await download;
  assert.match(file.suggestedFilename(), pattern);
  return readFileSync(await file.path());
}

test('research acceptance flow in the cloud host', { timeout: 420000 }, async t => {
  const { account, dir } = await cloud(t);
  const a = await account('流程甲');
  const { page, errors, downloads, context } = a;
  await page.goto(origin + '/omni/#research');
  await page.locator('.rs-root').waitFor({ timeout: 20000 });
  const quiz = await practice(page);

  // 01 Import an English PDF: title and DOI are read from the file.
  await importPdf(page, makePdf(dir, 10, 'Synthetic Krill Acoustics Study', 'english.pdf'));
  await until(async () => (await count(page, 'paper')) === 1, 'English paper');
  const english = (await items(page)).find(i => i.kind === 'paper');
  assert.equal(english.title, 'Synthetic Krill Acoustics Study');
  assert.equal((await research(page, 'items/' + english.id)).body.doi, '10.5555/omni.test.2026');

  // 02 A Chinese paper, then global search in Chinese, by DOI and by several words.
  await put(page, 'paper-zh-0001', { kind: 'paper', title: '南极磷虾声学散射的季节变化', body: { doi: '10.5555/omni.zh.2026', authors: ['张三'], year: 2026, tags: ['声学'] } });
  const hits = async q => (await research(page, 'search?q=' + encodeURIComponent(q))).map(h => h.id);
  assert.ok((await hits('磷虾')).includes('paper-zh-0001'));
  assert.ok((await hits('10.5555/omni.test.2026')).includes(english.id));
  assert.ok((await hits('krill acoustics')).includes(english.id));

  // 03 BibTeX: two papers with one title and different DOIs stay two papers.
  const bib = join(dir, 'refs.bib');
  writeFileSync(bib, `@article{a1, title={Shared Title Survey}, author={Lovelace, Ada}, year=2024, doi={10.5555/shared.one}}
@article{a2, title={Shared Title Survey}, author={Hopper, Grace}, year=2025, doi={10.5555/shared.two}}`);
  await open(page, '#research/library');
  let chooser = page.waitForEvent('filechooser');
  await page.locator('[data-act=bib-in]').click();
  await (await chooser).setFiles(bib);
  await until(async () => (await items(page)).filter(i => i.kind === 'paper' && i.title === 'Shared Title Survey').length === 2, 'two same-title papers');

  // 11 Import a Markdown document under the English paper.
  writeFileSync(join(dir, 'reading.md'), '# Reading log\n\nEnergy $E = mc^2$.\n');
  await open(page, `#research/paper/${english.id}/notes`);
  chooser = page.waitForEvent('filechooser');
  await page.locator('.rs-pad [data-act=import]').click();
  await (await chooser).setFiles(join(dir, 'reading.md'));
  await until(async () => (await count(page, 'doc')) === 1, 'Markdown document');
  const doc = (await items(page)).find(i => i.kind === 'doc');

  // 05-07, 09 Page 7: highlight and underline, then quote into the Markdown document in the split pane.
  await open(page, `#research/paper/${english.id}/read`);
  await page.locator('.rs-reader[data-ready]').waitFor({ timeout: 20000 });
  await page.locator('input[data-page]').fill('7');
  await page.locator('input[data-page]').press('Enter');
  await page.waitForFunction(() => document.querySelector('input[data-page]').value === '7');
  await selectText(page, 7, 'Krill swarms scatter sound');
  await page.locator('.rs-selmenu [data-hl=yellow]').click();
  await page.locator('.rs-page[data-page="7"] .rs-hl--highlight').first().waitFor();
  await selectText(page, 7, 'strongly at 120 kHz');
  await page.locator('.rs-selmenu [data-sel=underline]').click();
  await page.locator('.rs-page[data-page="7"] .rs-hl--underline').first().waitFor();
  const picker = page.locator('.rs-notes-pane [data-note]');
  await picker.selectOption(doc.id);
  await page.locator('.rs-notes-pane .rs-source').waitFor();
  await selectText(page, 7, 'Krill swarms scatter sound');
  await page.locator('.rs-selmenu [data-sel=quote]').click();
  await page.locator('.rs-notes-pane .rs-save[data-state=saved]').waitFor({ timeout: 10000 });
  await until(async () => /Krill swarms scatter sound/.test((await research(page, 'items/' + doc.id)).body.text), 'quote saved');
  const marks = async pg => (await Promise.all((await items(pg)).filter(i => i.kind === 'annotation').map(i => research(pg, 'items/' + i.id)))).map(m => m.body.type);
  const markTypes = await marks(page);
  assert.ok(markTypes.includes('highlight') && markTypes.includes('underline'), markTypes.join(','));

  // 15 The annotated PDF is one file; the reader state survives a reload (06).
  await page.locator('.rs-pager [data-act=next]').click();
  await page.waitForFunction(() => document.querySelector('input[data-page]').value === '8');
  const annotated = await saveOf(page, () => page.locator('.rs-reader__bar [data-act=export-pdf]').click(), /(批注版|annotated)\.pdf$/);
  assert.equal(annotated.subarray(0, 5).toString(), '%PDF-');
  await settle(page);
  await page.reload();
  await page.locator('.rs-reader[data-ready]').waitFor({ timeout: 20000 });
  await page.waitForFunction(() => document.querySelector('input[data-page]').value === '8');

  // 09 Two windows edit the same document: the stale window gets a conflict, never overwrites.
  const other = await context.newPage();
  other.on('pageerror', e => errors.push(e.message));
  await other.goto(origin + '/omni/#research/doc/' + doc.id);
  await other.locator('.rs-editor .rs-source').waitFor({ timeout: 20000 });
  await open(page, '#research/doc/' + doc.id);
  await page.locator('.rs-editor .rs-source').waitFor();
  await page.locator('.rs-editor .rs-source').evaluate(el => { el.focus(); el.selectionStart = el.selectionEnd = el.value.length; });
  await page.locator('.rs-editor .rs-source').pressSequentially('\nFirst window line.', { delay: 1 });
  await until(async () => /First window line/.test((await research(page, 'items/' + doc.id)).body.text), 'first window saved');
  await other.locator('.rs-editor .rs-source').evaluate(el => { el.focus(); el.selectionStart = el.selectionEnd = el.value.length; });
  await other.locator('.rs-editor .rs-source').pressSequentially('\nStale window line.', { delay: 1 });
  await other.locator('.rs-conflict:not([hidden])').waitFor({ timeout: 10000 });
  await other.locator('.rs-conflict [data-act=theirs]').click();
  await other.locator('dialog[open] button[value=ok]').click(); // confirms dropping this window's edit
  await other.waitForFunction(() => /First window line/.test(document.querySelector('.rs-editor .rs-source').value));
  await settle(other);
  const text = (await research(page, 'items/' + doc.id)).body.text;
  assert.match(text, /First window line/);
  assert.doesNotMatch(text, /Stale window line/);
  await other.close();

  // 17-20 Notebook in the cloud: real Pyodide runs pandas, NumPy and Matplotlib; the figure is
  // saved while the cell still runs and survives a reload mid-run; .ipynb keeps attachments.
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  await put(page, 'nbk-flow-0001', { kind: 'notebook', title: 'Flow notebook', parent: english.id, body: { links: [english.id], notebook: {
    nbformat: 4, nbformat_minor: 5, metadata: { kernelspec: { name: 'python3', display_name: 'Python 3' } }, cells: [
      { id: 'md1', cell_type: 'markdown', metadata: {}, source: 'Dot: ![dot](attachment:dot.png)', attachments: { 'dot.png': { 'image/png': png } } },
      { id: 'c1', cell_type: 'code', metadata: {}, execution_count: null, outputs: [], source: [
        'import io, time, pandas as pd, numpy as np, matplotlib.pyplot as plt',
        'df = pd.read_csv(io.StringIO("depth,sv\\n10,-80\\n20,-72\\n30,-75"))',
        'print("max", df.sv.max())',
        'plt.plot(df.depth, df.sv); plt.show()',
        'print("figure shown", flush=True)',
        't0 = time.time()',
        'while time.time() - t0 < 3:',
        '    sum(i * i for i in range(2000))',
        'print("finished")'].join('\n') }] } } });
  await open(page, '#research/notebook/nbk-flow-0001');
  await page.locator('.rs-cell--code textarea').first().waitFor({ timeout: 20000 });
  await page.locator('.rs-cell--md img, .rs-cell img[alt=dot]').first().waitFor();
  assert.equal(await page.locator('.rs-outputs .rs-out').count(), 0, 'opening runs nothing');
  await page.locator('.rs-cell--code textarea').first().click(); // the toolbar runs the focused cell
  await page.locator('.rs-nb-bar [data-act=run]').click();
  await page.locator('.rs-out--rich img').first().waitFor({ timeout: 240000 });
  await page.locator('.rs-nb-head [data-save][data-state=running-saved]').waitFor({ timeout: 10000 });
  page.once('dialog', d => d.accept());
  await page.reload();
  await page.locator('.rs-cell--code textarea').first().waitFor({ timeout: 20000 });
  await page.locator('.rs-out--rich img').first().waitFor();
  await page.locator('[data-interrupted]').waitFor();
  assert.match(await page.locator('.rs-cell--code .rs-outputs').first().innerText(), /max -72/);
  await page.locator('.rs-cell--code textarea').first().click(); // the toolbar runs the focused cell
  await page.locator('.rs-nb-bar [data-act=run]').click();
  await page.locator('.rs-cell--code .rs-outputs', { hasText: 'finished' }).waitFor({ timeout: 120000 });
  await page.locator('.rs-nb-head [data-save][data-state=saved]').waitFor({ timeout: 10000 });
  const stored = (await research(page, 'items/nbk-flow-0001')).body.notebook.cells;
  assert.ok(stored[1].outputs.some(o => o.data?.['image/png']));
  const ipynb = JSON.parse(await saveOf(page, () => page.locator('.rs-nb-head [data-act=export], [data-act=export]').first().click(), /\.ipynb$/));
  assert.equal(ipynb.cells[0].attachments['dot.png']['image/png'], png);
  assert.ok(ipynb.cells[1].outputs.some(o => o.data?.['image/png']));

  // 22 A 6 MiB PDF goes through the host in resumable chunks; a 17 MiB one is refused up front.
  const chunks = [];
  page.on('request', r => { if (/\/api\/research\/uploads\//.test(r.url()) && r.method() === 'PUT') chunks.push(r.url()); });
  let before = await importPdf(page, makeLargePdf(dir, 'Large Chunked Paper', 6));
  await until(async () => (await count(page, 'paper')) === before + 1, 'large paper');
  assert.equal(chunks.length, 2, 'two 4 MiB chunks');
  const usage = await research(page, 'usage');
  assert.equal(usage.uploads_pending, 0);
  before = await importPdf(page, makeLargePdf(dir, 'Too Large Paper', 17));
  await page.locator('dialog.rs-sheet, .rs-toast, .toast').first().waitFor({ timeout: 15000 });
  await settle(page);
  assert.equal(await count(page, 'paper'), before, 'no empty paper after a refused upload');
  await page.keyboard.press('Escape');

  // 13, 23 Single-paper and whole-library backups.
  await open(page, `#research/paper/${english.id}`);
  // A backup that fits one file is a plain <a download> navigation to the export address; this
  // harness answers requests through page.route, where Chromium cancels navigation downloads,
  // so the address the button opens is captured and fetched.
  const backup = async selector => {
    await page.evaluate(() => {
      window.__backupHrefs = [];
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (this.href.includes('/api/research/export')) window.__backupHrefs.push(this.href); else click.call(this);
      };
    });
    await page.locator(selector).click();
    await page.waitForFunction(() => window.__backupHrefs.length === 1);
    return page.evaluate(async () => {
      const href = window.__backupHrefs[0];
      const r = await fetch(href);
      return { href, status: r.status, name: r.headers.get('content-disposition'), bytes: [...new Uint8Array(await r.arrayBuffer())] };
    });
  };
  const singleRes = await backup('.panel [data-act=backup]');
  assert.match(singleRes.href, new RegExp('/api/research/export\\?account=\\d{9}&id=' + english.id + '$'));
  await open(page, '#research/manage');
  await page.locator('.panel [data-act=backup]').waitFor();
  const wholeRes = await backup('.panel [data-act=backup]');
  assert.match(wholeRes.href, /\/api\/research\/export\?account=\d{9}$/);
  for (const r of [singleRes, wholeRes]) { assert.equal(r.status, 200); assert.match(r.name, /attachment; filename=".+\.zip"/); }
  const single = Buffer.from(singleRes.bytes), whole = Buffer.from(wholeRes.bytes);
  assert.equal(single.subarray(0, 2).toString(), 'PK');
  assert.ok(whole.length > single.length);
  writeFileSync(join(dir, 'single.zip'), single);
  writeFileSync(join(dir, 'whole.zip'), whole);
  const mine = (await items(page)).map(i => i.id).sort();

  // 21 A second account sees nothing of the first, not even by file hash.
  const b = await account('流程乙');
  await b.page.goto(origin + '/omni/#research');
  await b.page.locator('.rs-root').waitFor({ timeout: 20000 });
  assert.equal((await items(b.page)).length, 0);
  const sha = (await research(page, 'items')).items.find(i => i.kind === 'attachment');
  const shaValue = (await research(page, 'items/' + sha.id)).body.sha256;
  assert.equal(await b.page.evaluate(async s => (await fetch('/api/research/files/' + s, { headers: { 'X-Omni-User': window.omniUser.id } })).status, shaValue), 404);

  // 23 Restore the single-paper backup into the blank account: paper, marks, document and PDF.
  await open(b.page, '#research/manage');
  chooser = b.page.waitForEvent('filechooser');
  await b.page.locator('[data-act=restore]').click();
  await (await chooser).setFiles(join(dir, 'single.zip'));
  await b.page.locator('dialog.rs-sheet button[value=ok]').click();
  await until(async () => (await count(b.page, 'paper')) === 1, 'restored paper');
  assert.deepEqual((await marks(b.page)).sort(), markTypes.sort());
  assert.equal(await count(b.page, 'doc'), 1);
  assert.match((await research(b.page, 'items/' + doc.id)).body.text, /Krill swarms scatter sound/);
  await open(b.page, `#research/paper/${english.id}/read`);
  await b.page.locator('.rs-reader[data-ready]').waitFor({ timeout: 20000 });
  await b.page.locator('.rs-page[data-page="7"] .rs-hl--highlight').first().waitFor({ timeout: 15000 }).catch(async () => {
    await b.page.locator('input[data-page]').fill('7');
    await b.page.locator('input[data-page]').press('Enter');
    await b.page.locator('.rs-page[data-page="7"] .rs-hl--highlight').first().waitFor();
  });

  // The first account is unchanged by all of this, and after reloading.
  await page.reload();
  await page.locator('.rs-root').waitFor({ timeout: 20000 });
  assert.deepEqual((await items(page)).map(i => i.id).sort(), mine);
  assert.equal(await practice(page), quiz, 'practice state untouched');
  for (const list of [downloads, b.downloads]) assert.equal(list.filter(n => /quiz-ledger-backup/.test(n)).length, 0, list.join(','));
  assert.deepEqual(downloads.map(n => n.replace(/^.*\./, '')).sort(), ['ipynb', 'pdf'], downloads.join(','));
  assert.deepEqual(errors, []);
  assert.deepEqual(b.errors, []);
});
