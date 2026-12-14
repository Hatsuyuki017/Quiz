import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config.mjs';
import { token, digest } from '../server/secrets.mjs';
import { directory, validStudy } from '../server/directory.mjs';
import validation from '../js/validation.js';

const template = JSON.parse(readFileSync('templates/bank.template.json'));
const activation = token(), origin = 'https://ledger.example';
const config = readConfig({DATA_KEY:token(),OWNER_SETUP_HASH:digest(activation),APP_ORIGIN:origin});
const fields = {school:'清华大学',department:'计算机科学与技术系',major:'计算机科学与技术',grade:'2025级',password:'Q7'+token().slice(0,16)};
function setup(t) {
  const temp = mkdtempSync(join(tmpdir(),'ledger-test-'));
  const file = join(temp,'ledger.sqlite');
  let app = createApp(file,config);
  t.after(()=>{ app.close(); rmSync(temp,{recursive:true,force:true}); });
  async function request(path, cookie = '', body, expected = 200, source = origin) {
    const opts = {headers:{cookie,origin:source,'Content-Type':'application/json'}};
    if (body !== undefined) Object.assign(opts,{method:'POST',body:typeof body === 'string' ? body : JSON.stringify(body)});
    const response = await app.fetch(new Request(origin + '/api/' + path,opts));
    const value = await response.json();
    assert.equal(response.status,expected,path + ' ' + JSON.stringify(value).slice(0,150));
    // Item 18 changed one part of this contract: the credential-free public list,
    // public details, public versions and the school directory (GET, 200) are
    // shared-cacheable for 60 seconds with an ETag. Everything else, including
    // every error and every account route, stays no-store.
    const sharedRead = (body === undefined && expected === 200 && /^(public(\/|$|\?)|directory$)/.test(path));
    assert.equal(response.headers.get('cache-control'),sharedRead ? 'public, max-age=60, stale-while-revalidate=300' : 'no-store',path);
    if (sharedRead) assert.ok(response.headers.get('etag'),path);
    return {value,headers:response.headers,cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  return {request,file,fetch:path=>app.fetch(new Request(origin+path)),restart(){ app.close(); app = createApp(file,config); }};
}

test('account site serves the same local fonts as the static build',async t=>{
  const {fetch}=setup(t);
  const page=await fetch('/');
  assert.match(page.headers.get('content-security-policy'),/font-src 'self';/);
  assert.match(await page.text(),/css\/fonts\.css/);
  const css=await (await fetch('/css/fonts.css')).text();
  const paths=Array.from(css.matchAll(/url\(\.\.(\/vendor\/typography\/[^)]+)\)/g),m=>m[1]);
  assert(paths.length>0);
  for(const path of paths){
    const file=await fetch(path);
    assert.equal(file.status,200,path);
    assert.equal(file.headers.get('content-type'),'font/woff2');
    assert.deepEqual(Buffer.from(await file.arrayBuffer()),readFileSync('.'+path));
  }
  assert.equal((await fetch('/vendor/typography/unlisted.json')).status,404);
});

test('Quiz and Omni serve every approved palette image referenced by app.css',async t=>{
  const {fetch}=setup(t);
  const artwork=['gnr','aladdin-sane','unknown-pleasures','cyberpunk-edgerunners','kanagawa','attack-on-titan','ghost-of-tsushima','slam-dunk'];
  for (const prefix of ['/','/omni/']) {
    const css=await (await fetch(prefix+'css/app.css')).text();
    for (const name of artwork) {
      const asset='css/icons/'+name+'.png';
      assert(css.includes('url(icons/'+name+'.png)'),name);
      const res=await fetch(prefix+asset);
      assert.equal(res.status,200,prefix+asset);
      assert.equal(res.headers.get('content-type'),'image/png');
      assert.deepEqual(Buffer.from(await res.arrayBuffer()),readFileSync(asset));
    }
    assert.equal((await fetch(prefix+'css/icons/unknown.png')).status,404);
  }
});

test('directory covers mainland, Hong Kong, Macao and Taiwan and uses closed lists',()=>{
  assert(directory.schools.length >= 3421);
  for (const s of ['北京大学','澳门大学','国立台湾大学','香港大学','南华大学（台湾）','南华大学（湖南）']) assert(directory.schools.includes(s));
  assert(validStudy(fields));
  for(const key of ['school','department','major','grade']) assert(!validStudy({...fields,[key]:'自填'}));
  assert(!validStudy({...fields,department:'清华大学深圳国际研究生院',school:'北京大学'}));
  assert.throws(()=>readConfig({APP_ORIGIN:'http://public.example'}));
});

test('enrollment cohorts and the Ocean University of China department are checked on registration',async t=>{
  const {request}=setup(t);
  const {value:{grades,departments}}=await request('directory');
  const current=new Date(Date.now()+8*3600000).getUTCFullYear();
  assert.deepEqual(grades,Array.from({length:current-1999},(_,i)=>(current-i)+'级'));
  const profile={...fields,username:'海德同学',school:'中国海洋大学',department:'海德学院'};
  assert.equal(departments[profile.school].filter(name=>name===profile.department).length,1);
  assert(!validStudy({...fields,department:'海德学院'}));
  for (const grade of ['大一','2025',current+1+'级']) await request('register','',{...profile,grade},400);
  const {value:{user}}=await request('register','',profile);
  assert.equal(user.department,'海德学院');
  assert.equal(user.grade,'2025级');
});

test('existing banks and four-type template accepted, malformed items fail as a unit',()=>{
  for (const name of ['mao','xi']) {
    const bank = JSON.parse(readFileSync('banks/sizheng/'+name+'.json'));
    assert.equal(validation.publishable(bank).questions.length,bank.questions.length);
  }
  assert.equal(validation.publishable(template).questions.length,4);
  assert.equal(validation.publishable(JSON.parse(readFileSync('templates/quickstart.zh.json'))).questions.length,1);
  for (const corrupt of [
    b=>b.questions.push(b.questions[0]), b=>b.questions[1].answer='Z',
    b=>b.questions[2].options[0].label='__proto__', b=>b.questions[0].unit='other',
    b=>b.questions[3].answer.pop(), b=>b.questions[0].difficulty='<img>',
    b=>b.questions[0].id='constructor', b=>b.questions[0].tags=['__proto__'],
    b=>b.questions[1].options[0].label='B'
  ]) {
    const bad = structuredClone(template); corrupt(bad);
    assert.throws(()=>validation.publishable(bad));
  }
});

test('Quizzz imports recover only missing catalog terms and preserve all original questions',async t=>{
  const {request}=setup(t);
  const {cookie}=await request('register','',{...fields,username:'题库测试'});
  const files=['statx303','advanced-optimisation','stat3006'];
  for (const name of files) {
    const classified=JSON.parse(readFileSync('banks/2026-s2/'+name+'.json'));
    const original=structuredClone(classified);
    delete original.course.term;
    const {value:{id}}=await request('banks',cookie,original,201);
    const path='banks/'+id;
    assert.deepEqual((await request(path,cookie)).value,classified);
    await request(path+'/versions',cookie,{bank:original,base:1,note:'保留原格式'},201);
    assert.deepEqual((await request(path,cookie)).value,classified);
  }
  const sample=JSON.parse(readFileSync('banks/2026-s2/statx303.json'));
  delete sample.course.term;
  for (const change of [{title:'另一门课'},{code:'NEW'},{institution:'北京大学'},{term:'S2'}]) {
    await request('banks',cookie,{...sample,course:{...sample.course,...change}},400);
  }
  await request('banks',cookie,{...sample,id:'other-2026s2'},400);
  const custom={...sample,course:{...sample.course,term:'2027-s1'}};
  const {value:{id}}=await request('banks',cookie,custom,201);
  assert.deepEqual((await request('banks/'+id,cookie)).value,custom);
});

test('owner reservation, concurrent registration, encrypted storage, cookies and session revocation',async t=>{
  const {request,file,fetch,restart}=setup(t);
  for(const path of ['/server/schema.sql','/.env','/server/data/schools.json','/ledger.sqlite','/tests/service.test.mjs']) {
    assert.equal((await fetch(path)).status,404);
  }
  assert.equal((await fetch('/')).status,200);
  assert.equal((await fetch('/templates/quickstart.zh.json')).status,200);
  const allTypes=await fetch('/templates/all-types.zh.json');
  assert.equal(allTypes.status,200);
  assert.deepEqual(await allTypes.json(),JSON.parse(readFileSync('templates/all-types.zh.json')));
  assert.equal((await fetch('/banks/coverage.json')).status,404);
  assert.equal((await fetch('/banks/sizheng/mao.json')).status,200);
  assert.match(await (await fetch('/js/config.js')).text(),/accountHost/);
  const form={...fields,username:'测试同学A',email:'alice@example.com',uid:1,owner:true};
  await request('register','',form,403,'https://evil.example');
  await request('register','',{...form,major:'我的新专业'},400);
  await request('activate','',{...form,activation:'wrong'},403);
  const alice=await request('register','',form);
  assert.equal(alice.value.user.uid,'000000002');
  assert.equal(alice.value.user.owner,false);
  assert.match(alice.headers.get('set-cookie'),/^__Host-ql=.+HttpOnly.+SameSite=Lax.+Secure/);
  await request('register','',{...form,username:'测试同学a'},409);
  const more=await Promise.all(['同学B','同学C'].map(username=>request('register','',{...fields,username})));
  assert.deepEqual(more.map(v=>v.value.user.uid).sort(),['000000003','000000004']);
  const owner=await request('activate','',{...fields,username:'站长',activation});
  assert.equal(owner.value.user.uid,'000000001');
  await request('activate','',{...fields,username:'假站长',activation},403);
  // Item 08: the owner lookup no longer returns contact or study details (previously it returned the email).
  const looked=(await request('owner/users/000000002',owner.cookie)).value.user;
  assert.deepEqual(Object.keys(looked).sort(),['avatar','uid','username']);
  assert.equal(looked.email,undefined);
  await request('owner/users/000000002',more[0].cookie,undefined,403);
  await request('me',alice.cookie,undefined,403,'https://evil.example');
  const {value:{id}}=await request('banks',alice.cookie,template,201);
  restart();
  assert.equal((await request('me',alice.cookie)).value.user.email,form.email);
  const db = new DatabaseSync(file,{readOnly:true});
  for (const table of ['users','sessions','banks']) {
    const dump=JSON.stringify(db.prepare('SELECT * FROM '+table).all());
    for(const secret of [form.username,form.email,fields.password,fields.department,alice.cookie.split('=')[1],template.course.title,template.questions[0].question]) {
      assert(!dump.includes(secret));
    }
  }
  db.close();
  await request('logout',alice.cookie,{});
  await request('banks/'+id,alice.cookie,undefined,401);
  await request('login','',{...form,password:'Q7'+token().slice(0,16)},401);
  const again=await request('login','',form);
  assert.deepEqual((await request('banks/'+id,again.cookie)).value,template);
  const writable=new DatabaseSync(file);
  writable.exec('UPDATE sessions SET expires=0'); writable.close();
  await request('banks',again.cookie,undefined,401);
  assert.throws(()=>createApp(file,{...config,key:token()}),/DATA_KEY/);
});

test('private, withdrawn, rejected and approved states enforce access and single publication',async t=>{
  const {request}=setup(t);
  const a=(await request('register','',{...fields,username:'作者'})).cookie;
  const b=(await request('register','',{...fields,username:'读者'})).cookie;
  const admin=(await request('activate','',{...fields,username:'站长',activation})).cookie;
  await request('banks','',template,401);
  await request('banks',a,'{bad}',400);
  await request('banks',a,{...template,questions:[]},400);
  await request('banks',a,'x'.repeat(validation.limit+1),413);
  const raw={...template,secret:'secret-example',meta:{authors:['secret-example']}};
  const {value:{id}}=await request('banks',a,raw,201);
  const path='banks/'+id;
  await request(path,'',undefined,401);
  await request(path,b,undefined,404);
  await request(path+'/preview',b,undefined,404);
  await request(path+'/submit',b,{},404);
  await request(path+'/remove',b,{},404);
  assert.equal((await request('banks',b)).value.length,0);
  // Item 08: the owner no longer reads private originals by default (previously 200 with the raw file).
  await request(path,admin,undefined,404);
  await request(path+'/preview',admin,undefined,404);
  assert.deepEqual((await request('owner/queue',admin)).value,[]);
  await request(path+'/submit',a,{school:raw.course.institution},400);
  await request(path+'/submit',a,{school:raw.course.institution,version:1});
  await request(path+'/submit',a,{school:raw.course.institution,version:1},409);
  // A pending submission is visible only as the allow-listed preview, never as the original.
  await request(path,admin,undefined,404);
  assert(!JSON.stringify((await request(path+'/preview',admin)).value).includes('secret-example'));
  // The author can grant a time-limited, audited look at the original.
  await request('owner/original/'+id,admin,undefined,403);
  await request(path+'/grant',a,{days:3});
  assert.deepEqual((await request('owner/original/'+id,admin)).value,raw);
  await request('owner/original/'+id,b,undefined,403);
  assert.ok((await request('owner/audit',admin)).value.some(e=>e.action==='original.read' && e.target===id));
  assert.equal((await request('owner/queue',admin)).value.length,1);
  await request('owner/queue',b,undefined,403);
  const review='owner/review/'+id;
  const queued=(await request('owner/queue',admin)).value[0];
  const yes={decision:'approved',submitted:queued.submitted,version:1};
  await request(review,a,yes,403);
  await request(path+'/withdraw',a,{});
  // Withdrawing removes the preview grant as well.
  await request('owner/original/'+id,admin,undefined,403);
  await request(review,admin,yes,409);
  await request(path+'/submit',a,{school:raw.course.institution,version:1});
  await request(review,admin,{...yes,decision:'rejected',feedback:'来源缺失'},409);
  const again=(await request('owner/queue',admin)).value[0];
  await request(review,admin,{decision:'rejected',feedback:'来源缺失',submitted:again.submitted,version:1});
  assert.equal((await request('banks',a)).value[0].feedback,'来源缺失');
  assert.deepEqual((await request('public')).value,[]);
  const second=(await request('banks',a,raw,201)).value.id;
  await request('banks/'+second+'/submit',a,{school:raw.course.institution,version:1});
  const preview=(await request('banks/'+second+'/preview',admin)).value;
  const token2=(await request('owner/queue',admin)).value[0];
  const approve={decision:'approved',submitted:token2.submitted,version:1};
  await request('owner/review/'+second,admin,approve);
  await request('owner/review/'+second,admin,approve,409);
  const list=await request('public','',undefined,200,'https://hatsuyuki017.github.io');
  assert.equal(list.headers.get('access-control-allow-origin'),'*');
  assert.equal(list.value.length,1);
  const pub=list.value[0];
  assert(!('uid' in pub));
  assert.notEqual(pub.id,second);
  await request('banks/'+second+'/remove',a,{});
  const published=(await request('public/'+pub.id)).value;
  assert.deepEqual(published,{...preview,id:pub.id});
  assert(!JSON.stringify(published).includes('secret-example'));
  await request('public/'+second,'',undefined,404);
});

test('overseas directory keeps countries, names, institution-specific units and program suggestions aligned',()=>{
  const {schools,schoolRegions,departments,schoolMajors,aliases,international,majors,common}=directory;
  assert.equal(new Set(schools).size,schools.length);
  assert.equal(schools.length,schoolRegions.length);
  assert.ok(schoolRegions.filter(Boolean).length>9000);
  assert.ok(new Set(schoolRegions.filter(Boolean)).size>=190);
  for (const [school,code] of [['Adelaide University','AU'],['University of Adelaide','AU'],
    ['University of Sydney','AU'],['Massachusetts Institute of Technology','US'],['University of Oxford','GB'],
    ['University of Tokyo','JP'],['National University of Singapore','SG'],['University of Toronto','CA'],
    ['ETH Zurich','CH'],['University of Cape Town','ZA'],['Universidad de Buenos Aires','AR']]) {
    assert.equal(schoolRegions[schools.indexOf(school)],code,school);
  }
  assert.ok(aliases['Adelaide University'][0].includes('阿德莱德'));
  assert.ok(aliases['University of New South Wales'][1].includes('UNSW'));
  assert.ok(aliases['School of Computer Science and Information Technology'][1].includes('CSIT'));
  assert.ok(departments['Adelaide University'].includes('Australian Institute for Machine Learning'));
  assert.ok(departments['University of Adelaide'].includes('School of Computer and Mathematical Sciences'));
  assert.ok(international.license.includes('Hipo'));
  assert.ok(international.majors.every(v=>majors.includes(v)));
  assert.ok(international.departments.every(v=>common.includes(v)));
  for (const [school,options] of Object.entries(schoolMajors)) {
    assert.ok(schools.includes(school));
    assert.ok(options.every(v=>majors.includes(v)),school);
  }
  const choices=new Set([...schools,...majors,...common,...Object.values(departments).flat()]);
  for (const key of Object.keys(aliases)) assert.ok(choices.has(key),key);
});

test('overseas owner activation and student registration use closed lists and persist after restart',async t=>{
  const {request,restart}=setup(t);
  const base={...fields,school:'Adelaide University',department:'School of Computer Science and Information Technology',
    major:'Artificial Intelligence and Machine Learning',username:'海外站长',activation};
  const {value:d}=await request('directory');
  assert.ok(d.schoolMajors[base.school].includes(base.major));
  assert.ok(d.departments[base.school].includes(base.department));
  const owner=await request('activate','',base);
  assert.equal(owner.value.user.uid,'000000001');
  assert.equal(owner.value.user.major,base.major);
  const student={...fields,username:'海外同学',school:'University of Sydney',major:'Computer Science',department:'School of Computer Science'};
  for (const patch of [{department:base.department},{major:'not listed'},{school:'AU'},{school:'USYD'}])
    await request('register','',{...student,...patch},400);
  const author=await request('register','',student);
  restart();
  assert.equal((await request('me',author.cookie)).value.user.school,student.school);
  assert.equal((await request('me',owner.cookie)).value.user.department,base.department);
  assert.ok(validStudy({...student,school:'University of Otago',department:'Department of Computer Science'}));
});
