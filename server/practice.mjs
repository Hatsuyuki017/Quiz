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

// Independent revisions keep template edits out of routine answer writes.
// Table names are module constants, never supplied by a request.
function privateDocument({sql,box,transaction,reject},table,project) {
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
      sql('INSERT OR REPLACE INTO '+table+' VALUES(?,?,?,?)').run(uid,next,payload,updated);
    });
    return {revision:next,updated};
  }
  return {read,write};
}

export function practiceService(context) {
  return privateDocument(context,'practice',data=>{
    if (!valid(data)) context.reject(400,'练习备份格式无效，请检查备份');
    const {stats,history,notes,daily,round}=data;
    return {stats,history,notes,daily,round};
  });
}

export function templateService(context) {
  return privateDocument(context,'question_templates',data=>{
    try { return validation.questionTemplates(data); }
    catch (error) { context.reject(400,error.message); }
  });
}
