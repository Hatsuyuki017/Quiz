/* Loaded by Quiz Ledger's existing account server. No second database or login. */
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
const read = file => readFileSync(new URL(file, import.meta.url));
const MiB = 1024*1024;
const limits = {calendar:2*MiB, blog:2*MiB, conference:MiB};
const budget = 128*MiB; // encrypted bytes on the shared volume, not preallocated
const record = o=>o!==null && typeof o==='object' && !Array.isArray(o);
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
  const query=sql('SELECT revision,updated,payload FROM omni_documents WHERE uid=? AND kind=?');
  const size=sql('SELECT COALESCE(sum(length(CAST(payload AS BLOB))),0) AS bytes FROM omni_documents');
  const put=sql('INSERT INTO omni_documents (uid,kind,revision,payload,updated) VALUES (?,?,?,?,?) '+
    'ON CONFLICT(uid,kind) DO UPDATE SET revision=excluded.revision,payload=excluded.payload,updated=excluded.updated');
  return async function document(kind,uid,get,input,expected) {
    if (!Object.hasOwn(limits,kind)) missing();
    if (expected!==String(uid).padStart(9,'0')) reject(403,'请刷新后确认当前账号');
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
      if (size.get().bytes-(prev?.payload.length||0)+payload.length>budget) reject(507,'Omni 存储空间不足，请先导出备份');
      put.run(uid,kind,revision,payload,updated);
      return {revision,updated};
    });
  };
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
