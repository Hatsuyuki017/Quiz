import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Script} from 'node:vm';
import {createHash} from 'node:crypto';
import {createApp} from '../server/app.mjs';
import {outlookDelta as runInboxDelta} from '../server/omni/service.mjs';
import {readConfig} from '../server/config.mjs';
import {token,digest,vault} from '../server/secrets.mjs';
const origin='https://quiz.example',activation=token();
const config=readConfig({DATA_KEY:token(),OWNER_SETUP_HASH:digest(activation),APP_ORIGIN:origin});
const fields={school:'清华大学',department:'计算机科学与技术系',major:'计算机科学与技术',grade:'2025级',password:'Q7'+token().slice(0,16)};
const doc={app:'omni-blog',version:1,posts:[],drafts:[{id:'new',title:'private-write-test',body:'work'}]};
const calendar={v:2,settings:{},categories:[],entries:[{day:'2026-12-13',start:120,end:150,itemName:'study',id:'one'}]};
function setup(t,options={}) {
  const settings={...config,...options};
  const dir=mkdtempSync(join(tmpdir(),'omni-')),file=join(dir,'ledger.sqlite');
  let app=createApp(file,settings);
  t.after(()=>{app.close();rmSync(dir,{recursive:true,force:true});});
  const fetch=(path,init={},site=origin)=>app.fetch(new Request(site+path,init));
  async function api(path,acct,body,status=200,src=origin) {
    const headers={origin:src,'Content-Type':'application/json'};
    if (acct) {
      headers.cookie=acct.cookie;
      if (acct.uid) headers['X-Quiz-Uid']=acct.uid;
    }
    const r=await fetch('/api/'+path,{headers,...(body?{method:'POST',body:JSON.stringify(body)}:{})});
    const data=await r.json();
    assert.equal(r.status,status,path+' '+data.error);
    assert.equal(r.headers.get('cache-control'),'no-store');
    return {...data,cookie:r.headers.get('set-cookie')?.split(';')[0],uid:data.user?.uid};
  }
  return {file,fetch,api,restart:()=>{app.close();app=createApp(file,settings);}};
}
test('Omni uses the Quiz shell and a script-pinned, isolated calendar',async t=>{
  const {fetch}=setup(t);
  const root=await fetch('/omni/');
  assert.equal(root.status,200);
  const html=await root.text();
  assert.match(html,/<title>Omni<\/title>/);
  assert.equal((await fetch('/research/index.js')).status,200);
  assert.equal((await fetch('/api/research/items')).status,401);
  const icons = [...html.matchAll(/<link rel="icon"[^>]*href="([^"]+)"/g)];
  assert.equal(icons.length, 1);
  assert.match(icons[0][1], /^data:image\/svg\+xml;base64,/);
  assert.match(Buffer.from(icons[0][1].split(',')[1], 'base64').toString(), /<title>Omni/);
  assert.match(html,/omni\.js.*js\/app\.js/);
  assert.doesNotMatch(await (await fetch('/')).text(),/omni\.js/);
  for(const [,file] of html.matchAll(/(?:src|href)="((?:js|css|banks|vendor)\/[^"]+|omni\.(?:css|js))"/g)){
    const r=await fetch('/omni/'+file);
    assert.equal(r.status,200,file);
    if(file.endsWith('.js')) new Script(await r.text(),{filename:file});
  }
  for(const p of ['service.mjs','calendar.html.gz','server/app.mjs','api/me','ledger.sqlite','apps/profile/index.html']) assert.equal((await fetch('/omni/'+p)).status,404);
  const frame=await fetch('/omni/calendar.html');
  const script=(await frame.text()).match(/<script>([\s\S]*?)<\/script>/)[1];
  new Script(script);
  const policy=frame.headers.get('content-security-policy');
  assert(policy.includes('sha256-'+createHash('sha256').update(script).digest('base64')));
  assert(!policy.includes('allow-same-origin'));
  assert.equal(frame.headers.get('x-frame-options'),'SAMEORIGIN');
});
test('calendar applies Quiz paper and control colors for dark and light palettes',async t=>{
  const {fetch}=setup(t);
  const html=await (await fetch('/omni/calendar.html')).text();
  const bridge=html.match(/<script>([\s\S]*?)\n;\n/)[1];
  for(const dark of [true,false]){
    const handlers={},attrs=new Map([['data-paper','dark']]),props=new Map();
    const style={setProperty:(k,v)=>props.set(k,v)};
    const parent={postMessage(){}};
    const root={style,setAttribute:(k,v)=>attrs.set(k,v),removeAttribute:k=>attrs.delete(k)};
    new Script(bridge).runInNewContext({window:{},document:{documentElement:root},parent,
      location:{origin},addEventListener:(event,handler)=>{handlers[event]=handler;}});
    const colors={'--p-bg':dark?'#1b1230':'#f5f0eb','--other':'#ffffff'};
    handlers.message({source:parent,origin,data:{type:'calendar-init',dark,colors}});
    handlers['calendar-ready']();
    assert.equal(attrs.get('data-paper'),dark?'dark':undefined);
    assert.equal(style.colorScheme,dark?'dark':'light');
    assert.equal(props.get('--p-bg'),colors['--p-bg']);
    assert.equal(props.size,1);
  }
});
test('same Quiz users, sessions and SQLite file, distinct private Omni data, stale writes and revocation',async t=>{
  const {api,file,restart}=setup(t);
  const owner=await api('activate',null,{...fields,username:'OmniOwner',activation});
  const a=await api('register',null,{...fields,username:'OmniStudent'});
  const b=await api('register',null,{...fields,username:'OtherStudent'});
  assert.equal(owner.uid,'000000001');
  assert.equal((await api('me',a)).user.uid,a.uid);
  await api('omni/blog',null,null,401);
  await api('omni/blog',{cookie:a.cookie},null,403);
  await api('omni/blog',{cookie:a.cookie,uid:b.uid},null,401);
  await api('omni/blog',a,{revision:0,data:doc},403,'https://other.example');
  await api('omni/blog',a,{revision:0,data:doc,uid:b.uid},400);
  await api('omni/local-mail',a,null,404);
  await api('omni/calendar',a,{revision:0,data:doc},400);
  await api('omni/blog',a,{revision:0,data:{...doc,drafts:[{...doc.drafts[0],body:'X'.repeat(2*1024*1024)}]}},413);
  await api('practice',a,{uid:a.uid,revision:0,data:{stats:{},history:[],notes:{'mao:foo':'note'},daily:{},round:null}});
  for(const kind of ['calendar','blog','conference']){
    const data=kind==='calendar'?calendar:doc;
    const r=await api('omni/'+kind,a,{revision:0,data});
    assert.equal(r.revision,1);
    await api('omni/'+kind,a,{revision:0,data},409);
    for(const acct of [b,owner]) assert.equal((await api('omni/'+kind,acct)).data,null);
  }
  restart();
  const db=new DatabaseSync(file,{readOnly:true});
  t.after(()=>db.close());
  assert.equal(db.prepare('SELECT count(*) n FROM users').get().n,3);
  const saved=db.prepare('SELECT d.payload FROM omni_documents d JOIN users u USING(uid) JOIN practice p USING(uid) WHERE u.uid=?').all(+a.uid);
  assert.equal(saved.length,3);
  for(const r of saved) assert.doesNotMatch(r.payload,/private-write-test|study/);
  assert.deepEqual((await api('omni/blog',a)).data,doc);
  await api('logout',a,{});
  await api('omni/calendar',a,null,401);
  const logged=await api('login',null,{username:'OmniStudent',password:fields.password});
  assert.equal(logged.uid,a.uid);
  assert.deepEqual((await api('omni/calendar',logged)).data,calendar);
  assert.equal((await api('practice',logged)).data.notes['mao:foo'],'note');
  await api('omni/blog',b,{revision:0,data:doc});
  await api('account/delete',logged,{confirm:'DELETE',password:fields.password});
  assert.equal(db.prepare('SELECT count(*) n FROM omni_documents WHERE uid=?').get(+a.uid).n,0);
  assert.deepEqual((await api('omni/blog',b)).data,doc);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
});

test('Homepages are optional, private to each UID, versioned and removed with the account',async t=>{
  const {api,file,restart}=setup(t);
  const path='omni/homepage';
  const owner=await api('activate',null,{...fields,username:'OmniOwner',activation});
  const a=await api('register',null,{...fields,username:'Student'});
  const b=await api('register',null,{...fields,username:'OtherStudent'});
  const data={url:'https://student.example/文章?lang=zh&v=1#intro'};
  const other={url:'http://other.example/'};
  const first={revision:0,data};
  await api(path,null,null,401);
  await api(path,{cookie:a.cookie},null,403);
  await api(path,{cookie:a.cookie,uid:b.uid},first,401);
  await api(path,a,first,403,'https://other.example');
  const empty=await api(path,a);
  assert.equal(empty.revision,0);
  assert.equal(empty.data,null);
  assert.equal((await api(path,a,first)).revision,1);
  for (const acct of [b,owner]) assert.equal((await api(path,acct)).data,null);
  assert.doesNotMatch(JSON.stringify(await api('owner/users/'+a.uid,owner)),/student\.example/);
  await api(path,b,{revision:0,data:other});
  restart();
  assert.deepEqual((await api(path,a)).data,data);
  const db=new DatabaseSync(file,{readOnly:true});
  t.after(()=>db.close());
  const row=()=>db.prepare('SELECT payload FROM omni_homepages WHERE uid=?').get(+a.uid);
  assert.doesNotMatch(row().payload,/student\.example/);
  assert.equal((await api(path,a,{revision:1,data:{url:''}})).revision,2);
  assert.equal((await api(path,a,{revision:1,data},409)).error,'conflict');
  assert.deepEqual((await api(path,a)).data,{url:''});
  await api(path,a,{revision:2,data});
  await api('account/delete',a,{confirm:'DELETE',password:fields.password});
  assert.equal(row(),undefined);
  assert.deepEqual((await api(path,b)).data,other);
});

test('Homepage saves require a revision and a single valid web URL or an empty string',async t=>{
  const {api}=setup(t);
  const a=await api('register',null,{...fields,username:'Student'});
  const path='omni/homepage',data={url:'https://example.com/'};
  for (const body of [{data},{revision:-1,data},{revision:'0',data},{revision:0,data,uid:a.uid},
      {revision:0,data:{...data,uid:a.uid}},{revision:0,data:{}}]) await api(path,a,body,400);
  for (const url of [null,1,[],{},'javascript:alert(1)','data:text/html,hi','//example.com','https://',
      'https://name:secret@example.com','https://bad host','https://example.com\\file',
      'https://127.1/','https://@example.org','https://example.org:','https://bad-.org','https://[::1]junk/',
      'https://exam\nple.com',data.url+'a'.repeat(2049-data.url.length)]) {
    assert.equal((await api(path,a,{revision:0,data:{url}},400)).error,'invalid_homepage');
  }
  assert.equal((await api(path,a)).revision,0);
  await api(path,a,{revision:0,data:{url:data.url.padEnd(2048,'a')}});
});

const mailRoute='omni/mail', callbackPath='/api/omni/outlook/callback';
const otherOrigin='https://backup.quiz.example';
const tokenURL='https://login.microsoftonline.com/common/oauth2/v2.0/token';
const graphURL='https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta';
const deltaURL=graphURL+'?$deltatoken=private-cursor';
function mailFixture(t) {
  const message={id:'graph-id',subject:'Action required: private-mail-only',importance:'high',
    bodyPreview:'Please submit the report by Friday.',receivedDateTime:new Date().toISOString(),
    webLink:'https://outlook.live.com/owa/?ItemID=test',from:{emailAddress:{name:'Example'}}};
  const clientId='c5863476-3a85-4cf4-871a-ba0f28aad21a';
  const mock={forms:[],pages:[],graph:()=>Response.json({value:[message],'@odata.deltaLink':deltaURL})};
  async function fetchImpl(url,opts) {
    if (String(url)===tokenURL) {
      const form=new URLSearchParams(opts.body);
      mock.forms.push(form);
      if (mock.invalidGrant) return Response.json({error:'invalid_grant'},{status:400});
      return Response.json({scope:'Mail.Read',access_token:'private-access',
        refresh_token:'private-refresh-'+mock.forms.length,expires_in:3600,token_type:'Bearer'});
    }
    if (String(url).startsWith(graphURL+'?')) {
      mock.pages.push({url:String(url),auth:new Headers(opts.headers).get('authorization')});
      return mock.graph();
    }
    throw Error('unexpected request');
  }
  const host=setup(t,{renderOrigin:otherOrigin,outlook:{clientId,fetchImpl}});
  const db=new DatabaseSync(host.file);
  t.after(()=>db.close());
  const row=a=>db.prepare('SELECT * FROM omni_outlook WHERE uid=?').get(+a.uid);
  const due=a=>db.prepare('UPDATE omni_outlook SET next_sync=0 WHERE uid=?').run(+a.uid);
  const register=username=>host.api('register',null,{...fields,username});
  async function start(a) {
    const {authorizeUrl}=await host.api(mailRoute,a,{action:'connect'});
    const u=new URL(authorizeUrl),p=u.searchParams;
    assert.equal(u.origin+u.pathname,tokenURL.replace(/token$/,'authorize'));
    assert.equal(p.get('client_id'),clientId);
    assert.equal(p.get('redirect_uri'),origin+callbackPath);
    assert.equal(p.get('response_type'),'code');
    assert.deepEqual(p.get('scope').replace('https://graph.microsoft.com/','').split(' ').sort(),['Mail.Read','offline_access']);
    assert.equal(p.get('code_challenge_method'),'S256');
    assert(p.get('state')?.length>=32);
    assert.doesNotMatch(authorizeUrl,/private-secret|code_verifier/);
    return p;
  }
  async function finish(a,p,outcome='connected',params={code:'auth-code'},site=origin) {
    const query=new URLSearchParams({state:p.get('state'),...params});
    const r=await host.fetch(callbackPath+'?'+query,{headers:{cookie:a.cookie}},site);
    assert.equal(r.status,303);
    assert.equal(r.headers.get('location'),'/omni/?outlook='+outcome+'#account');
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.equal(r.headers.get('referrer-policy'),'no-referrer');
  }
  return {...host,mock,message,row,due,register,start,finish};
}
async function eventually(read,ready) {
  for(let i=0;i<200;i++){
    const result=await read();
    if(ready(result)) return result;
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.fail('Outlook sync did not complete');
}
const waitMail=(api,a,status)=>eventually(()=>api(mailRoute,a),mail=>mail.status===status);

test('Outlook rejects anonymous, stale, cross-origin and obsolete device requests',async t=>{
  const {api}=setup(t);
  const a=await api('register',null,{...fields,username:'Student'});
  const connect={action:'connect'};
  await api(mailRoute,null,null,401);
  await api(mailRoute,{cookie:a.cookie},null,403);
  await api(mailRoute,{...a,uid:'000000001'},connect,401);
  await api(mailRoute,a,connect,403,'https://elsewhere.example');
  assert.equal((await api(mailRoute,a)).configured,false);
  await api(mailRoute,a,connect,503);
  await api(mailRoute,a,{action:'pair',publicKey:token()},400);
  await api(mailRoute+'/push',a,{},404);
});
test('Microsoft consent is bound to the initiating session and used only once',async t=>{
  const {api,start,finish,register,mock}=mailFixture(t);
  const a=await register('Student'), b=await register('OtherStudent');
  const same=await api('login',null,{username:'Student',password:fields.password});
  await finish(b,await start(a),'expired');
  await finish(same,await start(a),'expired');
  await finish(a,await start(a),'expired',{code:'auth-code'},otherOrigin);
  const denied=await start(a);
  await finish(a,denied,'denied',{error:'access_denied'});
  await finish(a,denied,'expired');
  const stale=await start(a);
  await api(mailRoute,a,{action:'disconnect'});
  await finish(a,stale,'expired');
  assert.equal(mock.forms.length,0);
  mock.invalidGrant=true;
  const failed=await start(a);
  await finish(a,failed,'failed');
  await finish(a,failed,'expired');
  assert.equal(mock.forms.length,1);
  assert.equal((await api(mailRoute,a)).connected,false);
});
test('Outlook keeps encrypted per-user digests and syncs after logout and restart',async t=>{
  const {api,start,finish,register,restart,mock,message,row,due}=mailFixture(t);
  const a=await register('Student'), b=await register('OtherStudent'), auth=await start(a);
  await finish(a,auth);
  await finish(a,auth,'expired');
  const mail=await waitMail(api,a,'ready');
  assert.equal(mail.items.length,1);
  assert.equal(mail.items[0].subject,message.subject);
  assert.equal(mail.items[0].webLink,message.webLink);
  assert.doesNotMatch(JSON.stringify(mail),/private-(?:access|refresh|secret|cursor)|bodyPreview|graph-id/);
  assert.deepEqual((await api(mailRoute,b)).items,[]);
  assert.equal(mock.forms.length,1);
  const form=mock.forms[0];
  assert.equal(form.get('grant_type'),'authorization_code');
  assert.equal(form.get('redirect_uri'),auth.get('redirect_uri'));
  assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'),auth.get('code_challenge'));
  assert.equal(mock.pages[0].auth,'Bearer private-access');
  assert(row(a).payload && row(a).credential);
  assert.doesNotMatch(JSON.stringify(row(a)),/private-|outlook\.live|graph-id/);
  assert(row(a).next_sync>=mail.updatedAt+14*60000 && row(a).next_sync<=mail.updatedAt+16*60000);
  await api('logout',a,{});
  mock.graph=()=>Response.json({value:[{id:message.id,'@removed':{reason:'deleted'}}],'@odata.deltaLink':deltaURL});
  due(a);
  restart();
  // No session for this user or browser request triggers this update.
  await eventually(()=>row(a),r=>r.next_sync>0 && r.status==='ready');
  assert.equal(mock.forms[1].get('refresh_token'),'private-refresh-1');
  assert.equal(mock.pages[1].url,deltaURL);
  const again=await api('login',null,{username:'Student',password:fields.password});
  assert.deepEqual((await api(mailRoute,again)).items,[]);
  await api('account/delete',again,{confirm:'DELETE',password:fields.password});
  assert.equal(row(a),undefined);
});
test('A temporary error preserves the digest, and a revoked refresh token requires reauthorization',async t=>{
  const {api,start,finish,register,mock,row,due,restart}=mailFixture(t);
  const a=await register('Student');
  await finish(a,await start(a));
  const saved=await waitMail(api,a,'ready');
  mock.graph=()=>Response.json({error:{code:'ServiceUnavailable'}},{status:503});
  due(a);
  restart();
  const retry=await waitMail(api,a,'retry');
  assert.deepEqual(retry.items,saved.items);
  assert.equal(retry.updatedAt,saved.updatedAt);
  assert(row(a).next_sync>Date.now());
  mock.invalidGrant=true;
  due(a);
  restart();
  await waitMail(api,a,'reauth');
  assert.equal(mock.forms.at(-1).get('refresh_token'),'private-refresh-2');
  assert.equal(mock.pages.length,2);
});
test('Disconnect prevents an outstanding sync from restoring deleted mail',async t=>{
  const {api,start,finish,register,mock,row}=mailFixture(t);
  const a=await register('Student');
  await finish(a,await start(a));
  await waitMail(api,a,'ready');
  const reply=mock.graph, pending=Promise.withResolvers();
  mock.graph=()=>pending.promise;
  assert.equal((await api(mailRoute,a,{action:'sync'})).status,'syncing');
  await eventually(()=>mock.pages.length,n=>n===2);
  const offline=await api(mailRoute,a,{action:'disconnect'});
  assert.equal(offline.connected,false);
  assert.deepEqual(offline.items,[]);
  pending.resolve(reply());
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(row(a),undefined);
  assert.deepEqual((await api(mailRoute,a)).items,[]);
});
test('Legacy device mail stays private and is cleared on disconnect or new consent',async t=>{
  const {file,api,start,finish,register,restart,message}=mailFixture(t);
  const a=await register('Student'), b=await register('OtherStudent');
  const db=new DatabaseSync(file),box=vault(config.key),now=Date.now();
  t.after(()=>db.close());
  const old={subject:'Legacy summary',sender:'Example',summary:'明天前确认。',
    webLink:message.webLink,receivedDateTime:new Date(now).toISOString()};
  for(const user of [a,b]) {
    const uid=Number(user.uid),payload=box.seal('omni:mail:v1:'+uid+':'+now,[old]);
    db.prepare('INSERT INTO omni_mail(uid,public_key,issued,updated,payload) VALUES(?,?,?,?,?)')
      .run(uid,token(),now,now,payload);
    db.prepare('INSERT INTO omni_mail_clock VALUES(?,?)').run(uid,now);
  }
  restart();
  const saved=await api(mailRoute,a);
  assert.equal(saved.status,'legacy');
  assert.equal(saved.connected,false);
  assert.deepEqual(saved.items,[old]);
  assert.deepEqual((await api(mailRoute,a,{action:'disconnect'})).items,[]);
  assert.deepEqual((await api(mailRoute,b)).items,[old]);
  await finish(b,await start(b));
  assert.deepEqual((await waitMail(api,b,'ready')).items.map(item=>item.subject),[message.subject]);
  for(const table of ['omni_mail','omni_mail_clock'])
    assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get().n,0);
});


const inboxTime=Date.parse('2026-12-13T12:00:00Z');
const inboxPath='https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta';
const inboxCursor="https://graph.microsoft.com/v1.0/me/mailfolders('AQMk=')/messages/delta?$deltaToken=x%2By";
const inboxPage=(value,link=inboxCursor)=>Response.json({value,'@odata.deltaLink':link});
const inboxRow=(id,overrides={})=>({id,subject:'Test '+id,from:{emailAddress:{name:'Student Office'}},
  bodyPreview:'Please submit the revised application by Friday at 5pm. Private trailing content.',
  receivedDateTime:'2026-12-13T11:00:00.1234567Z',webLink:'https://outlook.live.com/owa/?ItemID='+id,...overrides});
const inboxFetch=(fetchImpl,previous=null,now=inboxTime)=>runInboxDelta({accessToken:'mock-token',previous,now,fetchImpl});

test('Graph reads only inbox previews and follows empty pages, then merges read, removed and updated messages',async()=>{
  const calls=[],next=inboxPath+'?$skiptoken=abc%3D';
  const state=await inboxFetch(async(url,options)=>{
    calls.push({url,options});
    return calls.length===1?Response.json({value:[],'@odata.nextLink':next}):
      inboxPage([inboxRow('keep'),inboxRow('drop'),inboxRow('change')]);
  });
  const first=new URL(calls[0].url);
  assert.equal(first.origin+first.pathname,inboxPath);
  assert.equal(first.searchParams.get('$select'),'id,subject,from,bodyPreview,receivedDateTime,importance,flag,webLink,isRead');
  assert.equal(first.searchParams.get('$filter'),'receivedDateTime ge 2026-12-06T12:00:00.000Z');
  assert.equal(calls[1].url,next);
  assert.equal(calls[1].options.headers.Authorization,'Bearer mock-token');
  assert.equal(calls[1].options.redirect,'error');
  assert.equal(state.items.length,3);
  const original=state.items[0];
  assert.match(original.summary,/提交.*Friday at 5pm/);
  assert.equal(original.sender,'Student Office');
  assert.equal(original.receivedDateTime,'2026-12-13T11:00:00.123Z');
  assert.doesNotMatch(JSON.stringify(state),/Private trailing content|bodyPreview|mock-token/);
  let requestURL;
  const update=await inboxFetch(url=>{
    requestURL=url;
    return inboxPage([{id:'drop','@removed':{reason:'deleted'}},{id:'keep',isRead:true},
      {id:'change',importance:'high',bodyPreview:'请在明天前确认会议时间。'}]);
  },state);
  assert.equal(requestURL,inboxCursor);
  assert.equal(update.items.length,2);
  assert.match(update.items[0].summary,/确认.*明天/);
  assert.deepEqual(update.items[1],original);
  assert.equal(update.entries[1].read,true);
  assert.deepEqual((await inboxFetch(()=>inboxPage([]),update,inboxTime+7*86400000)).items,[]);
  assert.equal(state.items.length,3);
  const promoted=await inboxFetch(url=>url===inboxCursor?
    inboxPage([{id:'new-flag',flag:{flagStatus:'flagged'}}]):
    inboxPage([inboxRow('new-flag',{bodyPreview:'For your information.',flag:{flagStatus:'flagged'}})]),update);
  assert.deepEqual(promoted.items.map(i=>i.subject),['Test new-flag']);
});

test('Graph filters credentials, promotions, off-site links and stale mail before ranking',async()=>{
  const forbidden=['Your verification code is 123456','登录验证码 123456','One-time password','Please verify your email',
    'Sign-in link','Reset your password','Special offer, please reply','Newsletter · unsubscribe','Discount 50% off'];
  const rows=forbidden.map((bodyPreview,i)=>inboxRow(String(i),{importance:'high',bodyPreview}));
  for (const webLink of ['http://outlook.live.com/','https://outlook.office.com@evil.example/',
    'https://outlook.office.com.evil.example/','https://outlook.live.com/\\malformed','javascript:alert(1)'])
    rows.push(inboxRow('bad'+rows.length,{webLink}));
  rows.push(inboxRow('old',{receivedDateTime:'2026-12-06T11:59:59Z'}),
    inboxRow('normal',{bodyPreview:'For your information.'}),
    inboxRow('flag',{bodyPreview:'Your application was accepted.',flag:{flagStatus:'flagged'}}),
    inboxRow('meet',{bodyPreview:'Meeting rescheduled to Friday at 10am'}),
    inboxRow('due',{bodyPreview:'Deadline tomorrow. Please review https://example.test/secret.'}));
  const result=await inboxFetch(()=>inboxPage(rows));
  assert.deepEqual(result.items.map(i=>i.subject),['Test flag','Test due','Test meet']);
  assert.match(result.items[0].summary,/application.*accepted/);
  assert.match(result.items[2].summary,/会议.*Friday/);
  assert.doesNotMatch(JSON.stringify(result),/example\.test|123456|Your application was accepted|Meeting rescheduled to Friday at 10am/);
  const many=await inboxFetch(()=>inboxPage(Array.from({length:80},(_,i)=>inboxRow(String(i)))));
  assert.equal(many.items.length,12);
  assert.equal(many.entries.length,36);
});

test('Graph resets expired state once and rejects unsafe cursors, partial rounds and oversized responses',async()=>{
  const original=await inboxFetch(()=>inboxPage([inboxRow('before')]));
  for (const expired of [new Response(null,{status:410}),Response.json({error:{code:'SyncStateNotFound'}},{status:400})]) {
    const calls=[];
    const reset=await inboxFetch(url=>{
      calls.push(url);
      return calls.length===1?expired:inboxPage([inboxRow('after')]);
    },original);
    assert.equal(calls[0],inboxCursor);
    assert.equal(new URL(calls[1]).searchParams.has('$filter'),true);
    assert.deepEqual(reset.items.map(i=>i.subject),['Test after']);
  }
  const evil='https://graph.microsoft.com.evil.example/v1.0/me/mailFolders/inbox/messages/delta?token=secret';
  let sent=0;
  await assert.rejects(inboxFetch(()=>{sent++;return inboxPage([]);},{cursor:evil,entries:[]}),{status:502});
  assert.equal(sent,0);
  for (const link of [evil,inboxPath.replace('https:','http:')+'?x=1','https://graph.microsoft.com/v1.0/me?x=1']) {
    await assert.rejects(inboxFetch(()=>{sent++;return Response.json({value:[],'@odata.nextLink':link});}),{status:502});
  }
  assert.equal(sent,3);
  for (const page of [{value:[]},{value:[],'@odata.nextLink':inboxCursor,'@odata.deltaLink':inboxCursor},
    {value:[inboxRow('x')],'@odata.nextLink':inboxCursor},
    {value:[],'@odata.deltaLink':inboxCursor,padding:'x'.repeat(1048576)}])
    await assert.rejects(inboxFetch(()=>Response.json(page),original),{status:502});
  await assert.rejects(inboxFetch(()=>new Response('private error',{status:429,headers:{'Retry-After':'90'}})),
    {message:'outlook_graph',status:429,retryAfterMs:90000});
  await assert.rejects(inboxFetch(()=>{throw Error('private cursor and URL');}),{message:'outlook_graph',status:502});
  let pages=0;
  await assert.rejects(inboxFetch(()=>Response.json({value:[],'@odata.nextLink':inboxPath+'?$skiptoken='+ ++pages})),{status:502});
  assert.equal(pages,64);
});

test('experiment tokens scope reports to one device and keep summaries, billing and viewer access private',async t=>{
  const {api,fetch,restart,file}=setup(t);
  const a=await api('activate',null,{...fields,username:'DeviceOwner',activation});
  const b=await api('register',null,{...fields,username:'DeviceUser'});
  const call=(body,status=200,who=a)=>api('omni/experiments',who,body,status);
  await call(null,401,null);
  await call(null,403,{cookie:a.cookie});
  const {token:key,device}=await call({action:'create',name:'Lab-private',kind:'ssh'});
  const {token:view,device:reader}=await call({action:'create',name:'Mac',kind:'viewer'});
  assert.equal((await call()).devices[0].token,undefined);
  assert.deepEqual((await call(null,200,b)).devices,[]);
  await call({action:'revoke',device},404,b);
  const now=Date.now(),run={id:'hello-world',name:'baseline',project:'private',command:'python train.py',
    started:now-1000,updated:now,status:'running',log:'private stdout',metrics:{acc:.5},history:[{step:1,metrics:{acc:.5}}]};
  const sample={sampledAt:now,gpu:[{name:'A100',util:50,total:80000,used:70000}],run};
  const report=async(body,status=200,token=key,site=origin)=>{
    const res=await fetch('/api/omni/agent',{method:'POST',headers:{'Content-Type':'application/json',
      origin:site,Authorization:'Bearer '+token},body:JSON.stringify(body)});
    const result=await res.json();
    assert.equal(res.status,status,result.error);
    return result;
  };
  await report(sample,401,'bad');
  await report(sample,403,key,'https://other.example');
  await report(sample,403,view);
  await report({action:'read'},400);
  await report({...sample,run:{...run,links:['not-owned']}},400);
  await report({...sample,run:{...run,metrics:{loss:'oops'}}},400);
  await report({...sample,run:{...run,log:'x'.repeat(16001)}},400);
  await report({...sample,x:'x'.repeat(131072)},413);
  assert.equal((await report(sample)).device,device);
  const ref={device,id:run.id};
  await call({...ref,action:'detail'},404,b);
  await call({...ref,action:'link',links:['paper-one']});
  await call({action:'billing',device,rate:3,budget:10,billingStart:now,billingEnd:0,expires:0});
  await report({...sample,run:{...run,updated:now+1,status:'completed'}});
  await report({...sample,sampledAt:now-5000,run:{...run,updated:now+2}});
  restart();
  const snapshot=await report({action:'read'},200,view);
  assert.equal(snapshot.devices.length,1);
  assert.equal(snapshot.devices[0].lastSeen,now);
  assert.equal(snapshot.devices[0].rate,3);
  assert.equal(snapshot.runs[0].status,'completed');
  assert.equal(snapshot.runs[0].log,undefined);
  assert.deepEqual(snapshot.runs[0].links,[]);
  assert.deepEqual((await call()).runs[0].links,['paper-one']);
  const detail=await call({...ref,action:'detail'});
  assert.equal(detail.run.log,run.log);
  const db=new DatabaseSync(file,{readOnly:true});
  t.after(()=>db.close());
  const stored=JSON.stringify(db.prepare('SELECT * FROM omni_devices').all())+JSON.stringify(db.prepare('SELECT * FROM omni_runs').all());
  assert.ok(!stored.includes(key) && !stored.includes(view) && !stored.includes('private'));
  await call({...ref,action:'delete'});
  await report(sample);
  assert.equal((await call()).runs.length,0);
  await call({action:'revoke',device});
  await report(sample,401);
  await call({action:'revoke',device:reader});
  await report({action:'read'},401,view);
  assert.equal((await call()).runs.length,0);
});
