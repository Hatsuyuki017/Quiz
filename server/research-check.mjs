// Offline image check. No listener, environment credentials or persistent volume.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtempSync, readdirSync, rmSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

globalThis.fetch = async () => { throw Error('Network access disabled in research check'); };
const {createApp} = await import('./app.mjs');
const {readConfig} = await import('./config.mjs');
const origin = 'https://research-check.invalid';
const config = readConfig({APP_ORIGIN:origin, DATA_KEY:randomBytes(32).toString('base64url')});
const temp = mkdtempSync('/tmp/omni-build-check-');
const file = join(temp, 'account.sqlite');
config.researchDir = join(temp, 'research');
let app;

async function call(path, account, method = 'GET', data, expected = 200) {
  const headers = {origin};
  if (account) {
    headers.cookie = account.cookie;
    headers['X-Omni-User'] = account.uid;
    headers['X-Quiz-Uid'] = account.uid;
  }
  const binary = Buffer.isBuffer(data);
  if (data) headers['Content-Type'] = binary ? 'application/octet-stream' : 'application/json';
  const body = binary ? data : JSON.stringify(data);
  const res = await app.fetch(new Request(origin + '/api/' + path, {method, headers, body}));
  assert.equal(res.status, expected, method + ' ' + path);
  return res;
}

async function register(username) {
  const password = randomBytes(24).toString('base64url');
  const res = await call('register', null, 'POST', {username, password});
  const {user} = await res.json();
  return {uid:user.uid, cookie:res.headers.get('set-cookie').split(';')[0], password};
}

try {
  app = createApp(file, config);
  const first = await register('BuildAlpha');
  const second = await register('BuildBeta');
  assert.notEqual(first.uid, second.uid);
  const item = 'research/items/build-note';
  const note = text => ({kind:'note', version:0, body:{text}});
  await call(item, null, 'GET', undefined, 401);
  await call(item, first, 'PUT', note('甲'));
  const content = randomBytes(128);
  const {sha256} = await (await call('research/files', first, 'POST', content)).json();
  const attachment = 'research/files/' + sha256;
  await call(item, second, 'GET', undefined, 404);
  await call(attachment, second, 'GET', undefined, 404);
  await call(item, second, 'PUT', note('乙'));
  app.close();
  app = createApp(file, config);
  const read = async account => (await (await call(item, account)).json()).body.text;
  assert.equal(await read(first), '甲');
  assert.deepEqual(Buffer.from(await (await call(attachment, first)).arrayBuffer()), content);
  for (const account of [first, second]) {
    assert.equal(await read(second), '乙');
    await call('account/delete', account, 'POST', {confirm:'DELETE', password:account.password});
    await call(item, account, 'GET', undefined, 401);
  }
  app.close();
  app = null;
  const db = new DatabaseSync(file, {readOnly:true});
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM users WHERE uid<>1').get().n, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM metadata WHERE key GLOB 'research-retire:*'").get().n, 0);
  } finally { db.close(); }
  // Only empty lock and retired-UID markers may remain until this test volume is removed.
  for (const relative of readdirSync(config.researchDir, {recursive:true})) {
    const entry = statSync(join(config.researchDir, relative));
    if (entry.isFile()) assert.equal(entry.size, 0, 'Research data survived account deletion');
  }
  console.log('Omni research OK: accounts, isolated notes and attachment, restart, account deletion');
} finally {
  try { app?.close(); } finally { rmSync(temp, {recursive:true, force:true}); }
}
