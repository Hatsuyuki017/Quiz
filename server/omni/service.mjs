/* Loaded by Quiz Ledger's existing account server. No second database or login. */
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash,createPublicKey,verify} from 'node:crypto';
const read = file => readFileSync(new URL(file, import.meta.url));
const MiB = 1024*1024;
const limits = {calendar:2*MiB, blog:2*MiB, conference:MiB};
const budget = 128*MiB; // encrypted bytes on the shared volume, not preallocated
const record = o=>o!==null && typeof o==='object' && !Array.isArray(o);
const exact = (o,...keys)=>record(o) && Object.keys(o).length===keys.length && keys.every(k=>Object.hasOwn(o,k));
const encoded = (s,length)=>typeof s==='string' && s.length===length &&
  Buffer.from(s,'base64url').toString('base64url')===s;
const mailSkew=5*60*1000;
const signedMail=payload=>Buffer.from('omni-outlook:v1\n'+JSON.stringify(payload));
const deviceKey=x=>createPublicKey({key:{kty:'OKP',crv:'Ed25519',x},format:'jwk'});
const mailContext=(uid,issued)=>'omni:mail:v1:'+uid+':'+issued;
function mailItem(item) {
  if (!exact(item,'subject','sender','summary','receivedDateTime','webLink')) return false;
  const {subject,sender,summary,receivedDateTime:date,webLink:url}=item;
  if (![subject,sender,summary,date,url].every(s=>typeof s==='string' && !/[\x00-\x1f\x7f]/.test(s)) ||
      !subject.trim() || !summary.trim() || subject.length>240 || sender.length>120 || summary.length>400 ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || url.length>8192 || /[\s\\]/.test(url)) return false;
  return /^https:\/\/outlook\.(?:office\.com|office365\.com|live\.com|cloud\.microsoft)\//i.test(url);
}
const bookItem = p=>record(p) && typeof p.title==='string' && typeof p.body==='string' &&
  typeof p.id==='string' && /^[a-z0-9-]{1,80}$/i.test(p.id);
function validate(kind, value) {
  if (!record(value)) return false;
  if (kind==='calendar') {
    return value.v===2 && record(value.settings) && Array.isArray(value.categories) &&
      value.categories.every(record) && Array.isArray(value.entries) && value.entries.every(e=>
        record(e) && typeof e.id==='string' && /^\d{4}-\d{2}-\d{2}$/.test(e.day) &&
        Number.isInteger(e.start) && Number.isInteger(e.end) && e.start>=0 && e.start<e.end && e.end<=1440);
  }
  if (value.app!=='omni-blog' || value.version!==1 || !Array.isArray(value.posts) || !Array.isArray(value.drafts)) return false;
  if (!value.posts.every(p=>bookItem(p) && p.id!=='new' && p.title.trim() && p.body.trim() &&
      typeof p.updated==='string' && Number.isFinite(Date.parse(p.updated)) && new Date(p.updated).toISOString()===p.updated)) return false;
  const ids = new Set(value.posts.map(p=>p.id));
  return ids.size===value.posts.length && value.drafts.every(p=>bookItem(p) && (p.id==='new'||ids.has(p.id))) &&
    new Set(value.drafts.map(p=>p.id)).size===value.drafts.length;
}

export function omniService({db,sql,box,transaction,reject,missing,throttle}) {
  db.exec("CREATE TABLE IF NOT EXISTS omni_documents ("+
    "uid INTEGER NOT NULL REFERENCES users(uid) ON DELETE CASCADE,"+
    "kind TEXT NOT NULL CHECK(kind IN ('calendar','blog','conference')),"+
    "revision INTEGER NOT NULL CHECK(revision>0),payload TEXT NOT NULL,updated INTEGER NOT NULL,"+
    "PRIMARY KEY(uid,kind)) STRICT");
  // A separate table works with existing databases whose document kind CHECK
  // predates mail. Only the paired device's public key is stored in the clear.
  db.exec(`CREATE TABLE IF NOT EXISTS omni_mail (
    uid INTEGER PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
    public_key TEXT NOT NULL UNIQUE, issued INTEGER, updated INTEGER, payload TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS omni_mail_clock (
    uid INTEGER PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE, issued INTEGER NOT NULL
  ) STRICT;`);
  const query=sql('SELECT revision,updated,payload FROM omni_documents WHERE uid=? AND kind=?');
  const size=sql(`SELECT (SELECT COALESCE(sum(length(CAST(payload AS BLOB))),0) FROM omni_documents)
    + (SELECT COALESCE(sum(length(CAST(payload AS BLOB))),0) FROM omni_mail) AS bytes`);
  function checkSize(previous,payload) {
    if (size.get().bytes-previous+payload.length>budget) reject(507,'Omni 存储空间不足，请先导出备份');
  }
  const mailbox=sql('SELECT public_key,issued,updated,payload FROM omni_mail WHERE uid=?');
  const bind=sql('INSERT OR IGNORE INTO omni_mail(uid,public_key) VALUES(?,?)');
  const unbind=sql('DELETE FROM omni_mail WHERE uid=?');
  const receive=sql('UPDATE omni_mail SET issued=?,updated=?,payload=? WHERE uid=?');
  // Keep only a timestamp across disconnect/re-pair, so a captured packet
  // cannot be replayed if the same key is paired again during its validity.
  const clock=sql('SELECT issued FROM omni_mail_clock WHERE uid=?');
  const tick=sql('INSERT OR REPLACE INTO omni_mail_clock(uid,issued) VALUES(?,?)');
  const prune=sql('DELETE FROM omni_mail_clock WHERE issued<?');
  function summary(uid) {
    const row=mailbox.get(uid);
    return {paired:!!row,updatedAt:row?.updated??null,
      items:row?.payload?box.open(mailContext(uid,row.issued),row.payload):[]};
  }
  function pair(uid,body) {
    if (exact(body,'action') && body.action==='disconnect') {
      unbind.run(uid);
      prune.run(Date.now()-mailSkew);
    } else {
      if (!exact(body,'action','publicKey') || body.action!=='pair' ||
          !encoded(body.publicKey,43) || /^A{43}$/.test(body.publicKey)) reject(400,'配对公钥无效');
      try { deviceKey(body.publicKey); } catch { reject(400,'配对公钥无效'); }
      bind.run(uid,body.publicKey);
      if (mailbox.get(uid)?.public_key!==body.publicKey) reject(409,'配对冲突，请先断开原有连接');
    }
    return summary(uid);
  }
  const put=sql('INSERT INTO omni_documents (uid,kind,revision,payload,updated) VALUES (?,?,?,?,?) '+
    'ON CONFLICT(uid,kind) DO UPDATE SET revision=excluded.revision,payload=excluded.payload,updated=excluded.updated');
  async function document(kind,uid,get,input,expected) {
    if (kind!=='mail' && !Object.hasOwn(limits,kind)) missing();
    if (expected!==String(uid).padStart(9,'0')) reject(403,'请刷新后确认当前账号');
    if (kind==='mail') {
      if (get) return summary(uid);
      throttle('omni-mail-pair:'+uid,30);
      const body=await input(1024);
      return transaction(()=>pair(uid,body));
    }
    const context='omni:v1:'+uid+':'+kind+':';
    if (get) {
      const row=query.get(uid,kind);
      return row ? {revision:row.revision,updated:row.updated,data:box.open(context+row.revision,row.payload)}
        : {revision:0,data:null};
    }
    throttle('omni:'+uid,600);
    const body=await input(limits[kind]+1024);
    if (Object.keys(body).some(k=>!['data','revision'].includes(k)) || !Number.isSafeInteger(body.revision) ||
        body.revision<0 || !validate(kind,body.data)) reject(400,'记录格式无效');
    if (Buffer.byteLength(JSON.stringify(body.data))>limits[kind]) reject(413,'此类记录已超过容量上限');
    return transaction(()=>{
      const prev=query.get(uid,kind);
      if ((prev?.revision||0)!==body.revision) reject(409,'其他窗口或设备已保存新版本，请先导出当前内容');
      const revision=body.revision+1,updated=Date.now();
      const payload=box.seal(context+revision,body.data);
      checkSize(prev?.payload.length||0,payload);
      put.run(uid,kind,revision,payload,updated);
      return {revision,updated};
    });
  }
  // The host calls this only on its dedicated write-only machine endpoint.
  document.pushMail=async(body,address)=>{
    throttle('omni-mail-ip:'+address,60);
    if (!exact(body,'payload','signature') || !exact(body.payload,'uid','issuedAt','items') ||
        !encoded(body.signature,86)) reject(400,'邮件摘要格式无效');
    const {uid:id,issuedAt,items}=body.payload;
    const now=Date.now();
    if (typeof id!=='string' || !/^\d{9}$/.test(id) || !Number(id) ||
        !Number.isSafeInteger(issuedAt) || Math.abs(now-issuedAt)>mailSkew ||
        !Array.isArray(items) || items.length>12 || !items.every(mailItem)) reject(400,'邮件摘要格式或时间无效');
    if (Buffer.byteLength(JSON.stringify(body))>98304) reject(413,'邮件摘要过大');
    const uid=Number(id);
    return transaction(()=>{
      const row=mailbox.get(uid);
      if (!row || !verify(null,signedMail(body.payload),deviceKey(row.public_key),Buffer.from(body.signature,'base64url')))
        reject(403,'邮件同步签名无效');
      if (issuedAt<=(clock.get(uid)?.issued??0)) reject(409,'邮件摘要已过期或重复');
      throttle('omni-mail-write:'+uid,12);
      const encrypted=box.seal(mailContext(uid,issuedAt),items);
      checkSize(row.payload?.length||0,encrypted);
      receive.run(issuedAt,now,encrypted,uid);
      prune.run(now-mailSkew);
      tick.run(uid,issuedAt);
      return {ok:true,updatedAt:now,count:items.length};
    });
  };
  return document;
}

const calendar=gunzipSync(read('calendar.html.gz')).toString();
const script=calendar.match(/<script>([\s\S]*?)<\/script>/)[1];
const integrity=createHash('sha256').update(script).digest('base64');
const calendarPolicy="default-src 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts allow-downloads allow-modals allow-forms; "+
  "form-action 'none'; script-src 'sha256-"+integrity+"'; style-src 'unsafe-inline'; img-src data:";
export function omniAsset(path,respond,asset,missing) {
  if (path==='/omni') return respond(null,302,{Location:'/omni/'});
  const item=path.slice('/omni/'.length);
  if (!item || item==='index.html') {
    const html=read('../../index.html').toString()
      .replace('<title>Quiz Ledger</title>','<title>Omni</title><meta name="robots" content="noindex">')
      .replace(/<meta name="description".*?>/,'<meta name="description" content="Omni · 学习日历、学习记录与刷题">')
      .replace('>Quiz Ledger</h1>','>Omni</h1>')
      .replace('</head>','<link rel="stylesheet" href="omni.css"></head>')
      .replace('<script src="js/app.js">','<script src="omni.js"></script><script src="js/app.js">');
    return respond(html,200,{'Content-Type':'text/html; charset=utf-8'});
  }
  if (item==='omni.js' || item==='omni.css') return respond(read(item),200,{'Content-Type':item==='omni.js'?'text/javascript; charset=utf-8':'text/css; charset=utf-8'});
  if (item==='calendar.html') return respond(calendar,200,{'Content-Type':'text/html; charset=utf-8',
    'X-Frame-Options':'SAMEORIGIN','Content-Security-Policy':calendarPolicy});
  if (/^(js|css|banks|vendor|templates)\//.test(item)) return asset('/'+item);
  missing();
}
