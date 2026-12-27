import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { Duplex } from 'node:stream';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { httpServer } from '../server/http.mjs';
import { createApp } from '../server/app.mjs';
import { token } from '../server/secrets.mjs';
import { readConfig } from '../server/config.mjs';

// Exercise Node's HTTP parser and adapter in process, without binding a port.
async function send(server, path, body, cookie = '', origin = 'http://127.0.0.1:8787', source = origin, headers = {}) {
  let response = '';
  const socket = new Duplex({
    read() {},
    write(chunk, encoding, done) {response += chunk.toString(); done();}
  });
  const finished = once(socket,'finish');
  server.emit('connection',socket);
  const bytes = body ? JSON.stringify(body) : '';
  socket.push([(body?'POST':'GET')+' '+path+' HTTP/1.1','Host: '+new URL(origin).host,
    'Origin: '+source,'Cookie: '+cookie,'Content-Type: application/json',
    ...Object.entries(headers).map(([k,v])=>k+': '+v),
    'Content-Length: '+Buffer.byteLength(bytes),'Connection: close','',bytes].join('\r\n'));
  await finished;
  socket.destroy();
  return response;
}

test('HTTP adapter handles assets, registration and cookie scope',async t=>{
  const config = readConfig({DATA_KEY:token()});
  const app = createApp(':memory:',config);
  const http = httpServer(app,config);
  t.after(()=>{http.close();app.close();});
  const page = await send(http,'/');
  assert.match(page,/200 OK/);
  assert.match(page,/js\/community.js/);
  const form = {username:'测试学生',password:'Q7'+token().slice(0,16),school:'北京大学',department:'法学院',major:'法学',grade:'2026级'};
  const result = await send(http,'/api/register',form);
  assert.match(result,/200 OK/);
  assert.match(result,/000000002/);
  const cookie = result.match(/set-cookie: ([^;]+)/i)[1];
  const me = await send(http,'/api/me',null,cookie);
  assert.match(me,/测试学生/);
  const guest = await send(http,'/api/me');
  assert.doesNotMatch(guest,/测试学生/);
  // The browser sends JSON.stringify({}) with a two-byte Content-Length.
  assert.match(await send(http,'/api/logout',{unexpected:1},cookie),/413/);
  assert.match(await send(http,'/api/me',null,cookie),/测试学生/);
  assert.match(await send(http,'/api/logout',{},cookie),/200 OK/);
  assert.doesNotMatch(await send(http,'/api/me',null,cookie),/测试学生/);
});

test('Render separates private sessions, public API and provider health checks',async t=>{
  const a='https://account.hatsuyuki.app', p='https://api.hatsuyuki.app', platform='https://example.onrender.com';
  const env={RENDER:'true', APP_ORIGIN:a, PUBLIC_API_ORIGIN:p, RENDER_DATA_SECRET:token(), OWNER_ACTIVATION_CODE:token()};
  const config=readConfig(env);
  assert.throws(()=>readConfig({...env,APP_ORIGIN:''}));
  assert.throws(()=>readConfig({...env,OWNER_ACTIVATION_CODE:env.RENDER_DATA_SECRET}));
  assert.throws(()=>readConfig({...env,RENDER_DATA_SECRET:'short'}));
  assert.equal(config.key,readConfig({...env,OWNER_ACTIVATION_CODE:''}).key);
  const app=createApp(':memory:',config);
  const http=httpServer(app,config);
  t.after(()=>{http.close();app.close();});
  const form={username:'测试站长',password:'Q7'+token().slice(0,16),school:'北京大学',department:'法学院',major:'法学',grade:'2026级',activation:env.OWNER_ACTIVATION_CODE};
  const result=await send(http,'/api/activate',form,'',a);
  assert.match(result,/000000001/);
  const cookie=result.match(/set-cookie: ([^;]+)/i)[1];
  assert.match(await send(http,'/api/me',null,cookie,a),/测试站长/);
  assert.match(await send(http,'/js/config.js',null,'',a),/study\.hatsuyuki\.app/);
  for(const host of [p,platform]) {
    assert.match(await send(http,'/api/health',null,'',host),/200 OK/);
    assert.match(await send(http,'/api/me',null,cookie,host),/404/);
    assert.match(await send(http,'/api/register',form,'',host),/404/);
  }
  assert.match(await send(http,'/api/public',null,'',p),/200 OK/);
  assert.match(await send(http,'/api/public',null,'',platform),/404/);
});

test('only the verified Render host provides a same-origin fallback for the existing account', async t=>{
  const primary='https://account.hatsuyuki.app', fallback='https://hatsuyuki-backend.onrender.com';
  const api='https://api.hatsuyuki.app', other='https://other.onrender.com';
  const env={RENDER:'true',RENDER_EXTERNAL_HOSTNAME:new URL(fallback).hostname,
    APP_ORIGIN:primary,PUBLIC_API_ORIGIN:api,RENDER_DATA_SECRET:token(),OWNER_ACTIVATION_CODE:token()};
  const config=readConfig(env);
  assert.equal(config.renderOrigin,fallback);
  assert.equal(readConfig({...env,RENDER_EXTERNAL_HOSTNAME:'other.onrender.com'}).renderOrigin,null);
  assert.equal(readConfig({...env,PUBLIC_API_ORIGIN:fallback}).renderOrigin,null);
  const app=createApp(':memory:',config), http=httpServer(app,config);
  t.after(()=>{http.close();app.close();});
  for (const site of [primary,fallback]) {
    assert.match(await send(http,'/',null,'',site),/js\/community.js/);
    assert.ok((await send(http,'/js/config.js',null,'',site)).includes('"accountOrigin":"'+site+'"'));
  }
  const health=await send(http,'/api/health',null,'',primary,fallback);
  assert(health.toLowerCase().includes('access-control-allow-origin: '+fallback));
  assert.doesNotMatch(health,/access-control-allow-credentials/i);
  assert.match(await send(http,'/api/me',null,'',primary,fallback),/^HTTP\/1\.1 403 /);
  for (const host of [primary,api,other]) {
    assert.match(await send(http,'/open/quiz',null,'',host),/^HTTP\/1\.1 404 /);
  }
  const launcher=await send(http,'/open/omni?next=https://elsewhere.invalid&issue=bank:Q',null,'',fallback);
  assert(launcher.includes('href="/omni/#account" data-primary="'+primary+'"'));
  assert(launcher.includes('src="/js/entry.js"'));
  assert.doesNotMatch(launcher,/elsewhere|bank:Q/);
  const report=await send(http,'/open/quiz?issue=bank%3AQ1',null,'',fallback);
  assert(report.includes('href="/?issue=bank%3AQ1#account"'));
  const form={username:'备用站长',password:'Q7'+token().slice(0,16),activation:env.OWNER_ACTIVATION_CODE,
    school:'北京大学',department:'法学院',major:'法学',grade:'2026级'};
  for (const site of [api,other]) assert.match(await send(http,'/api/activate',form,'',site),/^HTTP\/1\.1 404 /);
  for (const [site,source] of [[primary,fallback],[fallback,primary],[fallback,api]]) {
    assert.match(await send(http,'/api/activate',form,'',site,source),/^HTTP\/1\.1 403 /);
  }
  const activated=await send(http,'/api/activate',form,'',fallback);
  assert.match(activated,/"uid":"000000001"/);
  assert.match(activated,/set-cookie: __Host-ql=.*HttpOnly.*Secure/i);
  assert.doesNotMatch(activated,/; Domain=/i);
  assert.match(await send(http,'/api/activate',form,'',primary),/^HTTP\/1\.1 403 /);
  const session=activated.match(/set-cookie: ([^;]+)/i)[1];
  const direct=await send(http,'/open/quiz',null,session,fallback);
  assert.match(direct,/^HTTP\/1\.1 303 /);
  assert.match(direct,/location: \/#account/i);
  const look={id:88,bg:11,rim:5,tone:2};
  assert.match(await send(http,'/api/account/avatar',{avatar:look,avatarFavorites:[look],avatarRevision:0},session,fallback),/avatarRevision":1/);
  const credentials={username:form.username,password:form.password};
  const mainLogin=await send(http,'/api/login',credentials,'',primary);
  assert.match(mainLogin,/"uid":"000000001"/);
  assert(mainLogin.includes('"avatar":'+JSON.stringify(look)));
  assert(mainLogin.includes('"avatarFavorites":'+JSON.stringify([look])));
  assert.match(await send(http,'/api/login',credentials,'',fallback),/"uid":"000000001"/);
});

test('entry checks only anonymous health and falls back on errors, redirects or timeout',async ()=>{
  const script=readFileSync(new URL('../js/entry.js',import.meta.url),'utf8');
  const primary='https://account.hatsuyuki.app',path='/omni/#account';
  for (const mode of ['healthy','reset','timeout','unhealthy','invalid','redirect']) {
    let target,url,options;
    const link={dataset:{primary},getAttribute:()=>path};
    await runInNewContext(script,{
      location:{replace:dest=>{target=dest;}},document:{querySelector:()=>link},
      AbortController,clearTimeout,setTimeout(callback,ms) {
        assert.equal(ms,3000);
        if (mode==='timeout') callback();
      },
      async fetch(input,init) {
        url=input;options=init;
        if (mode==='reset' || mode==='redirect') throw TypeError();
        init.signal.throwIfAborted();
        return mode==='invalid'?new Response('<html>'):Response.json({ok:mode==='healthy'});
      }
    });
    assert.equal(url,primary+'/api/health');
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.equal(target,mode==='healthy'?primary+path:path);
  }
});

test('two users and owner can complete review across restarts on separate hosts', async t=>{
  const a='https://account.hatsuyuki.app', p='https://api.hatsuyuki.app';
  const dir=mkdtempSync(join(tmpdir(),'ledger-review-'));
  const env={RENDER:'true',APP_ORIGIN:a,PUBLIC_API_ORIGIN:p,RENDER_DATA_SECRET:token(),OWNER_ACTIVATION_CODE:token()};
  let app, http;
  function start() {
    const config=readConfig(env);
    app=createApp(join(dir,'ledger.sqlite'),config);
    http=httpServer(app,config);
  }
  function stop() { http.close(); app.close(); }
  start();
  t.after(()=>{ stop(); rmSync(dir,{recursive:true,force:true}); });
  const form={school:'清华大学',department:'计算机科学与技术系',major:'计算机科学与技术',grade:'2025级'};
  async function user(username, activation) {
    const body={...form,username,password:'Q7'+token().slice(0,16),activation};
    const result=await send(http,activation?'/api/activate':'/api/register',body,'',a);
    assert.match(result,/^HTTP\/1\.1 200 /);
    assert.match(result,/set-cookie: .*Secure/i);
    return result.match(/set-cookie: ([^;]+)/i)[1];
  }
  const author=await user('作者'), other=await user('读者');
  const owner=await user('站长',env.OWNER_ACTIVATION_CODE);
  const bank=JSON.parse(readFileSync(new URL('../templates/bank.template.json',import.meta.url)));
  const created=await send(http,'/api/banks',{...bank,secret:'private-only-marker'},author,a);
  assert.match(created,/^HTTP\/1\.1 201 /);
  const id=created.match(/private-[a-f0-9-]{36}/)[0], path='/api/banks/'+id;
  assert.match(await send(http,path,null,other,a),/^HTTP\/1\.1 404 /);
  assert.match(await send(http,path+'/submit',{school:bank.course.institution,version:1},author,a),/^HTTP\/1\.1 200 /);
  stop();
  delete env.OWNER_ACTIVATION_CODE;
  start();
  assert.match(await send(http,path,null,author,a),/private-only-marker/);
  assert.match(await send(http,'/api/owner/queue',null,other,a),/^HTTP\/1\.1 403 /);
  const queue=await send(http,'/api/owner/queue',null,owner,a);
  assert.match(queue,new RegExp(id));
  const submitted=Number(queue.match(/"submitted":(\d+)/)[1]);
  assert.doesNotMatch(await send(http,'/api/public',null,'',p),/public-|private-/);
  assert.match(await send(http,'/api/owner/review/'+id,{decision:'approved',submitted,version:1},owner,a),/^HTTP\/1\.1 200 /);
  stop();
  start();
  const list=await send(http,'/api/public',null,'',p);
  const published=list.match(/public-[a-f0-9-]{36}/)[0];
  const response=await send(http,'/api/public/'+published,null,'',p);
  assert.match(response,/^HTTP\/1\.1 200 /);
  assert.match(response,/"questions"/);
  assert.doesNotMatch(list+response,/private-only-marker|private-[a-f0-9-]{36}/);
});

test('deployment health reports only the exact Render revision, keeping the health contract', async t=>{
  const sha='a'.repeat(40);
  const env={APP_ORIGIN:'https://account.hatsuyuki.app',RENDER:'true',RENDER_GIT_COMMIT:sha,DATA_KEY:token()};
  const config=readConfig(env);
  const app=createApp(':memory:',config);
  t.after(()=>app.close());
  const response=await app.fetch(new Request(config.origin+'/api/health'));
  assert.equal(response.headers.get('x-quiz-revision'),sha);
  assert.deepEqual(await response.json(),{ok:true});
  assert.equal(readConfig({...env,RENDER:''}).revision,null);
  assert.equal(readConfig({...env,RENDER_GIT_COMMIT:'invalid'}).revision,null);
});

test('Omni host opens the workspace, isolates sessions and leaves the public catalogue read-only',async t=>{
  const omni='https://omnii.dev', primary='https://account.hatsuyuki.app';
  const api='https://api.hatsuyuki.app', alias='https://hatsuyuki-backend.onrender.com';
  const env={RENDER:'true',RENDER_EXTERNAL_HOSTNAME:new URL(alias).hostname,
    APP_ORIGIN:primary,PUBLIC_API_ORIGIN:api,RENDER_DATA_SECRET:token()};
  assert.equal(readConfig({...env,RENDER_EXTERNAL_HOSTNAME:'another.onrender.com'}).omniOrigin,null);
  assert.equal(readConfig({...env,PUBLIC_API_ORIGIN:omni}).omniOrigin,null);
  assert.equal(readConfig({...env,RENDER:undefined}).omniOrigin,null);
  const config=readConfig(env),outbox=[];
  assert.equal(config.omniOrigin,omni);
  config.sendMail=mail=>outbox.push(mail);
  const app=createApp(':memory:',config),http=httpServer(app,config);
  t.after(()=>{http.close();app.close();});
  for(const path of ['/','/index.html']){
    const reply=await send(http,path+'?issue=bank%3AQ1',null,'',omni);
    assert.match(reply,/^HTTP\/1\.1 302 /);
    assert.match(reply,/location: \/omni\/\?issue=bank%3AQ1\r/i);
  }
  for(const host of [primary,alias]) assert.match(await send(http,'/',null,'',host),/200 OK/);
  assert.match(await send(http,'/omni/',null,'',omni),/<title>Omni<\/title>/);
  assert.ok((await send(http,'/omni/js/config.js',null,'',omni)).includes('"accountOrigin":"'+omni+'"'));
  assert.match(await send(http,'/api/public?limit=1',null,'',omni),/200 OK/);
  assert.match(await send(http,'/api/research/items',null,'',omni),/^HTTP\/1\.1 401 /);
  const credentials={username:'OmniStudent',password:token()};
  for(const [url,source] of [[primary,omni],[omni,primary],[omni,alias],[omni,api]])
    assert.match(await send(http,'/api/register',credentials,'',url,source),/^HTTP\/1\.1 403 /);
  const registered=await send(http,'/api/register',{...credentials,email:'guest@example.test'},'',omni);
  assert.match(registered,/^HTTP\/1\.1 200 /);
  assert.match(registered,/set-cookie: __Host-ql=.*HttpOnly.*Secure/i);
  assert.doesNotMatch(registered,/; Domain=/i);
  assert.equal(outbox.length,1);
  assert.ok(outbox[0].text.includes(omni+'/omni/#account'));
  const cookie=registered.match(/set-cookie: ([^;]+)/i)[1];
  assert.match(await send(http,'/api/me',null,cookie,omni),/OmniStudent/);
  assert.match(await send(http,'/api/me',null,cookie,omni,primary),/^HTTP\/1\.1 403 /);
  for(const host of [api,'https://omnii.dev.invalid','https://other.omnii.dev'])
    assert.match(await send(http,'/api/me',null,cookie,host),/^HTTP\/1\.1 404 /);
  assert.doesNotMatch(await send(http,'/api/me',null,'',primary),/OmniStudent/);
  assert.match(await send(http,'/api/login',credentials,'',primary),/"uid":"000000002"/);
});

// Acceptance 07: the route budget cut a 10 KB Omni blog draft off at 413 although the
// document service allows 2 MiB. Each budget now matches its handler; checked through the
// real HTTP adapter, at the normal size, just under the handler limit and over it.
test('route body budgets match the Omni document limits, sign-up and avatars through the HTTP adapter', async t => {
  const config = readConfig({DATA_KEY: token()});
  const app = createApp(':memory:', config);
  const http = httpServer(app, config);
  t.after(() => { http.close(); app.close(); });
  const status = text => Number(text.match(/^HTTP\/1\.1 (\d+)/)[1]);
  const registered = await send(http, '/api/register', {username: '容量测试', password: 'Q7' + token().slice(0, 16)});
  assert.equal(status(registered), 200, registered.slice(0, 300));
  const cookie = registered.match(/set-cookie: ([^;]+)/i)[1];
  const uid = registered.match(/"uid":"?(\d+)/)[1].padStart(9, "0");
  const MiB = 1024 * 1024;
  const fill = (make, target) => {
    // Grow the padding until JSON.stringify(data) is exactly `target` bytes.
    let data = make(''), pad = target - Buffer.byteLength(JSON.stringify(data));
    data = make('x'.repeat(pad));
    assert.equal(Buffer.byteLength(JSON.stringify(data)), target);
    return data;
  };
  const blog = pad => ({app: 'omni-blog', version: 1, posts: [], drafts: [{id: 'new', title: '笔记', body: '读书笔记' + pad}]});
  const calendar = pad => ({v: 2, settings: {note: pad}, categories: [], entries: [{id: 'e1', day: '2026-12-14', start: 60, end: 120}]});
  const save = async (kind, revision, data) => {
    const res = await send(http, '/api/omni/' + kind, {revision, data}, cookie, undefined, undefined, {'X-Quiz-Uid': uid});
    return {code: status(res), text: res};
  };
  const cases = [['blog', blog, 2 * MiB], ['calendar', calendar, 2 * MiB], ['conference', blog, MiB]];
  for (const [kind, make, limit] of cases) {
    let revision = 0;
    for (const size of [325, 10195, limit]) {
      const r = await save(kind, revision, fill(make, size));
      assert.equal(r.code, 200, kind + ' ' + size + ' bytes: ' + r.text.slice(-200));
      revision++;
    }
    const over = await save(kind, revision, fill(make, limit + 1));
    assert.equal(over.code, 413, kind + ' one byte over its limit');
    const read = await send(http, '/api/omni/' + kind, null, cookie, undefined, undefined, {'X-Quiz-Uid': uid});
    assert.match(read, new RegExp('"revision":' + revision), kind + ': the refused save changed nothing');
  }
  // The homepage link and other Omni calls keep their small budget.
  const huge = await save('homepage', 0, {url: 'https://example.com/' + 'a'.repeat(12 * 1024)});
  assert.equal(huge.code, 413);
  // Sign-up and avatar changes read up to 32 KiB in the handler; the route must not refuse them first.
  const avatar = await send(http, '/api/account/avatar', {avatar: 'x'.repeat(20 * 1024)}, cookie);
  assert.equal(status(avatar), 400, 'a 20 KB avatar body reaches the handler and is judged there');
  assert.equal(status(await send(http, '/api/account/avatar', {avatar: 'x'.repeat(40 * 1024)}, cookie)), 413);
  const signup = await send(http, '/api/register', {username: '大表单', password: 'Q7' + token().slice(0, 16), avatar: 'x'.repeat(20 * 1024)});
  assert.equal(status(signup), 400, 'a 20 KB sign-up body reaches the handler');
});
