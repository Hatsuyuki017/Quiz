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
import { cloud, research, put, open, settle, practice, makePdf, origin } from './research-cloud.mjs';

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
