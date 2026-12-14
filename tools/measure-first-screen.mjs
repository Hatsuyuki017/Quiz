// node tools/measure-first-screen.mjs [checkout]   (Playwright + Chromium needed)
// Task 17: what a first online visit downloads before the first question can be
// answered. Serves the given checkout's own server in process (temporary
// database, throwaway key), opens #home in Chromium as a guest, starts a
// 10-question round and counts every response body. Run it on this tree and on
// a checkout of the baseline to compare.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

const root = resolve(process.argv[2] || '.');
const require = createRequire(import.meta.url);
const {chromium} = require('playwright');
const {createApp} = await import(pathToFileURL(resolve(root, 'server/app.mjs')).href);
const {readConfig} = await import(pathToFileURL(resolve(root, 'server/config.mjs')).href);
const origin = 'https://first-screen.invalid';
const app = createApp(':memory:', readConfig({DATA_KEY: randomBytes(32).toString('base64url'), APP_ORIGIN: origin}));
const browser = await chromium.launch();
const results = {};
for (const device of ['desktop', 'mobile']) {
  const context = await browser.newContext(device === 'mobile' ? {viewport: {width: 412, height: 915}, isMobile: true, hasTouch: true} : {viewport: {width: 1280, height: 860}});
  const log = [];
  await context.route(origin + '/**', async route => {
    const req = route.request();
    const res = await app.fetch(new Request(req.url(), {method: req.method(), headers: req.headers(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer()}));
    const body = Buffer.from(await res.arrayBuffer());
    log.push({path: new URL(req.url()).pathname, bytes: body.length});
    await route.fulfill({status: res.status, headers: Object.fromEntries(res.headers), body});
  });
  const page = await context.newPage();
  const t0 = Date.now();
  await page.goto(origin + '/#home');
  await page.waitForFunction(() => window.QL?.app?.isReady() && Object.keys(window.QL.catalog.banks).length > 0);
  await page.evaluate(() => { window.QL.quiz.start({courses: [window.QL.ui.selected[0] || 'mao'], order: 'seq', limit: 10}); location.hash = 'quiz'; });
  await page.locator('#view .qtext').waitFor();
  const ms = Date.now() - t0;
  const banks = log.filter(r => r.path.startsWith('/banks/'));
  results[device] = {requests: log.length, bytes: log.reduce((a, r) => a + r.bytes, 0), msToFirstQuestion: ms,
    bankFiles: banks.map(r => r.path + ' ' + r.bytes), bundleRequested: log.some(r => r.path === '/banks/bundle.js'),
    figuresRequested: log.filter(r => r.path.endsWith('.figures.json')).length};
  await context.close();
}
await browser.close();
app.close();
console.log(JSON.stringify(results, null, 2));
