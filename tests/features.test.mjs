import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { totp } from '../server/mfa.mjs';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config.mjs';
import { token,digest,vault } from '../server/secrets.mjs';
import validation from '../js/validation.js';
const origin='https://quiz.test';
const bank=JSON.parse(readFileSync('templates/quickstart.zh.json'));
const privateTemplate={schema:'quiz-ledger/template@1',name:'个人题目模板未公开',
  defaults:{id:'Q1',unit:'U1',type:'true_false',question:'这是私人题干。',answer:false},required:['topic']};
const form={username:'学生甲',password:'Q7'+token().slice(0,16),email:'a@example.test',school:'北京大学',department:'法学院',major:'法学',grade:'2026级'};
const activation=token();
function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'ledger-'));
  const file=join(dir,'test.sqlite');
  const messages=[];
  // Item 05 added a 60-second per-recipient cooldown. These tests exercise code
  // lifetimes and revocation with back-to-back mails, so the cooldown is off here;
  // tests/budgets.test.mjs covers the cooldown, caps and pause switch.
  const config={...readConfig({DATA_KEY:token(),APP_ORIGIN:origin,OWNER_SETUP_HASH:digest(activation)}),sendMail:async message=>messages.push(message),mailLimits:{cooldownMs:0}};
  let app=createApp(file,config);
  t.after(()=>{app.close();rmSync(dir,{recursive:true,force:true});});
  function client() {
    let cookie='';
    return async (path,data,status=200)=>{
      const res=await app.fetch(new Request(origin+'/api/'+path,{
        method:data===undefined?'GET':'POST',headers:{origin,cookie,'Content-Type':'application/json'},
        ...(data instanceof ReadableStream ? {body:data,duplex:'half'} : {body:JSON.stringify(data)})
      }));
      const result=await res.json();
      assert.equal(res.status,status,path+' '+JSON.stringify(result).slice(0,140));
      if (res.headers.has('set-cookie')) cookie=res.headers.get('set-cookie').split(';')[0];
      return result;
    };
  }
  return {client,messages,file,config,restart(){app.close();app=createApp(file,config);},
    async member(extra={}) {const send=client();await send('register',{...form,...extra});return send;},
    async owner() {const send=client();await send('activate',{...form,email:'',username:'管理员',activation});return send;}};
}
const lastCode=messages=>messages.at(-1).text.split('\n')[2];
// Item 11: a review is bound to the submission token and version shown in the reviewer's preview.
async function decide(owner,id,decision='approved') {
  const item=(await owner('owner/queue')).find(x=>x.id===id);
  return owner('owner/review/'+id,{decision,submitted:item.submitted,version:item.version});
}

const defaultAvatar={id:0,bg:12,rim:4,tone:0};
const first={id:0,bg:0,rim:0,tone:0}, last={id:89,bg:17,rim:11,tone:11};
function avatars({avatar,avatarFavorites,avatarRevision,...other}) {
  assert(!('avatarColor' in other));
  return {avatar,avatarFavorites,avatarRevision};
}
const defaults={avatar:defaultAvatar,avatarFavorites:[],avatarRevision:0};

test('shared avatars persist across sessions and cannot change other profile fields or accounts',async t=>{
  const s=setup(t), a=s.client(), other=s.client(), guest=s.client();
  await guest('account/avatar',defaults,401);
  const initial={avatar:last,avatarFavorites:[first,last],avatarRevision:0};
  const signed=await a('register',{...form,...initial,avatarRevision:42});
  assert.deepEqual(avatars(signed.user),initial);
  await a('email/confirm',{code:lastCode(s.messages)});
  assert.deepEqual(avatars((await a('me')).user),initial);
  const b=await other('register',{...form,username:'同学乙',email:''});
  assert.deepEqual(avatars(b.user),defaults);
  const state={avatar:first,avatarFavorites:[first,last],avatarRevision:1};
  assert.deepEqual(await a('account/avatar',{avatar:first,avatarRevision:0,uid:b.user.uid,email:'fake@example.test',owner:true}),state);
  s.restart();
  const me=(await a('me')).user;
  assert.deepEqual(avatars(me),state);
  assert.equal(me.email,form.email);
  assert.equal(me.emailVerified,true);
  assert.equal(me.owner,false);
  assert.deepEqual(avatars((await other('me')).user),defaults);
  assert.deepEqual(avatars((await guest('login',form)).user),state);
  const owner=await s.owner();
  const lookup=(await owner('owner/users/'+me.uid)).user;
  assert.deepEqual(lookup.avatar,first);
  assert(!('avatarFavorites' in lookup));
  assert.deepEqual(await guest('account/avatar',{avatar:first,avatarFavorites:[],avatarRevision:1}),
    {avatar:first,avatarFavorites:[],avatarRevision:2});
  assert.deepEqual(avatars((await a('me')).user),{avatar:first,avatarFavorites:[],avatarRevision:2});
});

test('avatar endpoints reject legacy IDs, unknown fields, invalid ranges and duplicate combinations',async t=>{
  const s=setup(t), send=s.client();
  for (const extra of [{avatar:'fox'},{avatarColor:'auto'},{avatar:null},{avatarFavorites:['cat']}]) {
    await send('register',{...form,...extra},400);
    await send('activate',{...form,...extra,activation},400);
  }
  await send('register',form);
  await send('account/avatar',{avatarRevision:0},400);
  await send('account/avatar',{...defaults,avatarColor:'mint'},400);
  for (const avatarRevision of [undefined,null,'0',-1,0.5,Number.MAX_SAFE_INTEGER+1])
    await send('account/avatar',{avatar:first,avatarRevision},400);
  const invalid=['fox','__proto__','https://example.invalid/a.png',null,[first],{}, {...first,extra:1},
    {id:0,bg:0,tone:0}, JSON.parse('{"id":0,"bg":0,"rim":0,"tone":0,"__proto__":{}}')];
  for (const key of Object.keys(last)) {
    for (const value of [-1,last[key]+1,0.5,'0',false,null]) invalid.push({...first,[key]:value});
  }
  for (const avatar of invalid) {
    await send('account/avatar',{avatar,avatarRevision:0},400);
    await send('account/avatar',{...defaults,avatarFavorites:[avatar]},400);
  }
  for (const avatarFavorites of [null,{},[first,{tone:0,rim:0,bg:0,id:0}]])
    await send('account/avatar',{...defaults,avatarFavorites},400);
  assert.deepEqual(avatars((await send('me')).user),defaults);
});

test('registration, activation and updates support 512 distinct favorites',async t=>{
  const s=setup(t), send=s.client(), owner=s.client();
  const avatarFavorites=Array.from({length:512},(_,i)=>({...last,id:i%90,bg:Math.floor(i/90)}));
  const state={avatar:last,avatarFavorites,avatarRevision:0};
  assert.deepEqual(avatars((await send('register',{...form,...state})).user),state);
  assert.deepEqual(avatars((await owner('activate',{...form,...state,username:'管理员',activation})).user),state);
  await send('account/avatar',{...state,avatarFavorites:[...avatarFavorites,first]},400);
  assert.deepEqual(await send('account/avatar',{...state,avatar:first}),{...state,avatar:first,avatarRevision:1});
});

test('a delayed stale save cannot overwrite another session’s avatar or collection',async t=>{
  const s=setup(t), a=await s.member(), b=s.client();
  await b('login',form);
  let writer;
  const body=new ReadableStream({start(controller){writer=controller;}});
  const pending=a('account/avatar',body,409);
  const data={avatar:last,avatarRevision:0,avatarFavorites:[first]};
  const saved=await b('account/avatar',data);
  writer.enqueue(new TextEncoder().encode(JSON.stringify(defaults)));
  writer.close();
  await pending;
  assert.deepEqual(saved,{...data,avatarRevision:1});
  assert.deepEqual(avatars((await a('me')).user),saved);
  await b('account/avatar',data,409);
});

// Item 09 replaced "8–20 characters with a letter and a digit" by NIST SP 800-63B:
// 15–128 characters, spaces and any script allowed, no composition rule, common or repetitive choices refused.
test('new passwords need 15–128 characters, allow passphrases and refuse common or repetitive ones',async t=>{
  const s=setup(t), guest=s.client();
  for (const bad of ['Ab345678901234','abcdefghijklmnop','zyxwvutsrqponmlk']) assert.equal(validation.validNewPassword(bad),false,bad);
  assert.equal(validation.validNewPassword('  spaces   inside  ok '),true);
  for (const password of ['a1234567','x'.repeat(129),'aaaaaaaaaaaaaaaaaaaa','123456789012345',null]) {
    await guest('register',{...form,password},400);
    await guest('activate',{...form,password,activation},400);
  }
  const lower={...form,password:'correct horse battery staple'};
  const upper={...form,username:'站长乙',activation,password:'一二三四五六七八九十甲乙丙丁戊'+'!'.repeat(113),avatar:last};
  await guest('register',lower);
  await s.client()('login',lower);
  assert.deepEqual((await s.client()('activate',upper)).user.avatar,last);
  await s.client()('login',upper);
});

test('1. verified email, one-use codes and reset revoking every session',async t=>{
  const {client,messages,member}=setup(t), guest=client(), user=await member();
  const match={username:form.username,email:form.email};
  const code=lastCode(messages);
  await guest('reset/request',match);
  assert.equal(messages.length,1);
  await user('email/confirm',{code});
  await user('email/confirm',{code},400);
  assert.equal((await user('me')).user.emailVerified,true);
  assert.deepEqual(await guest('reset/request',match),await guest('reset/request',{username:'未注册'}));
  assert.equal(messages.length,2);
  const reset={code:lastCode(messages),password:'study nine x with spaces'};
  for (const password of ['NoDigits','12345678','ABC1234','b'.repeat(20)]) {
    await guest('reset/confirm',{...reset,password},400);
  }
  await guest('reset/confirm',reset);
  await guest('reset/confirm',reset,400);
  assert.equal((await user('me')).user,null);
  await guest('login',form,401);
  await guest('login',{...form,password:reset.password});
});

test('2. question reports are private and only the owner can close them',async t=>{
  const s=setup(t), a=await s.member(), owner=await s.owner(), other=await s.member({username:'学生乙'});
  const report={bank:'mao',question:'single-mao-15',category:'correction',message:'请复核'};
  await a('tickets',{...report,question:'unknown'},404);
  const {id}=await a('tickets',report,201);
  assert.equal((await other('tickets')).own.length,0);
  assert.equal((await owner('tickets')).open[0].id,id);
  const decision={id,state:'resolved',reply:'已核对'};
  await a('owner/tickets',decision,403);
  await owner('owner/tickets',decision);
  await owner('owner/tickets',decision,409);
  assert.equal((await a('tickets')).own[0].reply,'已核对');
});

test('3. encrypted cross-session practice survives restart and rejects stale writes',async t=>{
  const s=setup(t), a=await s.member(), b=s.client(), other=await s.member({username:'学生乙'});
  await b('login',form);
  const data={stats:{},history:[],notes:{'mao:q1':'私人复习笔记'},daily:{},round:null};
  const body={uid:'000000002',revision:0,data};
  await a('practice',body);
  s.restart();
  assert.deepEqual((await b('practice')).data,data);
  assert.equal((await other('practice')).data,null);
  await b('practice',body,409);
  await other('practice',body,403);
  assert(!readFileSync(s.file).includes(Buffer.from('私人复习笔记')));
  await b('practice',{...body,revision:1,data:{...data,stats:{'mao:q1':{a:'bad'}}}},400);
});

test('question templates are private, encrypted, validated and versioned independently from practice',async t=>{
  const s=setup(t), a=await s.member(), b=s.client(), other=await s.member({username:'学生乙'});
  await b('login',form);
  const path='question-templates', uid='000000002';
  const body={uid,revision:0,data:[privateTemplate]};
  await s.client()(path,undefined,401);
  await s.client()(path,body,401);
  assert.deepEqual(await a(path),{revision:0,data:null});
  for (const data of [null,{},[privateTemplate,privateTemplate],
    [{...privateTemplate,required:['topic','topic']}],[{...privateTemplate,required:['script']}],
    [{...privateTemplate,defaults:{...privateTemplate.defaults,answer:'false'}}]]) {
    await a(path,{...body,data},400);
  }
  const saved=await a(path,{...body,data:[{...privateTemplate,hidden:'not exported'}]});
  assert.equal(saved.revision,1);
  const practice={stats:{},history:[],notes:{},daily:{},round:null};
  await a('practice',{uid,revision:0,data:practice});
  s.restart();
  assert.deepEqual((await b(path)).data,[privateTemplate]);
  assert.deepEqual((await b('practice')).data,practice);
  assert.deepEqual(await other(path),{revision:0,data:null});
  assert(!readFileSync(s.file).includes(Buffer.from(privateTemplate.name)));
  await other(path,body,403);
  await b(path,body,409);
  await b(path,{...body,revision:1,data:[]});
  assert.deepEqual((await a(path)).data,[]);
  assert.equal((await a('practice')).revision,1);
});

test('4. deletion erases private data and sessions, never reassigns a UID or deletes owner',async t=>{
  const s=setup(t), user=await s.member(), other=s.client(), owner=await s.owner();
  await other('login',form);
  const {id}=await user('banks',bank,201);
  await user('banks/'+id+'/versions',{base:1,bank,note:'私有更新'},201);
  await user('banks/'+id+'/submit',{school:form.school,signed:true,version:2});
  await user('practice',{uid:'000000002',revision:0,data:{stats:{},daily:{},notes:{'xi:note':'备忘'},history:[],round:null}});
  await user('question-templates',{uid:'000000002',revision:0,data:[privateTemplate]});
  await user('tickets',{bank:'mao',question:'single-mao-15',category:'report',message:'请核查'},201);
  const deletion={password:form.password,confirm:'DELETE'};
  await user('account/delete',{password:form.password},400);
  await user('account/delete',{...deletion,password:'Q7'+token().slice(0,16)},403);
  await owner('account/delete',deletion,403);
  await user('account/delete',deletion);
  assert.equal((await other('me')).user,null);
  assert.deepEqual((await owner('tickets')).open,[]);
  assert.deepEqual(await owner('owner/queue'),[]);
  await owner('owner/users/000000002',undefined,404);
  const db=new DatabaseSync(s.file,{readOnly:true});
  try {
    for(const table of ['banks','bank_versions','school_tags','submission_options','practice','question_templates','tickets','challenges']) {
      assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get().n,0,table);
    }
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  } finally {db.close();}
  const again=await s.member();
  assert.equal((await again('me')).user.uid,'000000003');
  assert.deepEqual(await again('banks'),[]);
});

function from32(s){
  const bits=[...s].map(c=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('');
  return Buffer.from(bits.match(/.{8}/g).map(b=>parseInt(b,2)));
}
test('5. RFC vector, owner-only activation, replay prevention, recovery and revocation',async t=>{
  assert.equal(totp(Buffer.from('12345678901234567890'),1),'287082');
  const s=setup(t), owner=await s.owner(), a=await s.member(), another=s.client(), fresh=s.client();
  const login={...form,username:'管理员'};
  await another('login',login);
  await a('owner/mfa/begin',form,403);
  const {secret}=await owner('owner/mfa/begin',login);
  const otp=totp(from32(secret),Math.floor(Date.now()/30000));
  const {codes}=await owner('owner/mfa/enable',{otp});
  assert.equal(codes.length,8);
  assert.equal((await another('me')).user,null);
  s.restart();
  const student=await s.client()('login',form);
  assert.equal(student.user.owner,false);
  assert.equal(student.mfaRequired,undefined);
  assert.equal((await fresh('login',{...login,password:'Q7'+token().slice(0,16)},401)).mfaRequired,undefined);
  assert.equal((await fresh('login',login,403)).mfaRequired,true);
  assert.equal((await fresh('me')).user,null);
  await fresh('login',{...login,otp},403);
  assert.equal((await fresh('me')).user,null);
  await fresh('login',{...login,otp:codes[0]});
  await fresh('owner/mfa/disable',{...login,otp:codes[0]},403);
  await fresh('owner/mfa/disable',{...login,otp:codes[1]});
  assert.equal((await fresh('me')).user.mfa,false);
});

test('6. changes keep stable ids, original public version until approval and private drafts private',async t=>{
  const s=setup(t), owner=await s.owner(), user=await s.member(), other=await s.member({username:'学生乙'});
  const {id}=await user('banks',bank,201), path='banks/'+id;
  const approve=()=>decide(owner,id);
  await user(path+'/submit',{school:bank.course.institution,version:1});
  const updated=structuredClone(bank); updated.questions[0].question='新版';
  const edit={bank:updated,base:1,note:'修正题干'};
  await user(path+'/versions',edit,409);
  await approve();
  const pub=(await user('public'))[0].id;
  await other(path+'/versions',edit,404);
  await user(path+'/versions',edit,201);
  await user(path+'/versions',edit,409);
  assert.equal((await user(path+'/versions')).length,2);
  assert.equal((await user('public/'+pub)).questions[0].question,bank.questions[0].question);
  await user(path+'/submit',{school:bank.course.institution,version:2});await approve();
  assert.equal((await user('public')).length,1);
  assert.equal((await user('public/'+pub)).questions[0].question,'新版');
  assert.equal((await user('public/'+pub+'/versions'))[0].note,edit.note);
  assert.deepEqual(await user('public/'+pub+'/versions/1'),{...bank,id:pub});
  assert.deepEqual(await user(path+'/versions/1'),bank);
  await user(path+'/remove',{});
  assert.equal((await user('public/'+pub+'/versions')).length,2);
});

test('7. attribution is opt in and disappears on deletion even without private original',async t=>{
  const s=setup(t), user=await s.member(), owner=await s.owner(), guest=s.client();
  for (const signed of [false,true]) {
    const {id}=await user('banks',bank,201);
    await user('banks/'+id+'/submit',{signed,school:bank.course.institution,version:1});
    await decide(owner,id);
    await user('banks/'+id+'/remove',{});
  }
  const rows=await guest('public');
  assert.equal(rows.filter(x=>x.author===form.username).length,1);
  assert(rows.every(x=>!x.uid && !x.email && x.school===bank.course.institution));
  await user('account/delete',{password:form.password,confirm:'DELETE'});
  assert((await guest('public')).every(x=>!x.author));
});

test('8. a guest can request a school, but registration only accepts approved additions',async t=>{
  const s=setup(t), guest=s.client(), owner=await s.owner();
  const addition={school:'测试学校',department:'测试院系',message:'https://campus.example.edu/departments'};
  const {id}=await guest('directory/request',addition,201);
  await guest('register',{...form,...addition},400);
  assert.equal((await owner('tickets')).open[0].title,addition.school);
  await owner('owner/tickets',{id,state:'resolved',reply:'已核实'});
  assert((await guest('directory')).schools.includes(addition.school));
  s.restart();
  await guest('register',{...form,...addition});
  await guest('directory/request',{...addition,school:'__proto__'},400);
  await guest('directory/request',{...addition,message:'invalid'},400);
});

test('9. public course tags require an explicit allowed choice',async t=>{
  const s=setup(t), user=await s.member(), owner=await s.owner();
  const {id}=await user('banks',bank,201);
  await user('banks/'+id+'/submit',{school:'清华大学',version:1},400);
  await user('banks/'+id+'/submit',{school:form.school},400);
  await user('banks/'+id+'/submit',{school:form.school,version:1});
  assert.equal((await owner('owner/queue'))[0].school,form.school);
  await owner('owner/review/'+id,{decision:'approved'},400);
  await decide(owner,id);
  const [pub]=await s.client()('public');
  assert.equal(pub.school,form.school);
  assert.equal(pub.author,null);
});

test('avatar migration verifies DATA_KEY, rolls back on bad ciphertext and resets active accounts only once',async t=>{
  const s=setup(t), owner=await s.owner(), member=await s.member();
  await member('email/confirm',{code:lastCode(s.messages)});
  const db=new DatabaseSync(s.file), box=vault(s.config.key);
  try {
    const marker=()=>db.prepare("SELECT value FROM metadata WHERE key='avatar-collection-v1'").get()?.value;
    const users=()=>db.prepare('SELECT * FROM users ORDER BY uid').all();
    const replace=db.prepare('UPDATE users SET profile=? WHERE uid=?');
    assert.equal(marker(),'0'); // At first boot uid 1 was still reserved.
    db.exec("DELETE FROM metadata WHERE key='avatar-collection-v1'");
    const expected=users().map(row=>{
      const key='user:'+row.login;
      const profile=box.open(key,row.profile);
      profile.preferences={language:'zh',areas:['Quiz','Omni']};
      const old=row.uid===1
        ? {...profile,avatar:'owl',avatarColor:'mint'}
        : {...profile,avatar:last,avatarFavorites:[first],avatarRevision:7};
      replace.run(box.seal(key,old),row.uid);
      return {...profile,...defaults};
    });
    const before=users();
    assert.throws(()=>createApp(s.file,{...s.config,key:token()}),/DATA_KEY/);
    assert.deepEqual(users(),before);
    assert.equal(marker(),undefined);

    // A failure on the second row must also undo the owner's rewrite.
    replace.run(before[0].profile,before[1].uid);
    const corrupted=users();
    assert.throws(()=>createApp(s.file,s.config));
    assert.deepEqual(users(),corrupted);
    assert.equal(marker(),undefined);
    replace.run(before[1].profile,before[1].uid);

    s.restart();
    assert.equal(marker(),'2');
    const after=users();
    assert.equal(after.length,before.length);
    for (const [i,row] of after.entries()) {
      assert.notEqual(row.profile,before[i].profile);
      assert.deepEqual({...row,profile:before[i].profile},{...before[i]});
      assert.deepEqual(box.open('user:'+row.login,row.profile),expected[i]);
    }
    assert.deepEqual(avatars((await owner('me')).user),defaults);
    assert.deepEqual(avatars((await member('me')).user),defaults);
    const saved=await owner('account/avatar',{avatar:last,avatarFavorites:[first],avatarRevision:0});
    const updated=users();
    s.restart();
    assert.deepEqual(users(),updated);
    assert.deepEqual(avatars((await owner('me')).user),saved);
    assert.equal(marker(),'2');
  } finally { db.close(); }
});

test('old profiles and banks remain readable when opening a pre-feature database',async t=>{
  const bank=JSON.parse(readFileSync('templates/quickstart.zh.json'));
  delete bank.course.term;
  delete bank.course.institution;
  const dir=mkdtempSync(join(tmpdir(),'ledger-upgrade-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'old.sqlite');
  const config=readConfig({DATA_KEY:token(),APP_ORIGIN:origin});
  const {verifier}=await import('../server/secrets.mjs');
  const box=vault(config.key);
  const old=new DatabaseSync(file);
  const login=box.login(form.username), salt=Buffer.from(token().slice(0,16));
  const profile={...form};
  delete profile.password;
  const password='legacy password without digits';
  profile.grade='大一'; // Earlier installations stored relative year names.
  const id='private-00000000-0000-4000-8000-000000000001';
  const pub='public-00000000-0000-4000-8000-000000000001';
  const info={title:bank.course.title,code:bank.course.code,count:bank.questions.length};
  try {
    const schema=readFileSync('server/schema.sql','utf8').split('CREATE TABLE IF NOT EXISTS challenges')[0];
    old.exec(schema);
    old.prepare("INSERT INTO metadata VALUES('key',?)").run(box.fingerprint);
    old.prepare('INSERT INTO users VALUES(2,?,?,?,?,?)').run(login,salt,await verifier(password,salt),box.seal('user:'+login,profile),1);
    old.prepare('INSERT INTO banks(id,uid,summary,payload,created) VALUES(?,2,?,?,1)')
      .run(id,box.seal('summary:2:'+id,info),box.seal('bank:2:'+id,bank));
    old.prepare('INSERT INTO published VALUES(?,?,?,1)').run(pub,JSON.stringify(info),JSON.stringify({...bank,id:pub}));
  } finally {old.close();}
  const app=createApp(file,config);
  try {
    const res=await app.fetch(new Request(origin+'/api/login',{
      method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify({...form,password})
    }));
    assert.equal(res.status,200);
    const {user}=await res.json();
    assert.equal(user.uid,'000000002');
    assert.equal(user.email,profile.email);
    assert.deepEqual(avatars(user),defaults);
    assert.equal(user.grade,'大一');
    assert(!user.emailVerified);
    const cookie=res.headers.get('set-cookie').split(';')[0];
    const get=async path=>(await app.fetch(new Request(origin+'/api/'+path,{headers:{cookie}}))).json();
    assert.deepEqual(await get('banks/'+id+'/versions/1'),bank);
    assert.deepEqual(await get('public/'+pub+'/versions/1'),{...bank,id:pub});
    assert.equal((await get('banks'))[0].version,1);
    assert.equal((await get('public'))[0].author,null);
    assert.equal((await get('practice')).revision,0);
    assert.deepEqual(await get('question-templates'),{revision:0,data:null});
    const add=await app.fetch(new Request(origin+'/api/banks/'+id+'/versions',{
      method:'POST',headers:{origin,cookie,'Content-Type':'application/json'},
      body:JSON.stringify({base:1,note:'补全课程信息',bank:{...bank,course:{...bank.course,institution:'中国海洋大学',term:'2026-spring'}}})
    }));
    assert.equal(add.status,201);
    const [updated]=await get('banks');
    assert.deepEqual([updated.id,updated.version,updated.school,updated.term],[id,2,'中国海洋大学','2026-spring']);
    assert.deepEqual(await get('banks/'+id+'/versions/1'),bank);
    assert.deepEqual(await get('public/'+pub+'/versions/1'),{...bank,id:pub});
  } finally {app.close();}
});

test('email changes require reauthentication and revoke obsolete verification and reset codes',async t=>{
  const s=setup(t), user=await s.member(), guest=s.client();
  const old=lastCode(s.messages);
  const data={password:form.password,email:'updated@example.test'};
  await user('email/request',{...data,password:'Q7'+token().slice(0,16)},403);
  await user('email/confirm',{code:old});
  await guest('reset/request',{username:form.username,email:form.email});
  const resetCode=lastCode(s.messages);
  await user('email/request',data);
  const first=lastCode(s.messages);
  await user('email/request',data);
  await user('email/confirm',{code:first},400);
  assert.equal((await user('me')).user.email,form.email);
  await user('email/confirm',{code:lastCode(s.messages)});
  assert.equal((await user('me')).user.email,data.email);
  await guest('reset/confirm',{password:'Q7'+token().slice(0,16),code:resetCode},400);
  await user('email/request',data);
  const db=new DatabaseSync(s.file);
  try {db.exec('UPDATE challenges SET expires=0');} finally {db.close();}
  await user('email/confirm',{code:lastCode(s.messages)},400);
});

test('offerings with identical course and question IDs stay distinct by school and term',async t=>{
  const s=setup(t), student=await s.member(), owner=await s.owner(), guest=s.client();
  const combinations=[['中国海洋大学','2026-spring'],['中国海洋大学','2026-autumn'],['Adelaide University','2026-s1']];
  const entry=(institution,term)=>({...bank,course:{...bank.course,institution,term}});
  for(const [school,term] of combinations) {
    const {id}=await student('banks',entry(school,term),201);
    const [info]=await student('banks').then(rows=>rows.filter(r=>r.id===id));
    assert.deepEqual([info.school,info.title,info.term],[school,bank.course.title,term]);
    const path='banks/'+id;
    await student(path+'/submit',{},400);
    await student(path+'/submit',{school:form.school},400);
    const preview=await student(path+'/preview');
    assert.deepEqual(preview.course,entry(school,term).course);
    await student(path+'/submit',{school,version:1});
    const [queued]=await owner('owner/queue');
    assert.deepEqual([queued.school,queued.title,queued.term],[school,bank.course.title,term]);
    await owner('owner/review/'+id,{decision:'approved',submitted:queued.submitted,version:queued.version});
    const updated=entry(school,term);
    for (const override of [{institution:form.school},{title:'另一门课'},{term:'2024-spring'}]) {
      await student(path+'/versions',{base:1,note:'不同开课',bank:{...updated,course:{...updated.course,...override}}},400);
    }
  }
  s.restart();
  const published=await guest('public');
  assert.equal(new Set(published.map(v=>v.id)).size,3);
  for (const [school,term] of combinations) {
    const match=published.find(v=>v.school===school && v.term===term);
    assert.equal(match.title,bank.course.title);
    assert.equal(match.author,null);
    assert.equal(JSON.stringify(match).includes(form.school),false);
    assert.deepEqual((await guest('public/'+match.id+'/versions/1')).course,entry(school,term).course);
  }
});

test('classification is validated on the server without using account or upload dates',async t=>{
  const s=setup(t), student=await s.member();
  for(const invalid of [{institution:''},{institution:'不在目录的测试学校'},{term:''},{term:2026},
    {term:'2026'},{term:'2026-spring '},{term:'2026-level'},{title:'   '}]) {
    await student('banks',{...bank,course:{...bank.course,...invalid}},400);
  }
  assert.deepEqual(await student('banks'),[]);
});

test('general exam banks keep an optional year and never inherit a school across publication and revisions',async t=>{
  const s=setup(t), student=await s.member(), owner=await s.owner(), guest=s.client();
  const baseCourse={scope:'general',title:'考研数学真题',code:'MATH'};
  for (const extra of [{},{year:2026}]) {
    const course={...baseCourse,...extra};
    const general={...bank,course:{...course,institution:'',term:''}};
    const {id}=await student('banks',general,201);
    const path='banks/'+id;
    const info=(await student('banks')).find(item=>item.id===id);
    assert.equal(info.scope,'general');
    assert.equal(info.year,course.year);
    assert(!info.school && !info.term);
    assert.deepEqual((await student(path+'/preview')).course,course);
    await student(path+'/submit',{school:form.school},400);
    await student(path+'/submit',{version:1});
    const [queued]=await owner('owner/queue');
    assert.equal(queued.scope,'general');
    assert.equal(queued.year,course.year);
    assert(!queued.school && !queued.term);
    assert.deepEqual((await owner(path+'/preview')).course,course);
    await owner('owner/review/'+id,{decision:'approved',submitted:queued.submitted,version:queued.version});
    for (const changed of [bank.course,{...course,year:2025},{...course,title:'其他题库'}]) {
      await student(path+'/versions',{base:1,note:'更改范围',bank:{...bank,course:changed}},400);
    }
    await student(path+'/versions',{base:1,note:'补充解析',bank:{...bank,course}},201);
    await student(path+'/submit',{version:2});
    await decide(owner,id);
  }
  s.restart();
  const list=await guest('public');
  assert.equal(list.length,2);
  for (const year of [undefined,2026]) {
    const item=list.find(b=>b.year===year);
    assert.equal(item.scope,'general');
    assert.equal(item.version,2);
    assert(!item.school && !item.term);
    const course=year ? {...baseCourse,year} : baseCourse;
    for (const suffix of ['', '/versions/1','/versions/2'])
      assert.deepEqual((await guest('public/'+item.id+suffix)).course,course);
  }
});

test('general classification must be explicit and cannot combine exam years with school terms',async t=>{
  const s=setup(t), student=await s.member();
  const common={code:'MATH',title:'考研数学真题'};
  for (const fields of [{scope:'other'},{scope:null},{scope:'school'},{scope:undefined},
    {institution:'清华大学'},{term:'2026-spring'},{institution:null},
    ...[null,999,10000,2026.1,'2026',false].map(year=>({year}))]) {
    await student('banks',{...bank,course:{...common,scope:'general',...fields}},400);
  }
  await student('banks',{...bank,course:{...bank.course,year:2026}},400);
  const {id}=await student('banks',bank,201);
  const replacement={...bank,course:{code:bank.course.code,title:bank.course.title,scope:'general'}};
  await student('banks/'+id+'/versions',{base:1,note:'修改范围',bank:replacement},400);
});
