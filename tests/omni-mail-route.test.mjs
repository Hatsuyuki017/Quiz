// Synthetic fixture. The machine route accepts a signed replacement only, and
// must remain independent from account cookies and all other Omni operations.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {createApp} from '../server/app.mjs';
import {readConfig} from '../server/config.mjs';
import {token,digest} from '../server/secrets.mjs';

test('Omni mail is write-only for a paired device and private to the signed-in user',async t=>{
  const origin='https://quiz.example',activation=token();
  const app=createApp(':memory:',readConfig({APP_ORIGIN:origin,OWNER_SETUP_HASH:digest(activation),DATA_KEY:token()}));
  t.after(()=>app.close());
  const request=(path,body,headers={})=>app.fetch(new Request(origin+'/api/'+path,{
    headers:{origin,'content-type':'application/json',...headers},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{})
  }));
  const session=await request('activate',{school:'清华大学',department:'计算机科学与技术系',major:'计算机科学与技术',grade:'2025级',username:'SyncExample',password:token(),activation});
  const uid=(await session.json()).user.uid;
  const browser={cookie:session.headers.get('set-cookie').split(';')[0],'X-Quiz-Uid':uid};
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const pairing={action:'pair',publicKey:publicKey.export({format:'jwk'}).x};
  const post='omni/mail/push';
  const item={subject:'Due',sender:'Test',summary:'请明天提交。',receivedDateTime:'2026-12-01T12:34:00Z',webLink:'https://outlook.live.com/owa/?ItemID=example'};
  const payload={uid,issuedAt:Date.now(),items:[item]};
  const signature=sign(null,Buffer.from('omni-outlook:v1\n'+JSON.stringify(payload)),privateKey).toString('base64url');
  const message={payload,signature};
  assert.equal((await request('omni/mail',pairing)).status,401);
  assert.equal((await request(post,message)).status,403);
  assert.equal((await request('omni/mail',pairing,browser)).status,200);
  assert.equal((await request(post,null)).status,401);
  assert.equal((await request(post,message,{origin:'https://unrelated.example'})).status,403);
  assert.equal((await request(post,{...message,payload:{...payload,items:[]}},browser)).status,403);
  const receipt=await (await request(post,message)).json();
  assert.deepEqual(Object.keys(receipt).sort(),['count','ok','updatedAt']);
  assert.equal(receipt.count,1);
  assert.equal((await request(post,message)).status,409);
  assert.equal((await request('omni/mail')).status,401);
  assert.deepEqual((await (await request('omni/mail',null,browser)).json()).items,[item]);
  assert.equal((await request('omni/mail',{action:'disconnect'},browser)).status,200);
  assert.equal((await request(post,message)).status,403);
});
