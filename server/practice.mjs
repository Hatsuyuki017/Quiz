const record = v => v !== null && typeof v==='object' && !Array.isArray(v);
const strings = v => Array.isArray(v) && v.every(x=>typeof x==='string');
const key = k => typeof k==='string' && /^[a-z0-9-]+:[\w.-]+$/.test(k);
const count = n => Number.isSafeInteger(n) && n>=0;
const types=['true_false','single_choice','multiple_choice','fill_blank'];
function valid(data) {
  if (!record(data) || !record(data.stats) || !record(data.notes) || !record(data.daily) ||
      !Array.isArray(data.history) || data.history.length>5000) return false;
  for (const [k,s] of Object.entries(data.stats)) {
    if (!key(k)||!record(s)||!count(s.a)||!count(s.c)||s.c>s.a||!record(s.oc)||!Object.values(s.oc).every(count)) return false;
  }
  for (const [k,n] of Object.entries(data.notes)) if (!key(k)||typeof n!=='string') return false;
  for (const e of data.history) {
    if (!record(e)||!key(e.k)||e.k!==e.c+':'+e.id||!types.includes(e.ty)||!count(e.t)||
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
  return record(r)&&r.v===1&&strings(r.items)&&r.items.every(key)&&strings(r.courses)&&
    r.courses.every(id=>/^[a-z0-9-]+$/.test(id))&&count(r.index)&&r.index<r.items.length&&
    record(r.answers)&&Object.entries(r.answers).every(([k,a])=>key(k)&&record(a)&&strings(a.picks)&&
      (a.inputs===undefined||strings(a.inputs))&&[true,false,null].includes(a.ok))&&
    record(r.ranges)&&record(r.pos)&&types.includes(r.tab)&&Object.hasOwn(r.ranges,r.tab)&&
    Object.entries(r.ranges).every(([ty,p])=>types.includes(ty)&&Array.isArray(p)&&p.length===2&&p.every(count)&&p[0]<p[1]&&p[1]<=r.items.length);
}

export function practiceService({sql,box,transaction,reject}) {
  function read(uid) {
    const row=sql('SELECT * FROM practice WHERE uid=?').get(uid);
    if (!row) return {revision:0,data:null};
    return {revision:row.revision,updated:row.updated,data:box.open('practice:'+uid+':'+row.revision,row.payload)};
  }
  function write(uid,body) {
    const {revision,data}=body;
    if (body.uid!==String(uid).padStart(9,'0')) reject(403,'账号已切换');
    if (!count(revision)||!valid(data)) reject(400,'练习备份格式无效，请检查备份');
    const {stats,history,notes,daily,round}=data;
    const next=revision+1, updated=Date.now();
    const payload=box.seal('practice:'+uid+':'+next,{stats,history,notes,daily,round});
    transaction(()=>{
      const prior=sql('SELECT revision FROM practice WHERE uid=?').get(uid)?.revision || 0;
      if (revision!==prior) reject(409,'其他设备已更新，请选择保留的记录');
      sql('INSERT OR REPLACE INTO practice VALUES(?,?,?,?)').run(uid,next,payload,updated);
    });
    return {revision:next,updated};
  }
  return {read,write};
}
