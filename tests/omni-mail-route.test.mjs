// Exercise the actual certificate-backed installation without contacting Microsoft.
import test from 'node:test';
import assert from 'node:assert/strict';
import {constants,createHash,randomUUID,verify,X509Certificate} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createApp} from '../server/app.mjs';
import {readConfig} from '../server/config.mjs';
import {token,digest} from '../server/secrets.mjs';

test('Only the reauthenticated owner can set up a persistent, signed Microsoft client',async t=>{
  const origin='https://quiz.example',activation=token(),clientId=randomUUID();
  const config=readConfig({APP_ORIGIN:origin,OWNER_SETUP_HASH:digest(activation),DATA_KEY:token()});
  const dir=mkdtempSync(join(tmpdir(),'omni-config-')),file=join(dir,'ledger.sqlite');
  const forms=[];
  config.outlook={async fetchImpl(url,options) {
    if (url==='https://login.microsoftonline.com/common/oauth2/v2.0/token') {
      forms.push(new URLSearchParams(options.body));
      return Response.json({scope:'Mail.Read',access_token:token(),refresh_token:token()});
    }
    return Response.json({value:[],'@odata.deltaLink':'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=next'});
  }};
  let app=createApp(file,config);
  t.after(()=>{app.close();rmSync(dir,{recursive:true,force:true});});
  const req=(path,body,auth={})=>app.fetch(new Request(origin+'/api/'+path,{
    headers:{origin,'content-type':'application/json',...auth},...(body?{method:'POST',body:JSON.stringify(body)}:{})
  }));
  const password='Q7'+token().slice(0,16), fields={school:'清华大学',department:'计算机科学与技术系',major:'计算机科学与技术',grade:'2025级',password};
  async function account(path,values) {
    const r=await req(path,{...fields,...values});
    return {cookie:r.headers.get('set-cookie').split(';')[0],'X-Quiz-Uid':(await r.json()).user.uid};
  }
  const owner=await account('activate',{username:'TestOwner',activation});
  const user=await account('register',{username:'TestStudent'});
  const cert='omni/outlook/certificate.cer',mail='omni/mail';
  const configure={action:'configure',clientId,password},connect={action:'connect'};
  assert.equal((await req(mail,configure,user)).status,403);
  assert.equal((await req(mail,configure,owner)).status,409);
  const response=await req(cert);
  assert.equal(response.headers.get('content-type'),'application/pkix-cert');
  const der=Buffer.from(await response.arrayBuffer()),certificate=new X509Certificate(der);
  assert.equal(certificate.ca,false);
  assert.equal(certificate.publicKey.asymmetricKeyType,'rsa');
  assert.equal(certificate.publicKey.asymmetricKeyDetails.modulusLength,3072);
  assert.equal((await req(mail,{...configure,password:'Q7'+token().slice(0,16)},owner)).status,403);
  assert.equal((await req(mail,{...configure,clientId:'invalid'},owner)).status,400);
  assert.equal((await (await req(mail,configure,owner)).json()).pending,true);
  assert.equal((await req(mail,connect,user)).status,503);
  const old=new URL((await (await req(mail,connect,owner)).json()).authorizeUrl);
  assert.equal((await req(mail,configure,owner)).status,200);
  const redirect=url=>req('omni/outlook/callback?code=example&state='+url.searchParams.get('state'),null,owner);
  assert.match((await redirect(old)).headers.get('location'),/expired/);
  const begin=await (await req(mail,connect,owner)).json();
  assert.match((await redirect(new URL(begin.authorizeUrl))).headers.get('location'),/connected/);
  assert.equal(forms.length,1);
  assert(!forms[0].has('client_secret'));
  const [header,claims,signature]=forms[0].get('client_assertion').split('.');
  const parse=value=>JSON.parse(Buffer.from(value,'base64url'));
  assert.equal(parse(header).alg,'PS256');
  assert.equal(parse(header)['x5t#S256'],createHash('sha256').update(der).digest('base64url'));
  assert.equal(parse(claims).aud,'https://login.microsoftonline.com/common/oauth2/v2.0/token');
  assert.equal(parse(claims).iss,clientId);
  assert.equal(parse(claims).sub,clientId);
  assert(parse(claims).exp-parse(claims).iat<=300);
  assert(verify('sha256',Buffer.from(header+'.'+claims),{key:certificate.publicKey,
    padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},Buffer.from(signature,'base64url')));
  app.close();
  app=createApp(file,config);
  const saved=new DatabaseSync(file,{readOnly:true});
  assert.doesNotMatch(JSON.stringify(saved.prepare('SELECT * FROM metadata').all()),/PRIVATE KEY/);
  saved.close();
  assert.deepEqual(Buffer.from(await (await req(cert)).arrayBuffer()),der);
  assert.equal((await req(mail,configure,owner)).status,409);
  assert.equal((await req(mail,connect,user)).status,200);
  assert.equal((await req('omni/mail/push',{payload:{}})).status,401);
  assert.equal((await req('omni/mail/push',{payload:{}},user)).status,404);
});
