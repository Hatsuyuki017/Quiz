import questionTypes from '../js/types.js';
import validation from '../js/validation.js';
const record = v => v !== null && typeof v==='object' && !Array.isArray(v);
const strings = v => Array.isArray(v) && v.every(x=>typeof x==='string');
const key = k => typeof k==='string' && /^[a-z0-9-]+:[\w.-]+$/.test(k);
const count = n => Number.isSafeInteger(n) && n>=0;
const types=questionTypes.ids;
// Shared with the browser's import preflight (js/validation.js), so both refuse the same data.
const valid = data => !validation.practiceProblem(data);

// Incremental practice operations (task 15). Each op has a client-made id; the
// server keeps (uid, op id) for RETAIN_MS so a resent op is applied once. Ops
// older than ACCEPT_MS are refused, so a pruned id can never count twice.
export const ACCEPT_MS = 7 * 86400e3, RETAIN_MS = 8 * 86400e3, MAX_OPS = 200;
const NOTE_LIMIT = 20000;
const opId = v => typeof v==='string' && /^[A-Za-z0-9_-]{8,64}$/.test(v);
const day = v => typeof v==='string' && /^\d{4}-\d\d-\d\d$/.test(v);
export const CONFLICT_MARK = '\n\n— 另一设备的笔记 / Note from another device —\n';

function applyOp(data, op, reject, base = Infinity) {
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
    // Composed before a whole-record replacement (import, clear) that another page confirmed:
    // a late position must not bring the replaced round back (third acceptance round, 13).
    if (count(data.replacedRev) && base<data.replacedRev) return 'stale';
    if (count(data.round?.at) && data.round.at>op.t) return 'stale';
    // A position sent before the round was finished must not bring it back when it
    // arrives late. The finish time is kept as a tombstone next to the round.
    if (count(data.roundEnded) && data.roundEnded>=op.t && op.round) return 'stale';
    if (op.round) data.round={...op.round,at:op.t};
    else { data.round=null; data.roundEnded=Math.max(count(data.roundEnded)?data.roundEnded:0,op.t); }
    return 'applied';
  }
  if (op.type==='clear-history') { data.history=[]; return 'applied'; }
  if (op.type==='rank-pending') {
    // Ranking answers still waiting for the scoring service, kept with the account so a
    // closed tab or another device can deliver them later. Each page sends its own rounds
    // and the rounds it finished; they are merged per round, never replacing the whole list,
    // so two devices cannot erase each other's answers (third acceptance round, R14).
    if (!Array.isArray(op.list) || (op.drop!==undefined && !Array.isArray(op.drop))) reject(400,'待计分记录格式无效');
    const merged=mergePending(data.rankPending,op.list,op.drop);
    if (merged===null) reject(400,'待计分记录格式无效');
    if (merged.length) data.rankPending=merged; else delete data.rankPending;
    return 'applied';
  }
  reject(400,'未知的练习操作');
}

// Per-round merge of unconfirmed ranking answers: entries are keyed by their nonce, a page's
// entry replaces the stored one for the same round, finished rounds are removed. null = invalid.
export function mergePending(prior,list,drop=[]) {
  const nonce=/^[A-Za-z0-9_-]{8,64}$/;
  if (!Array.isArray(list) || !Array.isArray(drop) || drop.length>50 || !drop.every(n=>typeof n==='string' && nonce.test(n))) return null;
  const byRound=new Map((Array.isArray(prior)?prior:[]).filter(x=>x && typeof x.n==='string').map(x=>[x.n,x]));
  for (const x of list) { if (!x || typeof x.n!=='string' || !nonce.test(x.n)) return null; byRound.set(x.n,x); }
  for (const n of drop) byRound.delete(n);
  const merged=[...byRound.values()].slice(-20);
  return validation.practiceProblem({stats:{},history:[],notes:{},daily:{},round:null,rankPending:merged}) ? null : merged;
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
    transaction(()=>{
      const prior=sql('SELECT revision FROM '+table+' WHERE uid=?').get(uid)?.revision || 0;
      if (revision!==prior) reject(409,'其他设备已更新，请选择保留的记录');
      // The projection may keep server-side state the page never sends (see practiceService).
      const payload=box.seal(table+':'+uid+':'+next,project(data,()=>read(uid).data,updated,next));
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
  const {read,write}=privateDocument(context,'practice',(data,previous,at,revision)=>{
    if (!valid(data)) context.reject(400,'练习备份格式无效，请检查备份');
    const {stats,history,notes,daily,round,rankPending,rankDone}=data;
    const kept={stats,history,notes,daily,round};
    const prior=previous();
    // A full save merges unconfirmed ranking answers like the op does: another device's
    // entries stay until that round is reported finished.
    const pending=mergePending(prior?.rankPending,Array.isArray(rankPending)?rankPending:[],Array.isArray(rankDone)?rankDone:[]);
    if (pending===null) context.reject(400,'待计分记录格式无效');
    if (pending.length) kept.rankPending=pending;
    // A full save (import, clear everything) keeps the server's record of when the last
    // round ended, and ends the round itself when it sends none, so a position sent earlier
    // that arrives late cannot bring a finished round back (second acceptance round, 15).
    const before=prior?.roundEnded;
    const ended=Math.max(count(before)?before:0, round===null && prior?.round ? at : 0);
    if (ended) kept.roundEnded=ended;
    kept.replacedRev=revision;     // ops composed on an older base cannot move the round afterwards
    return kept;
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
        results[op.id]=applyOp(current,op,reject,body.revision);
        remember.run(uid,op.id,at);
        changed=true;
      }
      sql('DELETE FROM practice_ops WHERE uid=? AND created<?').run(uid,at-RETAIN_MS);
      if (!changed) return {revision:prior,updated:row ? sql('SELECT updated FROM practice WHERE uid=?').get(uid).updated : 0,results,merged:body.revision!==prior};
      if (!valid(current)) reject(400,'练习备份格式无效，请检查备份');
      const next=prior+1;
      const {stats,history,notes,daily,round,roundEnded,rankPending,replacedRev}=current;
      const kept={stats,history,notes,daily,round};
      if (count(roundEnded)) kept.roundEnded=roundEnded;
      if (count(replacedRev)) kept.replacedRev=replacedRev;
      if (Array.isArray(rankPending) && rankPending.length) kept.rankPending=rankPending;
      const sealed=box.seal('practice:'+uid+':'+next,kept);
      storage?.require(uid,'practice',sealed.length,sql('SELECT length(CAST(payload AS BLOB)) AS n FROM practice WHERE uid=?').get(uid)?.n || 0);
      sql('INSERT OR REPLACE INTO practice VALUES(?,?,?,?)').run(uid,next,sealed,at);
      return {revision:next,updated:at,results,merged:body.revision!==prior};
    });
  }
  // replacedRev is bookkeeping for late ops; pages, exports and tests never see it.
  function visible(uid) {
    const doc=read(uid);
    if (!doc.data || !('replacedRev' in doc.data)) return doc;
    const {replacedRev,...data}=doc.data;
    return {...doc,data};
  }
  return {read:visible,write,ops};
}

export function templateService(context) {
  return privateDocument(context,'question_templates',data=>{
    try { return validation.questionTemplates(data); }
    catch (error) { context.reject(400,error.message); }
  });
}
