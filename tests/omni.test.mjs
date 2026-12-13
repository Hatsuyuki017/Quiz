import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Script} from 'node:vm';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {createApp} from '../server/app.mjs';
import {readConfig} from '../server/config.mjs';
import {token,digest,vault} from '../server/secrets.mjs';
import {omniService} from '../server/omni/service.mjs';
const origin='https://quiz.example',activation=token();
const config=readConfig({DATA_KEY:token(),OWNER_SETUP_HASH:digest(activation),APP_ORIGIN:origin});
const fields={school:'清华大学',department:'计算机科学与技术系',major:'计算机科学与技术',grade:'2025级',password:token()};
const doc={app:'omni-blog',version:1,posts:[],drafts:[{id:'new',title:'private-write-test',body:'work'}]};
const calendar={v:2,settings:{},categories:[],entries:[{day:'2026-12-13',start:120,end:150,itemName:'study',id:'one'}]};
function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'omni-')),file=join(dir,'ledger.sqlite');
  let app=createApp(file,config);
  t.after(()=>{app.close();rmSync(dir,{recursive:true,force:true});});
  const fetch=(path,init={})=>app.fetch(new Request(origin+path,init));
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
  return {file,fetch,api,restart:()=>{app.close();app=createApp(file,config);}};
}
test('Omni uses the Quiz shell and a script-pinned, isolated calendar',async t=>{
  const {fetch}=setup(t);
  const root=await fetch('/omni/');
  assert.equal(root.status,200);
  const html=await root.text();
  assert.match(html,/<title>Omni<\/title>/);
  assert.match(html,/omni\.js.*js\/app\.js/);
  assert.doesNotMatch(await (await fetch('/')).text(),/omni\.js/);
  for(const [,file] of html.matchAll(/(?:src|href)="((?:js|css|banks|vendor)\/[^"]+|omni\.(?:css|js))"/g)){
    const r=await fetch('/omni/'+file);
    assert.equal(r.status,200,file);
    if(file.endsWith('.js')) new Script(await r.text(),{filename:file});
  }
  for(const p of ['service.mjs','calendar.html.gz','server/app.mjs','api/me','ledger.sqlite']) assert.equal((await fetch('/omni/'+p)).status,404);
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

// Exercise the signed writer in isolation as well as the real account host's
// session API. This also works on a host predating the machine HTTP route.
function mailWriter(t,file) {
  const db=new DatabaseSync(file),box=vault(config.key),limited=[];
  t.after(()=>db.close());
  const reject=(status,message)=>{throw Object.assign(Error(message),{status});};
  const transaction=fn=>{
    db.exec('BEGIN IMMEDIATE');
    try { const result=fn();db.exec('COMMIT');return result; }
    catch (e) { db.exec('ROLLBACK');throw e; }
  };
  const omni=omniService({db,box,transaction,reject,sql:s=>db.prepare(s),
    throttle:(key,max)=>limited.push([key,max])});
  return {db,box,limited,push:body=>omni.pushMail(body,'test-address')};
}
function device() {
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const pair={action:'pair',publicKey:publicKey.export({format:'jwk'}).x};
  const packet=(uid,issuedAt,items)=>{
    const payload={uid,issuedAt,items};
    const signature=sign(null,Buffer.from('omni-outlook:v1\n'+JSON.stringify(payload)),privateKey).toString('base64url');
    return {payload,signature};
  };
  return {pair,packet};
}
const digestItem={subject:'private-mail-only',sender:'Example',summary:'请确认报名日期。',
  receivedDateTime:'2026-12-13T08:30:00Z',webLink:'https://outlook.office.com/mail/deeplink/read/test'};
test('Outlook is paired by the active account, write-only for the device, and encrypted per UID',async t=>{
  const {api,file,restart}=setup(t);
  const a=await api('register',null,{...fields,username:'MailStudent'});
  const b=await api('register',null,{...fields,username:'OtherStudent'});
  const owner=await api('activate',null,{...fields,username:'Owner',activation});
  const {db,box,push,limited}=mailWriter(t,file);
  const {pair,packet}=device(),other=device(),route='omni/mail';
  await api(route,null,null,401);
  await api(route,{cookie:a.cookie},null,403);
  await api(route,{cookie:a.cookie,uid:b.uid},pair,401);
  await api(route,a,pair,403,'https://other.example');
  for(const body of [{...pair,uid:b.uid},{...pair,publicKey:'bad'}, {action:'disconnect',uid:b.uid},
    {action:'pair',publicKey:'A'.repeat(43)},{revision:0,data:doc}]) await api(route,a,body,400);
  const paired=await api(route,a,pair);
  assert.equal(paired.paired,true);
  assert.equal(paired.updatedAt,null);
  assert.deepEqual(paired.items,[]);
  assert(!Object.hasOwn(paired,'publicKey'));
  await api(route,a,other.pair,409);
  await api(route,b,pair,409);
  await api(route,b,other.pair);
  const now=Date.now(),first=packet(a.uid,now,[digestItem]);
  await assert.rejects(push(other.packet(a.uid,now,[digestItem])),{status:403});
  await assert.rejects(push(packet(b.uid,now,[digestItem])),{status:403});
  await assert.rejects(push({...first,payload:{...first.payload,items:[]}}),{status:403});
  const receipt=await push(first);
  assert.deepEqual(receipt,{ok:true,updatedAt:receipt.updatedAt,count:1});
  assert(Number.isSafeInteger(receipt.updatedAt));
  assert(limited.some(([k,n])=>k.endsWith('test-address') && n>0));
  assert(limited.some(([k,n])=>k.endsWith(':'+Number(a.uid)) && n>0));
  const row=db.prepare('SELECT payload FROM omni_mail WHERE uid=?').get(+a.uid);
  assert.doesNotMatch(row.payload,/private-mail-only|outlook\.office|报名/);
  assert.throws(()=>box.open('omni:mail:v1:'+Number(b.uid)+':'+now,row.payload));
  assert.throws(()=>box.open('omni:mail:v1:'+Number(a.uid)+':'+(now+1),row.payload));
  restart();
  for(const account of [b,owner]) assert.deepEqual((await api(route,account)).items,[]);
  const saved=await api(route,a);
  assert.deepEqual(saved.items,[digestItem]);
  assert.equal(saved.updatedAt,receipt.updatedAt);
  assert.deepEqual((await api(route,a,pair)).items,saved.items);
  await assert.rejects(push(first),{status:409});
  await assert.rejects(push(packet(a.uid,now-1,[])),{status:409});
  assert.equal((await push(packet(a.uid,now+1,[]))).count,0);
  assert.deepEqual((await api(route,a)).items,[]);
  await push(packet(a.uid,now+2,[digestItem]));
  const offline=await api(route,a,{action:'disconnect'});
  assert.equal(offline.paired,false);
  assert.deepEqual(offline.items,[]);
  assert.equal(db.prepare('SELECT 1 FROM omni_mail WHERE uid=?').get(+a.uid),undefined);
  await assert.rejects(push(packet(a.uid,now+3,[])),{status:403});
  await api(route,a,pair);
  await assert.rejects(push(first),{status:409});
  await push(packet(a.uid,now+4,[digestItem]));
  await api('account/delete',a,{confirm:'DELETE',password:fields.password});
  for (const table of ['omni_mail','omni_mail_clock'])
    assert.equal(db.prepare('SELECT 1 FROM '+table+' WHERE uid=?').get(+a.uid),undefined);
  assert((await api(route,b)).paired);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
});
test('Outlook accepts only bounded, recent, signed summaries with trusted links',async t=>{
  const {api,file}=setup(t);
  const account=await api('activate',null,{...fields,username:'Owner',activation});
  const {pair,packet}=device(),{push}=mailWriter(t,file);
  await api('omni/mail',account,pair);
  const now=Date.now(),uid=account.uid,valid=packet(uid,now,[digestItem]);
  for (const bad of [{...valid,uid},{...valid,payload:{...valid.payload,body:'not allowed'}},
    {...valid,signature:'bad'},packet(+uid,now,[]),packet(uid,now-310000,[]),packet(uid,now+310000,[]),
    packet(uid,now,Array(13).fill(digestItem))]) await assert.rejects(push(bad),{status:400});
  for (const change of [{subject:'a'.repeat(241)},{sender:'x'.repeat(121)},{summary:'x'.repeat(401)},
    {body:'unwanted'},{receivedDateTime:'tomorrow'},{summary:''},{sender:null},{subject:'bad\nline'},
    ...['javascript:alert(1)','http://outlook.live.com/','https://outlook.office.com.evil.example/',
      'https://outlook.office.com@evil.example/','https://outlook.office.com:444/',
      'https://outlook.live.com/'+'x'.repeat(8192)].map(webLink=>({webLink}))]) {
    await assert.rejects(push(packet(uid,now,[{...digestItem,...change}])),{status:400});
  }
  const large={...digestItem,webLink:'https://outlook.live.com/'+'x'.repeat(8100)};
  await assert.rejects(push(packet(uid,now,Array(12).fill(large))),{status:413});
  assert.equal((await api('omni/mail',account)).updatedAt,null);
  assert.equal((await push(valid)).count,1);
});
