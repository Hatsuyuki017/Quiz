/* Loaded by Quiz Ledger's existing account server. No second database or login. */
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
const read = file => readFileSync(new URL(file, import.meta.url));
const MiB = 1024*1024;
const limits = {calendar:2*MiB, blog:2*MiB, conference:MiB, homepage:8192};
const budget = 128*MiB; // encrypted bytes on the shared volume, not preallocated
const record = o=>o!==null && typeof o==='object' && !Array.isArray(o);
const exact = (o,...keys)=>record(o) && Object.keys(o).length===keys.length && keys.every(k=>Object.hasOwn(o,k));
const bookItem = p=>record(p) && typeof p.title==='string' && typeof p.body==='string' &&
  typeof p.id==='string' && /^[a-z0-9-]{1,80}$/i.test(p.id);
function validate(kind, value) {
  if (kind==='homepage') return exact(value,'url') && validHomepageUrl(value.url);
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

export function omniService(context) {
  const {db,sql,box,transaction,reject,missing,throttle}=context;
  db.exec("CREATE TABLE IF NOT EXISTS omni_documents ("+
    "uid INTEGER NOT NULL REFERENCES users(uid) ON DELETE CASCADE,"+
    "kind TEXT NOT NULL CHECK(kind IN ('calendar','blog','conference')),"+
    "revision INTEGER NOT NULL CHECK(revision>0),payload TEXT NOT NULL,updated INTEGER NOT NULL,"+
    "PRIMARY KEY(uid,kind)) STRICT");
  // Existing document tables restrict kind. Keep the private URL out of the
  // shared Quiz profile, which can also be read by the site owner.
  db.exec("CREATE TABLE IF NOT EXISTS omni_homepages ("+
    "uid INTEGER PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,"+
    "revision INTEGER NOT NULL CHECK(revision>0),payload TEXT NOT NULL,updated INTEGER NOT NULL) STRICT");
  const experiments=experimentService(context,checkSize);
  const outlook=outlookService(context,checkSize);
  const query=sql('SELECT revision,updated,payload FROM omni_documents WHERE uid=? AND kind=?');
  const homepage=sql('SELECT revision,updated,payload FROM omni_homepages WHERE uid=?');
  const size=sql(`SELECT (SELECT COALESCE(sum(length(CAST(payload AS BLOB))),0) FROM omni_documents)
    + (SELECT COALESCE(sum(length(CAST(payload AS BLOB))),0) FROM omni_homepages)
    + (SELECT COALESCE(sum(octet_length(payload)),0) FROM omni_devices)
    + (SELECT COALESCE(sum(octet_length(payload)),0) FROM omni_runs)
    + (SELECT COALESCE(sum(length(CAST(payload AS BLOB))),0) FROM omni_mail)
    + (SELECT COALESCE(sum(COALESCE(length(CAST(credential AS BLOB)),0)+COALESCE(length(CAST(payload AS BLOB)),0)),0) FROM omni_outlook) AS bytes`);
  function checkSize(previous,payload) {
    if (size.get().bytes-previous+payload.length>budget) reject(507,'Omni 存储空间不足，请先导出备份');
  }
  const put=sql('INSERT INTO omni_documents (uid,kind,revision,payload,updated) VALUES (?,?,?,?,?) '+
    'ON CONFLICT(uid,kind) DO UPDATE SET revision=excluded.revision,payload=excluded.payload,updated=excluded.updated');
  const putHomepage=sql('INSERT INTO omni_homepages (uid,revision,payload,updated) VALUES (?,?,?,?) '+
    'ON CONFLICT(uid) DO UPDATE SET revision=excluded.revision,payload=excluded.payload,updated=excluded.updated');
  async function document(kind,uid,get,input,expected,browser) {
    if (kind!=='experiments' && kind!=='mail' && !Object.hasOwn(limits,kind)) missing();
    if (expected!==String(uid).padStart(9,'0')) reject(403,'请刷新后确认当前账号');
    if (kind==='experiments') return experiments.handle(uid,get,input);
    if (kind==='mail') return outlook.handle(uid,get,input,browser);
    const context='omni:v1:'+uid+':'+kind+':';
    const current=()=>kind==='homepage'?homepage.get(uid):query.get(uid,kind);
    if (get) {
      const row=current();
      return row ? {revision:row.revision,updated:row.updated,data:box.open(context+row.revision,row.payload)}
        : {revision:0,data:null};
    }
    throttle('omni:'+uid,600);
    const body=await input(limits[kind]+1024);
    if (!exact(body,'data','revision') || !Number.isSafeInteger(body.revision) ||
        body.revision<0 || !validate(kind,body.data)) reject(400,kind==='homepage'?'invalid_homepage':'记录格式无效');
    if (Buffer.byteLength(JSON.stringify(body.data))>limits[kind]) reject(413,'此类记录已超过容量上限');
    return transaction(()=>{
      const prev=current();
      if ((prev?.revision||0)!==body.revision) reject(409,kind==='homepage'?'conflict':'其他窗口或设备已保存新版本，请先导出当前内容');
      const revision=body.revision+1,updated=Date.now();
      const payload=box.seal(context+revision,body.data);
      checkSize(prev?.payload.length||0,payload);
      if (kind==='homepage') putHomepage.run(uid,revision,payload,updated);
      else put.run(uid,kind,revision,payload,updated);
      return {revision,updated};
    });
  }
  document.agent=experiments.agent;
  document.outlook=outlook;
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
      .replace(/<link rel="icon" href="[^"]*"[^>]*>/,'<link rel="icon" type="image/svg+xml" href="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNTYgMjU2IiB3aWR0aD0iMjU2IiBoZWlnaHQ9IjI1NiI+CiAgPHRpdGxlPk9tbmkgwrcg5p2/5LmmPC90aXRsZT4KICA8ZGVmcz4KICAgIDxyYWRpYWxHcmFkaWVudCBpZD0iYmFzZSIgY3g9IjAuMTEiIGN5PSIwLjA5IiByPSIxLjEiPgogICAgICA8c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiMyRjYwNUUiLz4KICAgICAgPHN0b3Agb2Zmc2V0PSIwLjI0IiBzdG9wLWNvbG9yPSIjMjQ1ODU2Ii8+CiAgICAgIDxzdG9wIG9mZnNldD0iMC41MiIgc3RvcC1jb2xvcj0iIzE1NDc0NyIvPgogICAgICA8c3RvcCBvZmZzZXQ9Ii43OCIgc3RvcC1jb2xvcj0iIzEwMzUzNiIvPgogICAgICA8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwOTJBMkMiLz4KICAgIDwvcmFkaWFsR3JhZGllbnQ+CiAgICA8bGluZWFyR3JhZGllbnQgaWQ9ImVkZ2UiIHgxPSIuNCIgeTE9IjAiIHgyPSIuNTciIHkyPSIxIj4KICAgICAgPHN0b3Agb2Zmc2V0PSIwIiBzdG9wLWNvbG9yPSIjOTRDOUI5IiBzdG9wLW9wYWNpdHk9IjAuNDgiLz4KICAgICAgPHN0b3Agb2Zmc2V0PSIwLjI2IiBzdG9wLWNvbG9yPSIjOTRDOUI5IiBzdG9wLW9wYWNpdHk9IjAuMTMiLz4KICAgICAgPHN0b3Agb2Zmc2V0PSIwLjU4IiBzdG9wLWNvbG9yPSIjMTAzNTM2IiBzdG9wLW9wYWNpdHk9IjAuMjgiLz4KICAgICAgPHN0b3Agb2Zmc2V0PSIuOTUiIHN0b3AtY29sb3I9IiMwNjFGMjIiIHN0b3Atb3BhY2l0eT0iMC41NiIvPgogICAgICA8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiM5NEM5QjkiIHN0b3Atb3BhY2l0eT0iLjEiLz4KICAgIDwvbGluZWFyR3JhZGllbnQ+CiAgICA8bGluZWFyR3JhZGllbnQgaWQ9ImNoYWxrIiB4Mj0iMSIgeTI9IjEiPgogICAgICA8c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiNGRkZERjEiLz4KICAgICAgPHN0b3Agb2Zmc2V0PSIuMzgiIHN0b3AtY29sb3I9IiNGRkY3REYiLz4KICAgICAgPHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjRjhFNUJEIi8+CiAgICA8L2xpbmVhckdyYWRpZW50PgogICAgPGxpbmVhckdyYWRpZW50IGlkPSJmbGF0IiB4Mj0iMSIgeTI9IjEiPgogICAgICA8c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiNGNTlBNzIiLz4KICAgICAgPHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjRTY3RTVEIi8+CiAgICA8L2xpbmVhckdyYWRpZW50PgogIDwvZGVmcz4KICA8cGF0aCBkPSJNNzcgMEgxNzlDMjA2IDAgMjE5IDIgMjMxIDEwQzIzNyAxNCAyNDIgMTkgMjQ2IDI1QzI1NCAzNyAyNTYgNTAgMjU2IDc3VjE3OUMyNTYgMjA2IDI1NCAyMTkgMjQ2IDIzMUMyNDIgMjM3IDIzNyAyNDIgMjMxIDI0NkMyMTkgMjU0IDIwNiAyNTYgMTc5IDI1Nkg3N0M1MCAyNTYgMzcgMjU0IDI1IDI0NkMxOSAyNDIgMTQgMjM3IDEwIDIzMUMyIDIxOSAwIDIwNiAwIDE3OVY3N0MwIDUwIDIgMzcgMTAgMjVDMTQgMTkgMTkgMTQgMjUgMTBDMzcgMiA1MCAwIDc3IDBaIiBmaWxsPSJ1cmwoI2Jhc2UpIi8+CiAgPHBhdGggaWQ9ImdyaWQiIGQ9Ik0yMS4zMzMgMTQuNzlWMjQxLjIxTTE0Ljc5IDIxLjMzM0gyNDEuMjFNNDIuNjY3IDQuMDRWMjUxLjk2TTQuMDQgNDIuNjY3SDI1MS45Nk02NCAxLjVWMjU0LjVNMS41IDY0SDI1NC41TTg1LjMzMyAxLjI1VjI1NC43NU0xLjI1IDg1LjMzM0gyNTQuNzVNMTA2LjY2NyAxLjI1VjI1NC43NU0xLjI1IDEwNi42NjdIMjU0Ljc1TTEyOCAxLjI1VjI1NC43NU0xLjI1IDEyOEgyNTQuNzVNMTQ5LjMzMyAxLjI1VjI1NC43NU0xLjI1IDE0OS4zMzNIMjU0Ljc1TTE3MC42NjcgMS4yNVYyNTQuNzVNMS4yNSAxNzAuNjY3SDI1NC43NU0xOTIgMS41VjI1NC41TTEuNSAxOTJIMjU0LjVNMjEzLjMzMyA0LjA0VjI1MS45Nk00LjA0IDIxMy4zMzNIMjUxLjk2TTIzNC42NjcgMTQuNzlWMjQxLjIxTTE0Ljc5IDIzNC42NjdIMjQxLjIxIiBmaWxsPSJub25lIiBzdHJva2U9IiNGRkZERjEiIHN0cm9rZS13aWR0aD0iMi4zNSIgb3BhY2l0eT0iMC4yMiIvPgogIDxwYXRoIGQ9Ik03NyAwSDE3OUMyMDYgMCAyMTkgMiAyMzEgMTBDMjM3IDE0IDI0MiAxOSAyNDYgMjVDMjU0IDM3IDI1NiA1MCAyNTYgNzdWMTc5QzI1NiAyMDYgMjU0IDIxOSAyNDYgMjMxQzI0MiAyMzcgMjM3IDI0MiAyMzEgMjQ2QzIxOSAyNTQgMjA2IDI1NiAxNzkgMjU2SDc3QzUwIDI1NiAzNyAyNTQgMjUgMjQ2QzE5IDI0MiAxNCAyMzcgMTAgMjMxQzIgMjE5IDAgMjA2IDAgMTc5Vjc3QzAgNTAgMiAzNyAxMCAyNUMxNCAxOSAxOSAxNCAyNSAxMEMzNyAyIDUwIDAgNzcgMFoiIGZpbGw9Im5vbmUiIHN0cm9rZT0idXJsKCNlZGdlKSIgc3Ryb2tlLXdpZHRoPSIxLjY1IiB0cmFuc2Zvcm09InRyYW5zbGF0ZSgwLjkgMC45KSBzY2FsZSgwLjk5MykiLz4KICA8cGF0aCBkPSJNMTU2LjExNSAyOS45NTFBMTAyIDEwMiAwIDEgMCAyMjYuMDQ5IDk5Ljg4NUwxOTkuMTMzIDEwNy42MDNBNzQgNzQgMCAxIDEgMTQ4LjM5NyA1Ni44NjdaIiBmaWxsPSJ1cmwoI2NoYWxrKSIvPgogIDxjaXJjbGUgY3g9IjE5Mi4zNDciIGN5PSI2My42NTMiIHI9IjIyIiBmaWxsPSJ1cmwoI2ZsYXQpIi8+Cjwvc3ZnPgo=">')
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

// Compiled into service.mjs. No device token is a Quiz login or a general API key.
function experimentService({db,sql,box,transaction,reject,missing,throttle,storage},checkSize) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS omni_devices (
      uid INTEGER NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
      id TEXT NOT NULL, digest TEXT UNIQUE, payload TEXT NOT NULL,
      PRIMARY KEY(uid,id)) STRICT;
    CREATE TABLE IF NOT EXISTS omni_runs (
      uid INTEGER NOT NULL, device TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL,
      PRIMARY KEY(uid,device,id),
      FOREIGN KEY(uid,device) REFERENCES omni_devices(uid,id) ON DELETE CASCADE) STRICT;
    CREATE TABLE IF NOT EXISTS omni_removed_runs (
      uid INTEGER NOT NULL, device TEXT NOT NULL, id TEXT NOT NULL,
      PRIMARY KEY(uid,device,id),
      FOREIGN KEY(uid,device) REFERENCES omni_devices(uid,id) ON DELETE CASCADE) STRICT;`);
  const digestToken=key=>createHash('sha256').update(key).digest('hex');
  const tokenRow=sql('SELECT * FROM omni_devices WHERE digest=?');
  const deviceRow=sql('SELECT * FROM omni_devices WHERE uid=? AND id=?');
  const runRow=sql('SELECT * FROM omni_runs WHERE uid=? AND device=? AND id=?');
  const devices=sql('SELECT * FROM omni_devices WHERE uid=?');
  const runs=sql('SELECT * FROM omni_runs WHERE uid=?');
  const invalid=()=>reject(400,'invalid_experiment');
  const fits=(v,n)=>typeof v==='string' && [...v].length<=n;
  const limit=(v,max)=>Number.isFinite(v) && v>=0 && v<=max;
  const count=v=>Number.isSafeInteger(v) && v>=0;
  const time=v=>count(v) && v<=4102444800000;
  const fields=(obj,allowed)=>record(obj) && Object.keys(obj).every(k=>allowed.includes(k));
  const metrics=m=>record(m) && Object.keys(m).length<=32 && Object.entries(m).every(([k,v])=>
    /^[A-Za-z][A-Za-z0-9_./-]{0,47}$/.test(k) && Number.isFinite(v));
  function validateRun(r) {
    if (!fields(r,['id','name','project','command','started','updated','status','step','total','eta','metrics','history','log','alerts','exitCode','git']) ||
        !fits(r.id,64) || !/^[\w-]{8,64}$/.test(r.id) || !fits(r.name,100) || !r.name.trim() ||
        !fits(r.project,100) || !fits(r.command,1000) || !time(r.started) || !r.started || !time(r.updated) ||
        r.updated<r.started || r.updated>Date.now()+300000 ||
        !['running','completed','failed','cancelled','ended'].includes(r.status) ||
        ('step' in r && !count(r.step)) || ('total' in r && (!count(r.total) || !r.total)) ||
        ('eta' in r && !limit(r.eta,1e10)) || ('exitCode' in r && !Number.isSafeInteger(r.exitCode)) ||
        !fits(r.log??'',16000) || !fits(r.git??'',100) || !metrics(r.metrics??{}) ||
        ('alerts' in r && (!Array.isArray(r.alerts) || r.alerts.length>6 || !r.alerts.every(a=>fits(a,120)))) ||
        ('history' in r && (!Array.isArray(r.history) || r.history.length>120 ||
          !r.history.every(p=>exact(p,'step','metrics') && count(p.step) && metrics(p.metrics))))) invalid();
  }
  function validateSample(body) {
    if (!fields(body,['sampledAt','cpu','ram','gpu','run']) || !time(body.sampledAt) || !body.sampledAt ||
        body.sampledAt>Date.now()+300000 || !limit(body.cpu??0,100) || !limit(body.ram??0,100) ||
        !Array.isArray(body.gpu) || body.gpu.length>8 || !body.gpu.every(g=>
          fields(g,['name','used','total','util']) && fits(g.name,80) && limit(g.used,1e9) &&
          limit(g.total,1e9) && limit(g.util,100))) invalid();
    if ('run' in body) validateRun(body.run);
  }
  const key=(uid,device,id='')=>'omni:experiments:v1:'+uid+':'+device+':'+id;
  function readDevice(row) {
    if (!row) missing();
    return box.open(key(row.uid,row.id),row.payload);
  }
  function readRun(row) {
    if (!row) missing();
    return box.open(key(row.uid,row.device,row.id),row.payload);
  }
  const used=sql(`SELECT (SELECT coalesce(sum(octet_length(payload)),0) FROM omni_runs WHERE uid=?)
    + (SELECT coalesce(sum(octet_length(payload)),0) FROM omni_devices WHERE uid=?) AS bytes`);
  function seal(uid,context,value,previous) {
    const payload=box.seal(context,value), old=previous?.payload.length||0;
    // Allow revocation and non-growing updates even under disk pressure.
    if (payload.length>old) {
      if (used.get(uid,uid).bytes+payload.length-old>8*MiB) reject(507,'experiment_quota');
      storage.require(uid,'experiment',payload.length,old);
      checkSize(old,payload);
    }
    return payload;
  }
  function saveDevice(uid,d,hash,row) {
    const payload=seal(uid,key(uid,d.id),d,row);
    sql(`INSERT INTO omni_devices VALUES(?,?,?,?)
      ON CONFLICT(uid,id) DO UPDATE SET payload=excluded.payload,digest=excluded.digest`).run(uid,d.id,hash,payload);
  }
  function saveRun(uid,r,row) {
    const payload=seal(uid,key(uid,r.device,r.id),r,row);
    sql(`INSERT INTO omni_runs VALUES(?,?,?,?)
      ON CONFLICT(uid,device,id) DO UPDATE SET payload=excluded.payload`).run(uid,r.device,r.id,payload);
  }
  function list(uid,viewer=false) {
    return {devices:devices.all(uid).map(readDevice).filter(d=>!viewer || d.kind!=='viewer'),
      runs:runs.all(uid).map(readRun).map(({log,history,command,...summary})=>viewer?{...summary,links:[]}:summary)
        .sort((a,b)=>b.updated-a.updated)};
  }
  function detail(uid,b) {
    if (!fits(b.device,64) || !fits(b.id,64)) invalid();
    return readRun(runRow.get(uid,b.device,b.id));
  }
  async function handle(uid,get,input) {
    throttle('experiments:'+uid,600);
    if (get) return list(uid);
    const b=await input(8192);
    return transaction(()=>{
      if (b.action==='create') {
        if (!fits(b.name,80) || !b.name.trim() || !['local','cloud','ssh','viewer'].includes(b.kind)) invalid();
        if (sql('SELECT count(*) n FROM omni_devices WHERE uid=? AND digest IS NOT NULL').get(uid).n>=32)
          reject(409,'device_limit');
        const id=randomUUID(),token=randomBytes(32).toString('base64url');
        saveDevice(uid,{id,name:b.name.trim(),kind:b.kind,revoked:false,lastSeen:0,gpu:[],
          rate:0,budget:0,billingStart:0,billingEnd:0,expires:0},digestToken(token));
        return {device:id,token};
      }
      if (!fits(b.device,64)) invalid();
      const row=deviceRow.get(uid,b.device), d=readDevice(row);
      if (b.action==='revoke') saveDevice(uid,{...d,revoked:true},null,row);
      else if (b.action==='billing') {
        const {rate,budget,billingStart,billingEnd,expires}=b;
        if (!limit(rate,1e9) || !limit(budget,1e9) || ![billingStart,billingEnd,expires].every(time) ||
            (billingEnd && (!billingStart || billingEnd<billingStart))) invalid();
        saveDevice(uid,{...d,rate,budget,billingStart,billingEnd,expires},row.digest,row);
      } else {
        const r=detail(uid,b);
        if (b.action==='detail') return {run:r};
        if (b.action==='delete') {
          sql('DELETE FROM omni_runs WHERE uid=? AND device=? AND id=?').run(uid,d.id,r.id);
          // An offline retry or a still-running job must not recreate a removed record.
          sql('INSERT INTO omni_removed_runs VALUES(?,?,?)').run(uid,d.id,r.id);
          sql(`DELETE FROM omni_removed_runs WHERE rowid IN
            (SELECT rowid FROM omni_removed_runs WHERE uid=? ORDER BY rowid DESC LIMIT -1 OFFSET 1024)`).run(uid);
        }
        else if (b.action==='link') {
          if (!Array.isArray(b.links) || b.links.length>32 || !b.links.every(s=>fits(s,80) && /^[\w-]+$/.test(s))) invalid();
          saveRun(uid,{...r,links:[...new Set(b.links)]},runRow.get(uid,d.id,r.id));
        } else invalid();
      }
      return {ok:true};
    });
  }
  async function agent(header,input) {
    const token=/^Bearer ([\w-]{43})$/.exec(header||'')?.[1];
    const hash=token && digestToken(token);
    const authorize=()=>{
      const row=hash && tokenRow.get(hash);
      if (!row) reject(401,'invalid_device');
      return row;
    };
    throttle('agent:'+authorize().id,1800);
    const body=await input();
    return transaction(()=>{
      // Revocation can race a slow upload. Recheck inside the write transaction.
      const row=authorize(), {uid,id}=row, d=readDevice(row);
      if (d.kind==='viewer') {
        if (body.action==='read') return list(uid,true);
        if (body.action==='detail') return {run:{...detail(uid,body),links:[]}};
        reject(403,'read_only');
      }
      validateSample(body);
      const {sampledAt,cpu,ram,gpu,run}=body;
      if (sampledAt>=d.lastSeen) saveDevice(uid,{...d,lastSeen:sampledAt,cpu,ram,gpu},hash,row);
      if (run && !sql('SELECT 1 FROM omni_removed_runs WHERE uid=? AND device=? AND id=?').get(uid,id,run.id)) {
        const old=runRow.get(uid,id,run.id), prev=old && readRun(old);
        if (!prev && sql('SELECT count(*) n FROM omni_runs WHERE uid=?').get(uid).n>=500) reject(507,'run_limit');
        if (!prev || (prev.status==='running' && run.updated>=prev.updated))
          saveRun(uid,{...run,device:id,links:prev?.links||[]},old);
      }
      return {ok:true,device:id};
    });
  }
  return {handle,agent};
}

// The Quiz host serves Omni on two allow-listed origins. Keep consent bound to
// the initiating host AND account session. No email address is an identifier.
import {randomBytes,randomUUID,createPrivateKey,constants,sign,X509Certificate} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync,accessSync,constants as fsFlags} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const msAuthority='https://login.microsoftonline.com/common/oauth2/v2.0/';
const msScope='https://graph.microsoft.com/Mail.Read offline_access';
const callbackPath='/api/omni/outlook/callback';
const minute=60000,week=7*86400000;
const nonce=()=>randomBytes(32).toString('base64url');
const hash64=data=>createHash('sha256').update(data).digest('base64url');
const jwtPart=obj=>Buffer.from(JSON.stringify(obj)).toString('base64url');

// A client-authentication key, distinct from HTTPS and the database key.
// Only the public DER certificate goes to the operator. Render's Linux
// container uses tmpfs during provision. No secrets in argv, stdout or logs.
function provisionSigner() {
  let base=tmpdir();
  if (process.platform==='linux') {
    try { accessSync('/dev/shm',fsFlags.W_OK); base='/dev/shm'; } catch { /* Minimal container without tmpfs. */ }
  }
  const dir=mkdtempSync(join(base,'omni-x509-'));
  try {
    const key=join(dir,'private'),config=join(dir,'openssl.cnf');
    writeFileSync(config,'[req]\ndistinguished_name=dn\nx509_extensions=client\n[dn]\n[client]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\n');
    const der=execFileSync('openssl',['req','-new','-x509','-sha256','-newkey','rsa:3072','-nodes',
      '-config',config,'-keyout',key,'-outform','DER','-days','730','-subj','/CN=Omni Outlook'],
      {stdio:['ignore','pipe','ignore'],timeout:15000});
    const pem=readFileSync(key,'utf8');
    if (!new X509Certificate(der).checkPrivateKey(createPrivateKey(pem))) throw Error('signer');
    return {pem,certificate:der.toString('base64')};
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

function clientAssertion(clientId,signer) {
  const now=Math.floor(Date.now()/1000);
  const der=Buffer.from(signer.certificate,'base64');
  const header={alg:'PS256',typ:'JWT','x5t#S256':hash64(der)};
  const claims={iss:clientId,sub:clientId,aud:msAuthority+'token',jti:randomUUID(),iat:now,nbf:now-30,exp:now+300};
  const data=jwtPart(header)+'.'+jwtPart(claims);
  const signature=sign('sha256',Buffer.from(data),{key:signer.pem,
    padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32});
  return data+'.'+signature.toString('base64url');
}

function outlookService(context,checkSize) {
  const {db,sql,box,transaction,reject,throttle,reauth,mfa,config}=context;
  const settings=config.outlook||{},send=settings.fetchImpl||fetch;
  db.exec(`CREATE TABLE IF NOT EXISTS omni_outlook (
    uid INTEGER PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
    binding TEXT NOT NULL, credential TEXT, payload TEXT, updated INTEGER,
    next_sync INTEGER, status TEXT NOT NULL, failures INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX IF NOT EXISTS omni_outlook_due ON omni_outlook(next_sync);
  CREATE TABLE IF NOT EXISTS omni_mail (
    uid INTEGER PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
    public_key TEXT NOT NULL UNIQUE, issued INTEGER, updated INTEGER, payload TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS omni_mail_clock (
    uid INTEGER PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE, issued INTEGER NOT NULL
  ) STRICT;`);
  const meta=key=>sql('SELECT value FROM metadata WHERE key=?').get('outlook:'+key)?.value;
  const saveMeta=(key,value)=>sql('INSERT OR REPLACE INTO metadata VALUES(?,?)').run('outlook:'+key,value);
  const signerContext='omni:outlook:certificate:v1';
  function signer() {
    const sealed=meta('signer');
    if (sealed) return box.open(signerContext,sealed);
    const value=provisionSigner();
    saveMeta('signer',box.seal(signerContext,value));
    return value;
  }
  function certificate() {
    try { return Buffer.from(signer().certificate,'base64'); }
    catch { reject(503,'暂时无法生成 Outlook 应用证书'); }
  }
  const clientId=()=>settings.clientId||meta('clientId');
  const activated=()=>!!settings.clientId||meta('active')==='1';
  const available=uid=>!!clientId() && (uid===1||activated());

  async function exchange(grant,signal) {
    const id=clientId();
    const auth={
      client_assertion_type:'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion:clientAssertion(id,signer())
    };
    const result=await send(msAuthority+'token',{method:'POST',redirect:'error',
      signal:AbortSignal.any([signal,AbortSignal.timeout(12000)]),
      headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({client_id:id,scope:msScope,...auth,...grant})});
    const data=await result.json();
    if (!result.ok) {
      const invalid=['invalid_grant','interaction_required','consent_required'].includes(data?.error);
      throw Object.assign(Error('outlook_token'),{reauth:invalid,retryAfterMs:Number(result.headers.get('Retry-After'))*1000});
    }
    const valid=v=>typeof v==='string' && v.length>0 && v.length<32768;
    const refresh=data.refresh_token??grant.refresh_token;
    if (!valid(data.access_token)||!valid(refresh)||
        (data.scope && !/(?:^|\s)(?:https:\/\/graph\.microsoft\.com\/)?Mail\.Read(?:\s|$)/i.test(data.scope)))
      throw Object.assign(Error('outlook_scope'),{reauth:true});
    return {refresh,access:data.access_token};
  }

  const find=sql('SELECT * FROM omni_outlook WHERE uid=?');
  const legacy=sql('SELECT * FROM omni_mail WHERE uid=?');
  function clearLegacy(uid) {
    sql('DELETE FROM omni_mail WHERE uid=?').run(uid);
    sql('DELETE FROM omni_mail_clock WHERE uid=?').run(uid);
  }
  const aad=(row,field)=>'omni:outlook:v1:'+row.uid+':'+row.binding+':'+field;
  const pending=new Map(),jobs=new Map();
  let closed=false,lastPrune=0;
  function cancel(uid) {
    pending.get(uid)?.stop.abort();
    pending.delete(uid);
    jobs.get(uid)?.abort();
    jobs.delete(uid);
  }
  function summary(uid) {
    const row=find.get(uid),old=!row && legacy.get(uid);
    const status=row?.status||(old?'legacy':'disconnected');
    const recent=item=>Date.parse(item.receivedDateTime)>=Date.now()-week;
    let items=[];
    if (row?.payload) items=box.open(aad(row,'delta'),row.payload).entries.map(e=>e.item);
    else if (old?.payload) items=box.open('omni:mail:v1:'+uid+':'+old.issued,old.payload);
    return {configured:available(uid),connected:!!row,status,updatedAt:row?.updated??old?.updated??null,
      items:items.filter(recent).slice(0,12),...(uid===1 && clientId() && !activated()?{pending:true}:{})};
  }

  // One renewable, encrypted credential per binding. A late response cannot
  // restore a deleted account, replace a re-linked inbox or advance its cursor.
  async function run(row,stop,access) {
    const {uid,binding}=row,signal=stop.signal;
    try {
      if (!access) {
        const refresh=box.open(aad(row,'refresh'),row.credential);
        const next=await exchange({grant_type:'refresh_token',refresh_token:refresh},signal);
        if (signal.aborted) return;
        if (next.refresh!==refresh) {
          // Rotate before the Graph call, even if that call later fails.
          const credential=box.seal(aad(row,'refresh'),next.refresh);
          checkSize(row.credential.length,credential);
          if (!sql('UPDATE omni_outlook SET credential=? WHERE uid=? AND binding=?').run(credential,uid,binding).changes) return;
        }
        access=next.access;
      }
      const previous=row.payload?box.open(aad(row,'delta'),row.payload):null;
      const {cursor,entries}=await outlookDelta({accessToken:access,previous,fetchImpl:send,signal});
      if (signal.aborted) return;
      const payload=box.seal(aad(row,'delta'),{cursor,entries});
      const now=Date.now();
      checkSize(row.payload?.length||0,payload);
      sql("UPDATE omni_outlook SET payload=?,updated=?,next_sync=?,failures=0,status='ready' WHERE uid=? AND binding=?")
        .run(payload,now,now+15*minute,uid,binding);
    } catch (error) {
      if (signal.aborted) return;
      if (error.reauth || [401,403].includes(error.status)) {
        sql("UPDATE omni_outlook SET credential=NULL,next_sync=NULL,status='reauth' WHERE uid=? AND binding=?").run(uid,binding);
      } else {
        const backoff=minute*2**Math.min(row.failures,6);
        const delay=Math.max(backoff,Math.min(86400000,error.retryAfterMs||0));
        sql("UPDATE omni_outlook SET status='retry',failures=failures+1,next_sync=? WHERE uid=? AND binding=?")
          .run(Date.now()+delay,uid,binding);
      }
    } finally {
      if (jobs.get(uid)===stop) jobs.delete(uid);
    }
  }
  function start(row,access) {
    if (jobs.has(row.uid) || !row.credential || jobs.size>=4) return;
    sql("UPDATE omni_outlook SET status='syncing' WHERE uid=?").run(row.uid);
    const stop=new AbortController();
    jobs.set(row.uid,stop);
    // Async errors never include a token, message or provider URL in logs.
    run(row,stop,access).then(()=>setImmediate(tick).unref()).catch(()=>console.error('Outlook job storage failure'));
  }
  function tick() {
    if (closed) return;
    try {
      const now=Date.now();
      for (const [uid,auth] of pending) if (auth.expires<=now) {
        auth.stop.abort();
        pending.delete(uid);
      }
      if (now-lastPrune>60*minute) {
        // Don't retain old snapshots indefinitely after consent is revoked.
        sql('UPDATE omni_outlook SET payload=NULL WHERE payload IS NOT NULL AND updated<?').run(now-week);
        sql('UPDATE omni_mail SET payload=NULL WHERE payload IS NOT NULL AND updated<?').run(now-week);
        lastPrune=now;
      }
      if (!clientId() || jobs.size>=4) return;
      // This service is the only writer on the Render disk. A restart will
      // retry outstanding work based on persisted due time without a browser.
      const due=sql('SELECT * FROM omni_outlook WHERE next_sync<=? ORDER BY next_sync LIMIT 4').all(now);
      for (const row of due) start(row);
    } catch { console.error('Outlook scheduler storage failure'); }
  }
  const timer=setInterval(tick,15000);
  timer.unref();
  setImmediate(tick).unref();

  function connect(uid,{session,origin}) {
    if (!available(uid)) reject(503,'站长尚未启用 Outlook');
    throttle('outlook-start:'+uid,10);
    if (!pending.has(uid) && pending.size>=1024) reject(429,'授权请求较多，请稍后再试');
    pending.get(uid)?.stop.abort();
    const state=nonce(),verifier=nonce(),redirect=origin+callbackPath;
    pending.set(uid,{state,verifier,redirect,session,expires:Date.now()+10*minute,stop:new AbortController()});
    const params=new URLSearchParams({client_id:clientId(),redirect_uri:redirect,response_type:'code',response_mode:'query',
      prompt:'select_account',scope:msScope,state,code_challenge:hash64(verifier),code_challenge_method:'S256'});
    return {authorizeUrl:msAuthority+'authorize?'+params};
  }
  async function callback(uid,session,url) {
    const auth=pending.get(uid),params=url.searchParams;
    if (!auth || auth.used || auth.expires<=Date.now() || auth.session!==session ||
        auth.redirect!==url.origin+url.pathname || params.getAll('state').length!==1 ||
        auth.state!==params.get('state')) return 'expired';
    auth.used=true;
    try {
      if (params.has('error')) return params.get('error')==='access_denied'?'denied':'failed';
      const code=params.get('code');
      if (!code || code.length>8192 || params.getAll('code').length!==1) return 'failed';
      const tokens=await exchange({grant_type:'authorization_code',code,redirect_uri:auth.redirect,
        code_verifier:auth.verifier},auth.stop.signal);
      if (auth.stop.signal.aborted || auth.expires<=Date.now() ||
          !sql('SELECT 1 FROM sessions WHERE digest=? AND uid=? AND expires>?').get(session,uid,Date.now())) return 'expired';
      const binding=nonce(),credential=box.seal(aad({uid,binding},'refresh'),tokens.refresh);
      transaction(()=>{
        clearLegacy(uid);
        sql('DELETE FROM omni_outlook WHERE uid=?').run(uid);
        checkSize(0,credential);
        sql("INSERT INTO omni_outlook(uid,binding,credential,next_sync,status) VALUES(?,?,?,?,'syncing')")
          .run(uid,binding,credential,Date.now());
        if (uid===1 && !activated()) saveMeta('active','1');
      });
      cancel(uid);
      start(find.get(uid),tokens.access);
      return 'connected';
    } catch { return 'failed'; }
    finally { if (pending.get(uid)===auth) pending.delete(uid); }
  }

  async function handle(uid,get,input,browser) {
    if (get) return summary(uid);
    throttle('outlook-write:'+uid,30);
    const body=await input(2048);
    if (body.action==='configure') {
      if (uid!==1) reject(403,'仅限站长');
      const id=body.clientId;
      if (typeof id!=='string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
        reject(400,'请输入应用程序（客户端）ID');
      if (!meta('signer')) reject(409,'请先下载公钥证书并在微软上传');
      await reauth(sql('SELECT * FROM users WHERE uid=1').get(),body,browser.session);
      if (activated()) reject(409,'Outlook 已启用');
      mfa.verify(body.otp);
      cancel(uid);
      saveMeta('clientId',id.toLowerCase());
      return summary(uid);
    }
    if (!exact(body,'action')) reject(400,'无效的 Outlook 操作');
    if (body.action==='connect') return connect(uid,browser);
    if (body.action==='disconnect') {
      cancel(uid);
      transaction(()=>{
        clearLegacy(uid);
        sql('DELETE FROM omni_outlook WHERE uid=?').run(uid);
      });
      return summary(uid);
    }
    if (body.action==='sync') {
      const row=find.get(uid);
      if (!row?.credential || !available(uid)) reject(409,'请先连接 Outlook');
      if (row.status==='retry' && row.next_sync>Date.now()) reject(429,'同步暂时不可用，稍后将自动重试');
      if (!jobs.has(uid)) {
        throttle('outlook-now:'+uid,6);
        if (jobs.size>=4) reject(429,'正在同步其他账户，请稍后重试');
        start(row);
      }
      return summary(uid);
    }
    reject(400,'无效的 Outlook 操作');
  }
  function close() {
    closed=true;
    clearInterval(timer);
    for (const uid of [...pending.keys(),...jobs.keys()]) cancel(uid);
  }
  return {handle,callback,certificate,cancel,close};
}

// Use only Graph's short preview. No body, attachments, model API or links in
// the message are fetched. The cache holds ranked summaries, never raw rows.
const inboxDeltaURL='https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta';
const inboxFields='id,subject,from,bodyPreview,receivedDateTime,importance,flag,webLink,isRead';
const graphFailure=(status=502,retryAfterMs=0)=>Object.assign(Error('outlook_graph'),{status,retryAfterMs});

function graphLink(link) {
  // OData returns both /mailFolders/inbox and /mailFolders('opaque-id').
  // Pass its state token back verbatim, but only to the Graph delta endpoint.
  if (typeof link==='string' && link.length<=16384 && !/[\s\\\x00-\x1f\x7f]/.test(link)) {
    const url=URL.parse(link);
    if (url?.protocol==='https:' && url.host==='graph.microsoft.com' && !url.username && !url.password && !url.hash &&
        /^\/v1\.0\/(?:me|users(?:\([^)]+\)|\/[^/]+))\/mailfolders(?:\([^)]+\)|\/[^/]+)\/messages\/(?:microsoft\.graph\.)?delta(?:\(\))?\/?$/i.test(url.pathname) &&
        url.search) return link;
  }
  throw graphFailure();
}

async function graphPage(link,accessToken,fetchImpl,signal,budget) {
  let response,body;
  try {
    signal.throwIfAborted();
    response=await fetchImpl(graphLink(link),{signal,redirect:'error',headers:{
      Authorization:'Bearer '+accessToken,Prefer:'odata.maxpagesize=100',Accept:'application/json'
    }});
    const chunks=[];
    let bytes=0;
    for await (const chunk of response.body) {
      bytes+=chunk.length;
      budget.bytes-=chunk.length;
      if (bytes>1024*1024 || budget.bytes<0) throw graphFailure();
      chunks.push(chunk);
    }
    body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    // Discard provider error text and network exceptions that can contain URLs.
    if (!response || response.ok) throw graphFailure();
  }
  if (!response.ok) {
    const status=response.status, retry=response.headers.get('Retry-After');
    const wait=/^\d+$/.test(retry)?Number(retry)*1000:Date.parse(retry)-Date.now();
    if ([400,404].includes(status) && /^(?:error)?(?:syncstatenotfound|invalidsyncstatedata|invaliddeltatoken)$/i.test(body?.error?.code))
      throw graphFailure(410);
    throw graphFailure(status,Number.isFinite(wait) && wait>0?wait:0);
  }
  if (!Array.isArray(body?.value) || !!body['@odata.nextLink']===!!body['@odata.deltaLink']) throw graphFailure();
  return body;
}

const graphClean=(s,n)=>typeof s==='string'?s.slice(0,n).toWellFormed()
  .replace(/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069\s]+/g,' ').trim():'';
const privateCode=/验证码|驗證碼|动态密码|一次性密码|登录码|登录链接|密码重置|重置密码|\b(?:otp|passcode|one[- ]time (?:code|password)|(?:verification|security|authentication|login|sign[- ]in|access) code|your code is|code[: ]+\d{4,8}|(?:magic|secure|sign[- ]in|login|password reset) link|reset (?:your )?password|verify (?:your )?(?:email|identity|account))\b/i;
const promoMail=/促销|优惠券|限时优惠|折扣|\b(?:shop now|buy now|flash sale|promo code|special offer|exclusive deal)\b|% off/i;
const dueMail=/截止|截至|到期|最后期限|逾期|\b(?:deadline|overdue|due (?:on|by|in|date|today|tomorrow|\d{1,2}|(?:mon|tues|wednes|thurs|fri|satur|sun)day)|(?:submit|rsvp|reply|respond) by|expires? (?:on|in|today|tomorrow)|no later than)\b/i;
const requestMail=/请.{0,12}(?:回复|答复|确认|提交|填写|审核|签署|查收|处理|发送)|待处理|\b(?:action (?:required|needed)|please (?:reply|respond|confirm|review|complete|submit|sign|send|fill)|(?:can|could|would) you|(?:reply|respond|rsvp) by|response requested)\b/i;
const meetingMail=/会议(?:通知|邀请|取消|改期|时间)|面试(?:通知|邀请|时间)|\binvitation:|\b(?:meeting (?:invitation|update|cancelled|canceled|rescheduled)|interview invitation|appointment reminder|rsvp)\b/i;
const dateMail=/(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}月\d{1,2}[日号]|今天|明天|后天|(?:下周|周|星期)[一二三四五六日天]|\b(?:today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2}|\d{1,2} (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\b)(?:[ ,]*(?:at |下午|上午)?\d{1,2}(?::\d\d|点| ?[ap]m)(?: ?[ap]m)?)?|\b\d{1,2}:\d\d(?: ?[ap]m)?\b/i;

function graphSummary(subject,preview) {
  const raw=subject+' '+preview;
  if (privateCode.test(raw) || promoMail.test(raw) ||
      (/\b\d{5,8}\b/.test(raw) && /登录|验证|\b(?:sign[- ]in|verify|verification|authenticate|2fa|mfa)\b/i.test(raw))) return;
  const text=raw.replace(/(?:https?:\/\/|www\.)\S+/gi,'');
  const due=dueMail.test(text), request=requestMail.test(text), meeting=meetingMail.test(text);
  const security=/异常登录|新设备登录|安全提醒|\b(?:new (?:device )?(?:login|sign[- ]in)|unusual (?:activity|sign[- ]in)|security alert)\b/i.test(subject);
  const payment=/付款回执|支付成功|付款确认|\b(?:receipt for your payment|payment (?:receipt|confirmation))\b/i.test(subject);
  if (/退订|取消订阅|\b(?:unsubscribe|newsletter)\b/i.test(text) &&
      !security && !payment && !dueMail.test(subject) && !requestMail.test(subject)) return;
  const decision=/录用通知|评审结果|录取结果|\b(?:notification of (?:acceptance|decision)|review results|decision on your (?:paper|submission|application))\b/i.test(subject);
  const score=4*due+3*request+3*meeting+5*security+2*payment+5*decision;
  let label=security?'账户安全提醒':payment?'付款回执':meeting?'会议或预约通知':decision?'评审结果通知':due?'请留意期限':'重要邮件';
  if (request) {
    const actions=[
      [/提交|\bsubmit\b/i,'提交材料'],[/确认|\bconfirm\b/i,'确认'],[/回复|答复|\b(?:reply|respond|rsvp)\b/i,'回复'],
      [/审核|\breview\b/i,'审阅'],[/签署|\bsign (?:the|this|and)\b/i,'签署文件'],[/填写|\bfill\b/i,'填写信息']
    ];
    label='对方请求'+(actions.find(([pattern])=>pattern.test(text))?.[1]||'处理');
  }
  // Keep dates in the sender's wording and timezone. Never infer a calendar
  // date from "tomorrow" or treat a mentioned time as a definite deadline.
  const sentences=preview.replace(/(?:https?:\/\/|www\.)\S+/gi,'').split(/(?<=[。！？!?])|(?<=\.)\s+/)
    .map(s=>s.replace(/^(?:Dear|Hi|Hello) [^,，]{1,32}[,，]\s*/i,'').trim()).filter(Boolean);
  const key=sentences.find(s=>dueMail.test(s)||requestMail.test(s))||sentences.find(s=>dateMail.test(s))
    ||sentences.find(s=>s.length>8);
  let excerpt=key && key!==subject?key.replace(/^(?:请|您好，|您的|(?:please|your|the)\s+)/i,''):'';
  if (excerpt===preview) {
    const phrase=excerpt.split(/[，,；;。！？!?]|\.$/)[0];
    if (phrase.length<excerpt.length) excerpt=phrase;
    else {
      // A single sentence with no punctuation may itself be the complete
      // preview. Pick a phrase or keywords rather than archiving it verbatim.
      const terms=excerpt.match(/[a-z0-9][a-z0-9'-]+/gi)?.filter(s=>!/^(?:of|for|is|in|on|and|has|was|are|to|an|the)$/i.test(s));
      const words=terms?.slice(0,6).join(' ');
      if (words && words!==excerpt) excerpt=words;
      else excerpt=excerpt.length>5?graphClean(excerpt,Math.min(72,excerpt.length-3))+'…':'';
    }
  }
  if (excerpt.length>90) excerpt=graphClean(excerpt,90)+'…';
  const when=text.match(dateMail)?.[0];
  const summary=[label,when && !excerpt.includes(when)?'原文时间为 '+when:'',excerpt?'「'+excerpt+'」':''].filter(Boolean).join(' · ');
  return {score,summary};
}

function graphEntry(row,old,cutoff,now) {
  if (row['@removed']) return;
  const prior=old?.item;
  const received=row.receivedDateTime??prior?.receivedDateTime;
  const time=typeof received==='string'?Date.parse(received):NaN;
  const webLink=row.webLink??prior?.webLink;
  if (!(time>=cutoff && time<=now+300000) || typeof webLink!=='string' || webLink.length>8192 ||
      /[\s\\\x00-\x1f\x7f]/.test(webLink) || !/^https:\/\/outlook\.(?:office\.com|office365\.com|live\.com|cloud\.microsoft)\//i.test(webLink)) return;
  const address=row.from?.emailAddress;
  const sender=graphClean(address?.name||address?.address||prior?.sender,120);
  const subject=graphClean(row.subject??prior?.subject,240)||'（无主题）';
  // Some Graph folder-level changes contain only an id and read state.
  const digest=old && row.bodyPreview===undefined && subject===prior.subject
    ? {score:old.score,summary:prior.summary}:graphSummary(subject,graphClean(row.bodyPreview,255));
  const flagged=row.flag===undefined?old?.flagged===true:row.flag?.flagStatus==='flagged';
  const high=row.importance===undefined?old?.high===true:row.importance==='high';
  const read=[true,'true'].includes(row.isRead??old?.read);
  if (!digest || (!digest.score && !flagged && !high)) return;
  const item={subject,sender,summary:digest.summary,receivedDateTime:new Date(time).toISOString(),webLink};
  return {id:row.id,score:digest.score,flagged,high,read,item};
}

function graphResult(cursor,rows) {
  const rank=row=>row.score+9*row.flagged+6*row.high+Number(!row.read);
  const ranked=Array.from(rows.values()).sort((a,b)=>rank(b)-rank(a) ||
    b.item.receivedDateTime.localeCompare(a.item.receivedDateTime));
  // A few spare candidates let a deletion promote the next email without
  // requesting a fresh week on every sync. Cap disk use even for long links.
  const entries=[];
  let bytes=0;
  for (const entry of ranked.slice(0,36)) {
    bytes+=Buffer.byteLength(JSON.stringify(entry));
    if (bytes>96*1024) break;
    entries.push(entry);
  }
  return {cursor,entries,items:entries.slice(0,12).map(e=>e.item)};
}

export async function outlookDelta({accessToken,previous,now=Date.now(),fetchImpl=fetch,signal}) {
  const cutoff=now-7*86400000;
  const query=new URLSearchParams({$select:inboxFields,$filter:'receivedDateTime ge '+new Date(cutoff).toISOString(),
    $orderby:'receivedDateTime desc'});
  const start=inboxDeltaURL+'?'+query;
  let link=previous?.cursor?graphLink(previous.cursor):start;
  const rows=new Map();
  if (previous?.cursor) for (const row of previous.entries)
    if (Date.parse(row.item.receivedDateTime)>=cutoff) rows.set(row.id,row);
  const timeout=AbortSignal.timeout(45000),stop=signal?AbortSignal.any([timeout,signal]):timeout;
  const budget={bytes:16*1024*1024},seen=new Set();
  // A filtered delta round can include up to 5,000 messages. Only return a
  // replacement snapshot after following all pages, including empty ones.
  for (let i=0;i<64;i++) {
    if (seen.has(link)) throw graphFailure();
    seen.add(link);
    let page;
    try { page=await graphPage(link,accessToken,fetchImpl,stop,budget); }
    catch (error) {
      if (error.status!==410 || seen.has(start)) throw error;
      rows.clear();
      link=start;
      continue;
    }
    let missingFlagged=false;
    for (const change of page.value) {
      const id=change?.id;
      if (typeof id!=='string' || !id.length || id.length>2048) throw graphFailure();
      // An ordinary email is deliberately not cached. If a later sparse update
      // flags it, rebuild the week once to recover its selected fields rather
      // than keeping unimportant messages or requesting an unscoped message.
      if (!rows.has(id) && !change['@removed'] && (!change.webLink || !change.receivedDateTime) &&
          (change.flag?.flagStatus==='flagged' || change.importance==='high')) missingFlagged=true;
      const entry=graphEntry(change,rows.get(id),cutoff,now);
      if (entry) rows.set(id,entry);
      else rows.delete(id);
    }
    if (missingFlagged && !seen.has(start)) {
      rows.clear();
      link=start;
      continue;
    }
    if (page['@odata.deltaLink']) return graphResult(graphLink(page['@odata.deltaLink']),rows);
    link=graphLink(page['@odata.nextLink']);
  }
  throw graphFailure();
}

// Shared by both browsers and the cloud API. An empty value removes the link.
export function validHomepageUrl(value) {
  if (value === '') return true;
  if (typeof value !== 'string' || value.length > 2048 ||
      /[\s\\\x00-\x1f\x7f-\x9f\ud800-\udfff]/u.test(value)) return false;
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || /[@%]|:$/.test(authority)) return false;
  try {
    const {hostname} = new URL(value);
    if (hostname.startsWith('[')) return true; // URL has parsed an IPv6 literal.
    const host = hostname.replace(/\.$/, '');
    // Browsers expand abbreviated, octal and hexadecimal IPv4 literals.
    if (/^[\d.]+$/.test(host) && authority.split(':')[0].replace(/\.$/, '') !== host) return false;
    return host.length <= 253 && host.split('.').every(label =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
  } catch { return false; }
}
