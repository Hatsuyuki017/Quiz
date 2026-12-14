// Items 04, 05 and 11: rate-limit windows with a fake clock, the mail budget
// (cooldown, caps, pause, uniform reset replies), directory request dedupe,
// queue cap and expiry, and the takedown appeal flow.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config.mjs';
import { token, digest } from '../server/secrets.mjs';
import { limiter, parseOverrides } from '../server/limits.mjs';
import { DIRECTORY_EXPIRE_MS } from '../server/tickets.mjs';

const origin = 'https://budget.test';
const activation = token();
const password = 'budget test passphrase long';
const study = {school: '北京大学', department: '法学院', major: '法学', grade: '2026级'};

function setup(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ql-budget-'));
  let clock = Date.now();
  const outbox = [];
  const config = {...readConfig({DATA_KEY: token(), APP_ORIGIN: origin, OWNER_SETUP_HASH: digest(activation)}),
    clock: () => clock, sendMail: async message => { outbox.push(message); }, ...extra};
  const app = createApp(join(dir, 'ledger.sqlite'), config);
  t.after(() => { app.close(); rmSync(dir, {recursive: true, force: true}); });
  const client = (address = '203.0.113.9') => {
    let cookie = '';
    const send = async (path, data, status = 200) => {
      const res = await app.fetch(new Request(origin + '/api/' + path, {method: data === undefined ? 'GET' : 'POST',
        headers: {origin, cookie, 'Content-Type': 'application/json'}, body: data === undefined ? undefined : JSON.stringify(data)}), address);
      const value = await res.json();
      assert.equal(res.status, status, path + ' ' + JSON.stringify(value).slice(0, 200));
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
      send.headers = res.headers;
      return value;
    };
    return send;
  };
  return {client, outbox, config, tick: ms => { clock += ms; }};
}
const flushMail = () => new Promise(r => setImmediate(r));

test('limiter: Retry-After counts down with the clock, the window resets, overrides apply by budget name', () => {
  let now = 1_000_000;
  const l = limiter({now: () => now, overrides: parseOverrides('{"login":2}')});
  assert.equal(l.hit('login:a', 12), 0);
  assert.equal(l.hit('login:a', 12), 0);
  assert.equal(l.hit('login:a', 12), 600, 'override of 2 wins over the call-site 12');
  now += 450_000;
  assert.equal(l.hit('login:a', 12), 150);
  assert.equal(l.hit('login:b', 12), 0, 'each subject has its own window');
  now += 150_000;
  assert.equal(l.hit('login:a', 12), 0, 'a new window starts after the reset');
  assert.deepEqual(l.stats().login, {allowed: 4, limited: 2});
  assert.throws(() => parseOverrides('{"login":0}'));
  // A restart is a new limiter: in-memory windows are forgotten (documented policy).
  assert.equal(limiter({now: () => now}).hit('login:a', 1), 0);
  const release = l.enter(1);
  assert.equal(l.enter(1), null, 'large bodies share one in-flight budget');
  release();
  assert.ok(l.enter(1));
});

test('HTTP 429 carries Retry-After and a retry time the page can show; one campus address does not lock others out', async t => {
  const s = setup(t);
  const a = s.client('198.51.100.1');
  await a('register', {username: '课堂一', password});
  // Registration counts as the first of 12 attempts for this username.
  for (let i = 0; i < 11; i++) await s.client('198.51.100.1')('login', {username: '课堂一', password: 'wrong password here!'}, 401);
  const limited = await s.client('198.51.100.1')('login', {username: '课堂一', password}, 429);
  assert.ok(limited.retryAfter > 0);
  assert.match(limited.error, /后重试/);
  // Classmates behind the same address still sign in: the per-account budget tripped, not the address.
  const b = s.client('198.51.100.1');
  await b('register', {username: '课堂二', password});
  await s.client('198.51.100.1')('login', {username: '课堂二', password});
  s.tick(600_000);
  await s.client('198.51.100.1')('login', {username: '课堂一', password});
});

test('mail budget: cooldown, no duplicate sends, uniform reset replies, daily caps and a pause switch', async t => {
  // The per-username reset throttle (4 per 10 minutes) is raised here so the mail budget itself is what is tested.
  const s = setup(t, {limits: {forgot: 50}, mailLimits: {cooldownMs: 60000, perRecipient: 3, perAccount: 10, perAddress: 20, daily: 4}});
  const me = s.client();
  await me('register', {username: '收信人', password, email: 'reader@example.test'});
  await flushMail();
  assert.equal(s.outbox.length, 1, 'registration sends one verification');
  // Asking again within a minute does not send again and says when to retry.
  const again = await me('email/request', {email: 'reader@example.test', password}, 429);
  assert.equal(again.retryAfter, 60);
  assert.equal(me.headers.get('retry-after'), '60');
  await flushMail();
  assert.equal(s.outbox.length, 1);
  // Verify, then password reset requests: matching and non-matching get the same reply.
  const code = s.outbox[0].text.split('\n')[2];
  await me('email/confirm', {code});
  s.tick(61000);
  const anon = s.client('192.0.2.7');
  const hit = await anon('reset/request', {username: '收信人', email: 'reader@example.test'});
  const miss = await anon('reset/request', {username: '收信人', email: 'other@example.test'});
  const nobody = await anon('reset/request', {username: '不存在的人', email: 'reader@example.test'});
  assert.deepEqual([hit, miss, nobody], [{ok: true}, {ok: true}, {ok: true}]);
  await flushMail();
  assert.equal(s.outbox.length, 2);
  // Repeating the reset inside the cooldown is accepted but not re-sent.
  assert.deepEqual(await anon('reset/request', {username: '收信人', email: 'reader@example.test'}), {ok: true});
  await flushMail();
  assert.equal(s.outbox.length, 2);
  // Per-recipient cap (3 a day).
  s.tick(61000);
  await anon('reset/request', {username: '收信人', email: 'reader@example.test'});
  s.tick(61000);
  await anon('reset/request', {username: '收信人', email: 'reader@example.test'});
  await flushMail();
  assert.equal(s.outbox.length, 3, 'the fourth mail to one address in a day is not sent');
  // Site-wide daily cap (4) and the pause switch for signed-in verification.
  const other = s.client('192.0.2.8');
  await other('register', {username: '第二人', password, email: 'second@example.test'});
  await flushMail();
  assert.equal(s.outbox.length, 4);
  s.tick(61000);
  const capped = await other('email/request', {email: 'second@example.test', password}, 429);
  assert.match(capped.error, /今日/);
  s.config.mailPaused = true;
  s.tick(86400e3);
  await other('email/request', {email: 'second@example.test', password}, 503);
  // Practice keeps working while mail is paused.
  await other('practice/ops', {uid: (await other('me')).user.uid, revision: 0, ops: [{id: 'paused-op-1', t: s.config.clock(), type: 'note', k: 'mao:q1', text: '照常保存', prev: ''}]});
  assert.equal(s.outbox.length, 4);
});

test('directory requests: one pending request per school, a capped queue with a retry hint, expiry after 60 days', async t => {
  const s = setup(t, {directoryQueueCap: 2});
  const anon = s.client();
  const request = (school, department = '') => ({school, department, message: 'https://www.example.edu.cn/about'});
  const first = await anon('directory/request', request('测试大学甲'), 201);
  assert.ok(first.id);
  const dup = await s.client('192.0.2.50')('directory/request', request(' 测试大学甲 '.trim()), 201);
  assert.deepEqual(dup, {duplicate: true});
  await anon('directory/request', request('测试大学乙'), 201);
  const full = await anon('directory/request', request('测试大学丙'), 503);
  assert.ok(full.retryAfter > 0);
  assert.match(full.error, /稍后再试/);
  // The directory itself is unchanged until the owner approves.
  const directory = await anon('directory');
  assert.ok(!JSON.stringify(directory).includes('测试大学甲'));
  // Unhandled requests expire and free the queue.
  s.tick(DIRECTORY_EXPIRE_MS + 1000);
  await anon('directory/request', request('测试大学丙'), 201);
  const owner = s.client();
  await owner('activate', {...study, username: '站长', password, activation});
  const open = (await owner('tickets')).open.filter(x => x.category === 'directory');
  assert.deepEqual(open.map(x => x.title), ['测试大学丙']);
});

test('takedown appeal: only the author of a taken-down bank can appeal, once at a time; the owner decides with an audit record', async t => {
  const s = setup(t);
  const owner = s.client();
  await owner('activate', {...study, username: '站长', password, activation});
  const author = s.client(), stranger = s.client();
  await author('register', {username: '作者', password});
  await stranger('register', {username: '路人', password});
  const bank = {schema: 'quiz-ledger/bank@1', id: 'appeal-bank', course: {code: 'AP101', title: '申诉课', institution: '北京大学', term: '2026-spring'},
    units: [{id: 'u1', title: '一'}], questions: [{id: 'q1', type: 'true_false', unit: 'u1', question: '判断', answer: true}]};
  const {id} = await author('banks', bank, 201);
  const v = (await author('banks')).find(b => b.id === id).version;
  await author('banks/' + id + '/submit', {school: '北京大学', signed: false, version: v});
  const item = (await owner('owner/queue')).find(q => q.id === id);
  await owner('owner/review/' + id, {decision: 'approved', submitted: item.submitted, version: item.version});
  const publicId = (await author('banks')).find(b => b.id === id).publicId;
  assert.match(publicId, /^public-/);
  await author('tickets', {category: 'appeal', bank: publicId, message: '尚未下架'}, 404);
  await owner('owner/public/' + publicId + '/takedown', {reason: '版权待核实'});
  const mine = (await author('banks')).find(b => b.id === id);
  assert.equal(mine.takedown, '版权待核实');
  await stranger('tickets', {category: 'appeal', bank: publicId, message: '我想申诉'}, 404);
  await author('tickets', {category: 'appeal', bank: publicId, message: '已获授权，附证明链接'}, 201);
  await author('tickets', {category: 'appeal', bank: publicId, message: '再次申诉'}, 409);
  const appeal = (await owner('tickets')).open.find(x => x.category === 'appeal');
  assert.equal(appeal.question, '版权待核实');
  await owner('owner/tickets', {id: appeal.id, state: 'resolved', reply: '核实通过，已恢复'});
  await owner('owner/public/' + publicId + '/restore', {});
  const log = (await owner('owner/audit')).map(e => e.action);
  for (const action of ['public.takedown', 'appeal.create', 'appeal.resolved', 'public.restore']) assert.ok(log.includes(action), action);
  assert.equal((await author('banks')).find(b => b.id === id).takedown, undefined);
});
