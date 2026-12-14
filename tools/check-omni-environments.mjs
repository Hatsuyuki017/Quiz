// Offline adapter for Omni/tools/check_environments.py. No listener, .env or disk database.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createApp} from '../server/app.mjs';
import {readConfig} from '../server/config.mjs';
import {token} from '../server/secrets.mjs';

if (process.stdin.isTTY) throw Error('From Omni, run python3 -B tools/check_environments.py --quiz ../Quiz');
const profiles = JSON.parse(readFileSync(0, 'utf8'));
const instances = [];
const student = {
  username:'OmniStudent', school:'清华大学', department:'计算机科学与技术系',
  major:'计算机科学与技术', grade:'2025级'
};
const practice = '/api/practice', calendar = '/api/omni/calendar';
let attemptedNetwork = false;
globalThis.fetch = async () => {
  attemptedNetwork = true;
  throw Error('No external requests during environment checks');
};

async function simulate(stage) {
  // Only public origins are used. Each stage gets its own ephemeral key, even production.
  const {APP_ORIGIN, PUBLIC_API_ORIGIN} = profiles[stage];
  const fallback = 'hatsuyuki-backend.onrender.com';
  const host = stage === 'production' ? fallback : 'omni-test.invalid';
  const platform = stage === 'development' ? {DATA_KEY:token()} :
    {RENDER:'true', RENDER_DATA_SECRET:token(), RENDER_EXTERNAL_HOSTNAME:host};
  const config = readConfig({APP_ORIGIN, PUBLIC_API_ORIGIN, ...platform});
  assert.equal(config.origin, APP_ORIGIN);
  assert.equal(config.publicOrigin, PUBLIC_API_ORIGIN ?? APP_ORIGIN);
  assert.equal(config.secure, stage !== 'development');
  assert.equal(config.sendMail, null);
  assert.equal(config.renderOrigin, stage === 'production' ? 'https://' + fallback : null);
  const app = createApp(':memory:', config);
  instances.push(app);
  async function request(path, headers = {}, data, status = 200) {
    const req = new Request(config.origin + path, {
      headers:{origin:config.origin, 'content-type':'application/json', ...headers},
      ...(data ? {method:'POST', body:JSON.stringify(data)} : {})
    });
    const res = await app.fetch(req);
    assert.equal(res.status, status, stage + ' ' + path);
    return res;
  }
  assert.match(await (await request('/omni/')).text(), /<title>Omni<\/title>/);
  const script = await (await request('/omni/js/config.js')).text();
  const match = script.match(/^window\.QL_CONFIG\s*=\s*(.+);\s*$/);
  assert.ok(match, 'Expected same-origin account settings');
  const settings = JSON.parse(match[1]);
  assert.equal(settings.accountHost, true);
  assert.equal(settings.accountOrigin, config.origin);
  if (stage !== 'production' && settings.pages && new URL(settings.pages, config.origin).origin !== config.origin) {
    console.warn(stage + ': external Pages link still configured. Isolate before opening a test site.');
  }
  const registration = await request('/api/register', {}, {...student, password:'A7' + token().slice(0, 16)});
  const uid = (await registration.json()).user.uid;
  const cookie = registration.headers.get('set-cookie').split(';')[0];
  const auth = {cookie, 'X-Quiz-Uid':uid};
  const mail = await (await request('/api/omni/mail', auth)).json();
  assert.equal(mail.configured, false);
  assert.equal(mail.connected, false);
  await request('/api/omni/mail', auth, {action:'connect'}, 503);
  // One session writes both modules. All three databases deliberately reuse the same username/UID.
  await request(practice, auth, {uid, revision:0, data:{
    stats:{}, history:[], notes:{'omni:probe':stage}, daily:{}, round:null
  }});
  await request(calendar, auth, {revision:0, data:{
    v:2, settings:{}, categories:[], entries:[{id:stage, day:'2026-01-01', start:60, end:90}]
  }});
  return {stage, request, auth, uid};
}

try {
  const sites = [];
  for (const stage of ['development', 'test', 'production']) sites.push(await simulate(stage));
  for (const site of sites) {
    const {stage, auth, request, uid} = site;
    assert.equal((await (await request(practice, auth)).json()).data.notes['omni:probe'], stage);
    assert.equal((await (await request(calendar, auth)).json()).data.entries[0].id, stage);
    for (const other of sites) {
      if (site === other) continue;
      assert.equal(uid, other.uid);
      // Replay the other token even under the receiver's cookie name.
      const cookie = auth.cookie.split('=')[0] + '=' + other.auth.cookie.split('=')[1];
      for (const path of [practice, calendar]) await request(path, {...auth, cookie}, null, 401);
    }
  }
  assert.equal(attemptedNetwork, false);
  console.log('Omni + Quiz: three in-memory sites, shared sign-in per site, isolated sessions and records OK');
} finally {
  for (const app of instances) app.close();
}
