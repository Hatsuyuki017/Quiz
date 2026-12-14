import questionTypes from '../js/types.js';
import validation from '../js/validation.js';
const record = v => v !== null && typeof v==='object' && !Array.isArray(v);
const strings = v => Array.isArray(v) && v.every(x=>typeof x==='string');
const key = k => typeof k==='string' && /^[a-z0-9-]+:[\w.-]+$/.test(k);
const count = n => Number.isSafeInteger(n) && n>=0;
const types=questionTypes.ids;
function valid(data) {
  if (!record(data) || !record(data.stats) || !record(data.notes) || !record(data.daily) ||
      !Array.isArray(data.history) || data.history.length>5000) return false;
  for (const [k,s] of Object.entries(data.stats)) {
    if (!key(k)||!record(s)||!count(s.a)||!count(s.c)||s.c>s.a||!record(s.oc)||!Object.values(s.oc).every(count)) return false;
  }
  for (const [k,n] of Object.entries(data.notes)) if (!key(k)||typeof n!=='string') return false;
  for (const e of data.history) {
    if (!record(e)||!key(e.k)||e.k!==e.c+':'+e.id||!types.includes(e.ty)||!count(e.t)||
        (e.score!==undefined && !(Number.isFinite(e.score) && e.score > 0 && e.score < 1 && e.ok===false))||
        typeof e.ok!=='boolean'||typeof e.ua!=='string'||typeof e.ca!=='string') return false;
  }
  for (const [date,banks] of Object.entries(data.daily)) {
    if (!/^\d{4}-\d\d-\d\d$/.test(date)||!record(banks)) return false;
    for (const [id,byType] of Object.entries(banks)) {
      if (!/^[a-z0-9-]+$/.test(id)||!record(byType)) return false;
      for (const [type,pair] of Object.entries(byType)) {
        if (!types.includes(type)||!Array.isArray(pair)||pair.length!==2||!pair.every(count)) return false;
      }
    }
  }
  const r=data.round;
  if (r===null) return true;
  if (!record(r) || !strings(r.items) || !record(r.answers)) return false;
  if (r.reviewing!==undefined && typeof r.reviewing!=='boolean') return false;
  if (r.drafts!==undefined) {
    const items=new Set(r.items);
    if (!record(r.drafts) || !Object.entries(r.drafts).every(([k,values])=>
      items.has(k) && !Object.hasOwn(r.answers,k) && strings(values) && values.some(v=>v.trim()))) return false;
  }
  return r.v===1&&r.items.every(key)&&strings(r.courses)&&
    r.courses.every(id=>/^[a-z0-9-]+$/.test(id))&&count(r.index)&&r.index<r.items.length&&
    Object.entries(r.answers).every(([k,a])=>key(k)&&record(a)&&strings(a.picks)&&
      (a.score===undefined||a.score===null||(Number.isFinite(a.score)&&a.score>=0&&a.score<=1))&&
      (a.inputs===undefined||strings(a.inputs))&&[true,false,null].includes(a.ok))&&
    record(r.ranges)&&record(r.pos)&&types.includes(r.tab)&&Object.hasOwn(r.ranges,r.tab)&&
    Object.entries(r.ranges).every(([ty,p])=>types.includes(ty)&&Array.isArray(p)&&p.length===2&&p.every(count)&&p[0]<p[1]&&p[1]<=r.items.length);
}

// Incremental practice operations (task 15). Each op has a client-made id; the
// server keeps (uid, op id) for RETAIN_MS so a resent op is applied once. Ops
// older than ACCEPT_MS are refused, so a pruned id can never count twice.
export const ACCEPT_MS = 7 * 86400e3, RETAIN_MS = 8 * 86400e3, MAX_OPS = 200;
const NOTE_LIMIT = 20000;
const opId = v => typeof v==='string' && /^[A-Za-z0-9_-]{8,64}$/.test(v);
const day = v => typeof v==='string' && /^\d{4}-\d\d-\d\d$/.test(v);
export const CONFLICT_MARK = '\n\n— 另一设备的笔记 / Note from another device —\n';

function applyOp(data, op, reject) {
  if (op.type==='answer') {
    const e=op.entry;
    if (!record(e) || !day(op.day) || !(op.picks===undefined || strings(op.picks)) || (op.picks||[]).length>50) reject(400,'练习记录格式无效');
    const entry={t:e.t,k:e.k,c:e.c,id:e.id,ty:e.ty,ua:e.ua,ca:e.ca,ok:e.ok};
    if (e.score!==undefined) entry.score=e.score;
    if (!key(entry.k) || entry.k!==entry.c+':'+entry.id || !types.includes(entry.ty)
        || !/^[a-z0-9-]+$/.test(entry.c) || entry.c in Object.prototype
        || (op.picks||[]).some(p=>p in Object.prototype)) reject(400,'练习记录格式无效');
    if (typeof entry.ua!=='string' || typeof entry.ca!=='string' || entry.ua.length>32000 || entry.ca.length>32000) reject(400,'练习记录格式无效');
    const s=data.stats[entry.k] || (data.stats[entry.k]={a:0,c:0,oc:{}});
    s.a+=1; if (entry.ok===true) s.c+=1;
    for (const p of op.picks||[]) s.oc[p]=(s.oc[p]||0)+1;
    // Keep newest first, the same order as the browser store.
    let at=0;
    while (at<data.history.length && data.history[at].t>entry.t) at++;
    data.history.splice(at,0,entry);
    if (data.history.length>5000) data.history.length=5000;
    const cell=((data.daily[op.day] ||= {})[entry.c] ||= {})[entry.ty] ||= [0,0];
    cell[0]+=1; if (entry.ok===true) cell[1]+=1;
    return 'applied';
  }
  if (op.type==='note') {
    if (!key(op.k) || typeof op.text!=='string' || typeof op.prev!=='string' || op.text.length>NOTE_LIMIT) reject(400,'笔记格式无效');
    const current=data.notes[op.k] || '', next=op.text.trim();
    // Conflict rule: if another device changed the note since this one read it,
    // keep both texts instead of silently replacing either.
    let value=next, outcome='applied';
    if (current!==op.prev.trim() && current!==next) {
      value=next ? current+CONFLICT_MARK+next : current;
      outcome='merged';
    }
    if (value) data.notes[op.k]=value.slice(0,NOTE_LIMIT*2); else delete data.notes[op.k];
    return outcome;
  }
  if (op.type==='round') {
    // Conflict rule: the most recent position wins. Answers already recorded are
    // never lost because they travel as their own answer ops.
    if (op.round!==null && !record(op.round)) reject(400,'轮次格式无效');
    if (count(data.round?.at) && data.round.at>op.t) return 'stale';
    data.round=op.round ? {...op.round,at:op.t} : null;
    return 'applied';
  }
  if (op.type==='clear-history') { data.history=[]; return 'applied'; }
  reject(400,'未知的练习操作');
}

// Independent revisions keep template edits out of routine answer writes.
// Table names are module constants, never supplied by a request.
function privateDocument({sql,box,transaction,reject,storage},table,project) {
  function read(uid) {
    const row=sql('SELECT * FROM '+table+' WHERE uid=?').get(uid);
    if (!row) return {revision:0,data:null};
    return {revision:row.revision,updated:row.updated,data:box.open(table+':'+uid+':'+row.revision,row.payload)};
  }
  function write(uid,body) {
    const {revision,data}=body;
    if (body.uid!==String(uid).padStart(9,'0')) reject(403,'账号已切换');
    if (!count(revision)) reject(400,'版本号无效');
    const next=revision+1, updated=Date.now();
    const payload=box.seal(table+':'+uid+':'+next,project(data));
    transaction(()=>{
      const prior=sql('SELECT revision FROM '+table+' WHERE uid=?').get(uid)?.revision || 0;
      if (revision!==prior) reject(409,'其他设备已更新，请选择保留的记录');
      storage?.require(uid,table==='practice'?'practice':'bank',payload.length,
        sql('SELECT length(CAST(payload AS BLOB)) AS n FROM '+table+' WHERE uid=?').get(uid)?.n || 0);
      sql('INSERT OR REPLACE INTO '+table+' VALUES(?,?,?,?)').run(uid,next,payload,updated);
    });
    return {revision:next,updated};
  }
  return {read,write};
}

export function practiceService(context) {
  const {sql,box,transaction,reject,config={},storage}=context;
  const now=()=>config.clock?.() ?? Date.now();
  const {read,write}=privateDocument(context,'practice',data=>{
    if (!valid(data)) context.reject(400,'练习备份格式无效，请检查备份');
    const {stats,history,notes,daily,round}=data;
    return {stats,history,notes,daily,round};
  });
  // POST /api/practice/ops — {uid, revision, ops:[{id, t, type, ...}]}. The
  // revision is the base the client last saw. A different base is merged, and
  // the reply says so, so the page can fetch the latest copy.
  function ops(uid,body) {
    if (body.uid!==String(uid).padStart(9,'0')) reject(403,'账号已切换');
    if (!count(body.revision) || !Array.isArray(body.ops) || !body.ops.length || body.ops.length>MAX_OPS) reject(400,'练习操作格式无效');
    const ids=new Set();
    for (const op of body.ops) {
      if (!record(op) || !opId(op.id) || !count(op.t) || ids.has(op.id)) reject(400,'练习操作格式无效');
      ids.add(op.id);
    }
    const at=now();
    return transaction(()=>{
      const row=sql('SELECT revision FROM practice WHERE uid=?').get(uid);
      const prior=row?.revision || 0;
      const current=read(uid).data || {stats:{},history:[],notes:{},daily:{},round:null};
      const seen=sql('SELECT 1 FROM practice_ops WHERE uid=? AND op=?');
      const remember=sql('INSERT INTO practice_ops VALUES(?,?,?)');
      const results={};
      let changed=false;
      for (const op of body.ops) {
        if (seen.get(uid,op.id)) { results[op.id]='duplicate'; continue; }
        if (at-op.t>ACCEPT_MS || op.t-at>86400e3) { results[op.id]='expired'; continue; }
        results[op.id]=applyOp(current,op,reject);
        remember.run(uid,op.id,at);
        changed=true;
      }
      sql('DELETE FROM practice_ops WHERE uid=? AND created<?').run(uid,at-RETAIN_MS);
      if (!changed) return {revision:prior,updated:row ? sql('SELECT updated FROM practice WHERE uid=?').get(uid).updated : 0,results,merged:body.revision!==prior};
      if (!valid(current)) reject(400,'练习备份格式无效，请检查备份');
      const next=prior+1;
      const {stats,history,notes,daily,round}=current;
      const sealed=box.seal('practice:'+uid+':'+next,{stats,history,notes,daily,round});
      storage?.require(uid,'practice',sealed.length,sql('SELECT length(CAST(payload AS BLOB)) AS n FROM practice WHERE uid=?').get(uid)?.n || 0);
      sql('INSERT OR REPLACE INTO practice VALUES(?,?,?,?)').run(uid,next,sealed,at);
      return {revision:next,updated:at,results,merged:body.revision!==prior};
    });
  }
  return {read,write,ops};
}

export function templateService(context) {
  return privateDocument(context,'question_templates',data=>{
    try { return validation.questionTemplates(data); }
    catch (error) { context.reject(400,error.message); }
  });
}
