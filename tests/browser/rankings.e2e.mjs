// Real-browser check (R16, item 24): Chromium drives the account site while every
// request is answered in process by a temporary app instance. No port, no real
// account, no production secret. Needs Playwright and a Chromium build; tools/ci.py
// makes it mandatory (QL_REQUIRE_BROWSER=1), a bare run skips when Playwright is absent.
//   node tests/browser/rankings.e2e.mjs [screenshot-dir]
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createApp } from '../../server/app.mjs';
import { readConfig } from '../../server/config.mjs';
import { token, digest } from '../../server/secrets.mjs';

const require = createRequire(import.meta.url);
let chromium, devices;
try { ({chromium, devices} = require('playwright')); } catch {
  // tools/ci.py sets QL_REQUIRE_BROWSER: there a missing browser is a failure, not a pass.
  if (process.env.QL_REQUIRE_BROWSER === '1') { console.error('Playwright is required (QL_REQUIRE_BROWSER=1) but not installed.'); process.exit(1); }
  console.log('Playwright is not installed; skipped.'); process.exit(0);
}
const shots = process.argv[2];
if (shots) mkdirSync(shots, {recursive: true});
const origin = 'https://quiz-e2e.invalid';
const app = createApp(':memory:', readConfig({DATA_KEY: token(), OWNER_SETUP_HASH: digest(token()), APP_ORIGIN: origin}));
const password = 'Q7' + token().slice(0, 16);
async function api(path, cookie, data) {
  const res = await app.fetch(new Request(origin + '/api/' + path, {method: data === undefined ? 'GET' : 'POST',
    headers: {origin, cookie: cookie || '', 'Content-Type': 'application/json'}, body: data === undefined ? undefined : JSON.stringify(data)}));
  return {value: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] || cookie};
}
const mao = JSON.parse(readFileSync('banks/sizheng/mao.json', 'utf8')).questions.filter(q => q.type === 'single_choice');
async function seed(username, correct, wrong) {
  const {cookie} = await api('register', '', {username, password, school: '北京大学', department: '法学院', major: '法学', grade: '2026级'});
  await api('rankings/settings', cookie, {ack: true});
  for (let i = 0; i < correct + wrong; i++) {
    const q = mao[i], key = 'mao:' + q.id;
    const {value: r} = await api('rankings/rounds', cookie, {nonce: 'e2e' + token().slice(0, 12), items: [key]});
    await api('rankings/answers', cookie, {round: r.round, key, response: i < correct ? q.answer : (q.answer === 'A' ? 'B' : 'A')});
  }
}
await seed('学员乙', 4, 1);
await seed('一个非常非常长的账号用户名_用于检查换行', 8, 2);

const browser = await chromium.launch();
async function session(device, label) {
  const context = await browser.newContext(device ? {...devices[device]} : {viewport: {width: 1280, height: 860}});
  await context.route(origin + '/**', async route => {
    const req = route.request();
    const res = await app.fetch(new Request(req.url(), {method: req.method(), headers: req.headers(),
      body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer()}));
    await route.fulfill({status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer())});
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  return {page, context, errors, label};
}

for (const device of [null, 'Pixel 7']) {
  const {page, context, errors} = await session(device);
  const tag = device ? 'mobile' : 'desktop';
  // Guest: practice is available, rankings are not.
  await page.goto(origin + '/#rankings');
  await page.getByText('排行榜只在账号站登录后显示').waitFor();
  if (shots) await page.screenshot({path: shots + '/' + tag + '-guest.png'});
  // Register in the real form flow is covered elsewhere; sign in through the API and keep the cookie.
  const name = device ? '手机学员' : '桌面学员';
  const {cookie} = await api('register', '', {username: name, password, school: '北京大学', department: '法学院', major: '法学', grade: '2026级'});
  const [cname, cvalue] = cookie.split('=');
  await context.addCookies([{name: cname, value: cvalue, url: origin, secure: true, httpOnly: true}]);
  await page.reload();
  await page.getByText('默认参与排行榜，其他登录用户可以看到你的账号用户名').waitFor();
  await page.getByRole('button', {name: '知道了'}).click();
  // Practise one question from the home page.
  await page.goto(origin + '/#home');
  await page.reload();
  await page.getByRole('button', {name: '开始作答'}).waitFor();
  await page.evaluate(() => { const QL = window.QL; QL.quiz.start({courses: ['mao'], types: ['single_choice'], limit: 3, order: 'seq'}); location.hash = 'quiz'; });
  await page.waitForFunction(() => window.QL.quiz.round?.rk?.id);
  const answer = await page.evaluate(() => window.QL.quiz.current().answer);
  await page.locator('#view .opt[data-arg="' + answer + '"]').click();
  await page.getByRole('button', {name: '提交'}).click();
  await page.getByText('已计入排名').waitFor();
  if (shots) await page.screenshot({path: shots + '/' + tag + '-quiz.png'});
  await page.evaluate(() => { location.hash = 'rankings'; });
  await page.locator('.ranking-table').waitFor();
  const names = await page.locator('.ranking-name').allInnerTexts();
  assert.ok(names.some(n => n.startsWith(name)), names.join());
  assert.ok(names.some(n => n.startsWith('一个非常非常长的账号用户名')));
  if (shots) await page.screenshot({path: shots + '/' + tag + '-accuracy.png', fullPage: true});
  await page.getByRole('tab', {name: '全站刷题量'}).click();
  await page.getByText('全站刷题量榜').first().waitFor();
  if (shots) await page.screenshot({path: shots + '/' + tag + '-volume.png', fullPage: true});
  // Leave the rankings; the switch and the board update.
  page.once('dialog', d => d.accept());
  await page.locator('[data-act="rank-toggle"]').last().click();
  await page.locator('#confirmYes').click();
  await page.getByText('当前：已退出排行榜').waitFor();
  await page.getByText('你已关闭参榜').waitFor();
  if (shots) await page.screenshot({path: shots + '/' + tag + '-opted-out.png', fullPage: true});
  // Re-join.
  await page.locator('[data-act="rank-toggle"]').last().click();
  await page.locator('#confirmYes').click();
  await page.getByText('当前：参与排行榜').waitFor();
  // Item 19: search with the keyboard, open a hit and practise it. No answer is shown in results.
  await page.evaluate(() => { window.QL.quiz.round = null; window.QL.store.setRound(null); location.hash = 'search'; });
  const box = page.locator('#questionSearch');
  await box.waitFor();
  await box.fill('毛概 ' + mao[5].id);
  await box.press('Enter');
  await page.locator('.search-results li').first().waitFor();
  assert.equal(await page.locator('.search-results li strong').first().innerText(), mao[5].id);
  if (shots) await page.screenshot({path: shots + '/' + tag + '-search.png', fullPage: true});
  await page.locator('[data-act="search-practice"]').first().click();
  await page.waitForFunction(id => window.QL.quiz.current()?.id === id, mao[5].id);
  await box.waitFor({state: 'detached'});
  // Narrow screens never scroll the whole page sideways.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 1, tag + ' horizontal overflow ' + overflow);
  assert.deepEqual(errors, []);
  await context.close();
  console.log(tag + ': guest, notice, scoring, boards, opt-out, re-join and search passed');
}
await browser.close();
app.close();
