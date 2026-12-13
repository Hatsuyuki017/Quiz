import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Duplex } from 'node:stream';
import { once } from 'node:events';
import { httpServer } from '../server/http.mjs';
import { createApp } from '../server/app.mjs';
import { token } from '../server/secrets.mjs';
import { readConfig } from '../server/config.mjs';

// Exercise Node's HTTP parser and adapter in process, without binding a port.
async function send(server, path, body, cookie = '', origin = 'http://127.0.0.1:8787') {
  let response = '';
  const socket = new Duplex({
    read() {},
    write(chunk, encoding, done) {response += chunk.toString(); done();}
  });
  const finished = once(socket,'finish');
  server.emit('connection',socket);
  const bytes = body ? JSON.stringify(body) : '';
  socket.push([(body?'POST':'GET')+' '+path+' HTTP/1.1','Host: '+new URL(origin).host,
    'Origin: '+origin,'Cookie: '+cookie,'Content-Type: application/json',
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
  const form = {username:'测试学生',password:token(),school:'北京大学',department:'法学院',major:'法学',grade:'2026级'};
  const result = await send(http,'/api/register',form);
  assert.match(result,/200 OK/);
  assert.match(result,/000000002/);
  const cookie = result.match(/set-cookie: ([^;]+)/i)[1];
  const me = await send(http,'/api/me',null,cookie);
  assert.match(me,/测试学生/);
  const guest = await send(http,'/api/me');
  assert.doesNotMatch(guest,/测试学生/);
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
  const form={username:'测试站长',password:token(),school:'北京大学',department:'法学院',major:'法学',grade:'2026级',activation:env.OWNER_ACTIVATION_CODE};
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
