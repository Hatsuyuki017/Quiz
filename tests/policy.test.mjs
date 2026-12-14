// Item 07: the route inventory is a regression suite. Guest, A, B, owner and an
// expired session are checked against every declared route; undeclared routes fail.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config.mjs';
import { token, digest } from '../server/secrets.mjs';
import { routes, policyFor } from '../server/policy.mjs';

const origin = 'https://policy.test';
const activation = token();
const form = {password: 'Q7' + token().slice(0, 16), school: '北京大学', department: '法学院', major: '法学', grade: '2026级'};
const zero = '00000000-0000-4000-8000-000000000000';
// One representative path per declared route.
const samples = {
  'research.get':'/api/research/items', 'research.post':'/api/research/collect',
  'research.put':'/api/research/items/doc-sample', 'research.delete':'/api/research/items/doc-sample',
  'asset': '/index.html', 'health': '/api/health', 'health.ready': '/api/ready', 'directory': '/api/directory',
  'public.list': '/api/public', 'public.detail': '/api/public/public-' + zero, 'public.versions': '/api/public/public-' + zero + '/versions',
  'omni.agent': '/api/omni/agent',
  'reset': '/api/reset/request', 'auth': '/api/login', 'omni.callback': '/api/omni/outlook/callback', 'omni.certificate': '/api/omni/outlook/certificate.cer',
  'auth.logout': '/api/logout', 'account.me': '/api/me', 'directory.request': '/api/directory/request', 'account.avatar': '/api/account/avatar',
  'account.email': '/api/email/request', 'account.password': '/api/account/password', 'account.sessions': '/api/account/sessions',
  'account.sessions.revoke': '/api/account/sessions/revoke', 'account.export': '/api/account/export', 'account.storage': '/api/account/storage', 'account.delete': '/api/account/delete',
  'templates': '/api/question-templates', 'templates.write': '/api/question-templates',
  'owner.mfa': '/api/owner/mfa/begin', 'practice': '/api/practice', 'practice.write': '/api/practice', 'practice.ops': '/api/practice/ops',
  'rankings.settings': '/api/rankings/settings', 'rankings.settings.write': '/api/rankings/settings', 'rankings.read': '/api/rankings/volume',
  'rankings.rounds': '/api/rankings/rounds', 'rankings.finish': '/api/rankings/rounds/rr-' + zero + '/finish', 'rankings.answers': '/api/rankings/answers',
  'omni': '/api/omni/documents', 'omni.write': '/api/omni/documents', 'omni.write.large': '/api/omni/blog', 'omni.write.conference': '/api/omni/conference', 'tickets': '/api/tickets', 'tickets.create': '/api/tickets',
  'owner.tickets': '/api/owner/tickets', 'banks': '/api/banks', 'banks.upload': '/api/banks', 'banks.versions': '/api/banks/private-' + zero + '/versions',
  'banks.revise': '/api/banks/private-' + zero + '/versions', 'banks.read': '/api/banks/private-' + zero, 'banks.change': '/api/banks/private-' + zero + '/withdraw',
  'owner.queue': '/api/owner/queue', 'owner.review': '/api/owner/review/private-' + zero, 'owner.original': '/api/owner/original/private-' + zero,
  'owner.users': '/api/owner/users/000000002', 'owner.takedown': '/api/owner/public/public-' + zero + '/takedown',
  'owner.rankings': '/api/owner/rankings/verify', 'owner.rankings.rebuild': '/api/owner/rankings/rebuild', 'owner.metrics': '/api/owner/metrics', 'owner.audit': '/api/owner/audit'
};

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ql-policy-'));
  const file = join(dir, 'ledger.sqlite');
  const app = createApp(file, readConfig({DATA_KEY: token(), APP_ORIGIN: origin, OWNER_SETUP_HASH: digest(activation)}));
  t.after(() => { app.close(); rmSync(dir, {recursive: true, force: true}); });
  async function call(method, path, cookie = '', body, headers = {}) {
    const res = await app.fetch(new Request(origin + path, {method, headers: {origin, cookie, 'Content-Type': 'application/json', ...headers},
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined}));
    return {status: res.status, headers: res.headers, text: await res.text()};
  }
  async function login(path, data) {
    const res = await call('POST', path, '', data);
    assert.equal(res.status, 200, res.text);
    return res.headers.get('set-cookie').split(';')[0];
  }
  return {app, file, call, login};
}

test('every route in app.mjs is declared in the policy table', () => {
  const source = readFileSync('server/app.mjs', 'utf8');
  const literals = [...source.matchAll(/path\s*===?\s*'(\/api\/[^']+)'/g)].map(m => m[1]);
  assert.ok(literals.length > 10);
  for (const path of literals) assert.ok(policyFor('GET', path) || policyFor('POST', path), 'undeclared route ' + path);
  for (const r of routes) assert.ok(samples[r.name], 'no sample path for ' + r.name);
  for (const [name, path] of Object.entries(samples)) {
    const r = routes.find(x => x.name === name);
    assert.equal(policyFor(r.method, path)?.name, name, path);
  }
  // Every entry states its full contract.
  for (const r of routes) {
    for (const key of ['name', 'method', 'pattern', 'access', 'hosts', 'origin', 'body', 'cache', 'limit']) assert.ok(key in r, r.name + ' ' + key);
    assert.ok(['public', 'optional', 'session', 'owner', 'oauth', 'device'].includes(r.access), r.name);
    if (r.method === 'POST' && r.access !== 'public') assert.equal(r.origin, true, r.name + ' writes need the same origin');
  }
});

test('guest, A, B, owner and an expired session against every declared route', async t => {
  const s = setup(t);
  const owner = await s.login('/api/activate', {...form, username: '站长', activation});
  const a = await s.login('/api/register', {...form, username: '用户甲'});
  const b = await s.login('/api/register', {...form, username: '用户乙'});
  const stale = await s.login('/api/register', {...form, username: '过期者'});
  const db = new DatabaseSync(s.file);
  db.prepare("UPDATE sessions SET expires=1 WHERE uid=(SELECT max(uid) FROM users)").run();
  db.close();
  const ids = {guest: '', A: a, B: b, owner, expired: stale};
  for (const r of routes) {
    const path = samples[r.name];
    for (const [who, cookie] of Object.entries(ids)) {
      if (r.name === 'auth.logout' || r.name === 'account.delete') continue; // destructive for the shared identities; covered elsewhere
      const res = await s.call(r.method, path, cookie);
      const label = who + ' ' + r.method + ' ' + path + ' → ' + res.status + ' ' + res.text.slice(0, 80);
      const signedIn = who === 'A' || who === 'B' || who === 'owner';
      if (r.access === 'session' || r.access === 'owner') {
        if (!signedIn) assert.equal(res.status, 401, label);
        else if (r.access === 'owner' && who !== 'owner') assert.equal(res.status, 403, label);
        else assert.notEqual(res.status, 401, label);
      } else assert.ok(![401, 403].includes(res.status) || r.name === 'auth' || r.name === 'reset' || r.name.startsWith('omni.'), label);
      if (path.startsWith('/api/') && r.name !== 'omni.certificate') {
        const cache = res.headers.get('cache-control');
        if (r.cache === 'no-store') assert.equal(cache, 'no-store', label);
        else assert.match(cache, /no-store|max-age|no-cache/, label);
        assert.match(res.headers.get('x-request-id'), /^[a-f0-9]{8}$/, label);
      }
      if (r.origin && r.method === 'POST' && signedIn) {
        const cross = await s.call(r.method, path, cookie, {}, {origin: 'https://evil.test'});
        assert.equal(cross.status, 403, 'cross-origin ' + label);
      }
    }
  }
});

test('undeclared routes and methods are refused; object ownership holds', async t => {
  const s = setup(t);
  const a = await s.login('/api/register', {...form, username: '用户甲'});
  const b = await s.login('/api/register', {...form, username: '用户乙'});
  for (const [method, path] of [['GET', '/api/secret'], ['POST', '/api/public'], ['GET', '/api/logout'], ['POST', '/api/me'], ['GET', '/api/rankings/unknown']]) {
    assert.equal((await s.call(method, path, a)).status, 404, method + ' ' + path);
  }
  assert.equal((await s.call('DELETE', '/api/banks', a)).status, 405);
  const bank = JSON.parse(readFileSync('templates/quickstart.zh.json'));
  const up = await s.call('POST', '/api/banks', a, bank);
  const id = JSON.parse(up.text).id;
  assert.equal((await s.call('GET', '/api/banks/' + id, b)).status, 404);
  assert.equal((await s.call('GET', '/api/banks/' + id + '/versions', b)).status, 404);
  assert.equal((await s.call('POST', '/api/banks/' + id + '/remove', b)).status, 404);
  assert.equal((await s.call('GET', '/api/banks/' + id, a)).status, 200);
  // The UID header only detects a switched account; identity comes from the session.
  const me = JSON.parse((await s.call('GET', '/api/me', a)).text).user.uid;
  assert.equal((await s.call('GET', '/api/practice', b, undefined, {'X-Quiz-Uid': me})).status, 401);
  // Oversized bodies are refused from the declared limit before reading.
  assert.equal((await s.call('POST', '/api/rankings/answers', a, {pad: 'x'.repeat(9000)})).status, 413);
});
