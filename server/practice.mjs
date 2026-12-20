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

// The identity of a practice round: its start time and, from the third round on, its own id.
export function sameRound(a,b) {
  return !!a && !!b && typeof a==='object' && typeof b==='object' && count(a.started) && a.started===b.started &&
    (typeof a.rid!=='string' || typeof b.rid!=='string' || a.rid===b.rid);
}
// Personal practice only: the ranking state is replaced by the import mark.
function personalOnly(round) {
  const rk={off:true,imported:true,res:{}};
  if (count(round.started)) rk.s=round.started;
  if (typeof round.rid==='string') rk.r=round.rid;
  return {...round,rk};
}
export function trustedRound(round,prior) {
  if (!round || typeof round!=='object') return round ?? null;
  if (sameRound(round,prior)) return keepMarks(round,prior);
  return round.rk?.off && round.rk?.imported ? round : personalOnly(round);
}
// A round once out of the rankings (left them, or imported) stays out, whatever a page sends later.
function keepMarks(round,prior) {
  const was=prior?.rk;
  if (!was || !(was.off || was.imported)) return round;
  return {...round,rk:{...(round.rk && typeof round.rk==='object'?round.rk:{}),off:true,...(was.imported?{imported:true}:{}),res:round.rk?.res || was.res || {}}};
}

// Merge two snapshots of the SAME active round (sixth acceptance round, active).
// Per-question answers and ranking state (confirmed results and queued pending answers) are
// union-merged so concurrent devices answering different questions never overwrite each other;
// navigation position and unanswered drafts follow the newer timestamp separately.
function mergeActiveRk(incoming, existing, rankAcked) {
  const e = record(existing) ? existing : null;
  const i = record(incoming) ? incoming : null;
  if (!e && !i) return undefined;
  const off = !!(e?.off || i?.off || e?.imported || i?.imported);
  const imported = !!(e?.imported || i?.imported);
  const res = {...(record(e?.res) ? e.res : {})};
  for (const [k, v] of Object.entries(record(i?.res) ? i.res : {})) {
    if (finalResult(v) || !res[k]) res[k] = v;
  }
  if (off) {
    const out = {off: true, res};
    if (imported) out.imported = true;
    for (const f of ['s', 'r']) {
      if (e && e[f] !== undefined) out[f] = e[f];
      else if (i && i[f] !== undefined) out[f] = i[f];
    }
    return out;
  }
  const n = (typeof e?.n === 'string' && e.n) || (typeof i?.n === 'string' && i.n) || undefined;
  const id = e?.id || i?.id || null;
  const out = {...(i || {}), ...(e || {}), id, res};
  if (n !== undefined) out.n = n;
  for (const f of ['pv', 's', 'r']) {
    if (e && e[f] !== undefined) out[f] = e[f];
    else if (i && i[f] !== undefined) out[f] = i[f];
  }
  if (e?.closed || i?.closed) out.closed = true;
  if (id) delete out.it;
  else if (Array.isArray(e?.it) && e.it.length) out.it = e.it.slice();
  else if (Array.isArray(i?.it) && i.it.length) out.it = i.it.slice();
  const acked = new Set(Array.isArray(rankAcked) ? rankAcked : []);
  const q = {...(record(e?.q) ? e.q : {})};
  const fp = {...(record(e?.fp) ? e.fp : {})};
  for (const [k, v] of Object.entries(record(i?.q) ? i.q : {})) {
    if (finalResult(res[k])) continue;
    if (!(k in q)) q[k] = v;
    if (record(i?.fp) && typeof i.fp[k] === 'string' && !fp[k]) fp[k] = i.fp[k];
  }
  for (const k of Object.keys(q)) {
    if (finalResult(res[k]) || (n && acked.has(n + ' ' + k))) {
      delete q[k];
      delete fp[k];
    }
  }
  out.q = q;
  if (Object.keys(fp).length) out.fp = fp; else delete out.fp;
  if (id) delete out.err;
  return out;
}

function mergeActiveRound(incoming, existing, opTime, rankAcked) {
  const newer = !count(existing.at) || opTime >= existing.at;
  const base = newer ? incoming : existing;
  const answers = {...(record(existing.answers) ? existing.answers : {})};
  for (const [k, v] of Object.entries(record(incoming.answers) ? incoming.answers : {})) {
    const prev = answers[k];
    if (!prev || (prev.ok === null && !prev.versionChanged && (v.ok !== null || v.versionChanged))) {
      answers[k] = v;
    }
  }
  const merged = {...base, answers, at: Math.max(count(existing.at) ? existing.at : 0, opTime)};
  if (record(base.drafts)) {
    const drafts = {...base.drafts};
    for (const k of Object.keys(answers)) delete drafts[k];
    merged.drafts = drafts;
  }
  if (record(base.dm)) {
    const dm = {...base.dm};
    for (const k of Object.keys(answers)) delete dm[k];
    merged.dm = dm;
  }
  if (merged.reviewing === true && record(merged.drafts) && Object.keys(merged.drafts).length) delete merged.reviewing;
  const rk = mergeActiveRk(incoming.rk, existing.rk, rankAcked);
  if (rk !== undefined) merged.rk = rk;
  return {round: merged, newer};
}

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
    // Conflict rule: for the same active round, per-question answers and ranking state are merged
    // while navigation position follows the newer timestamp. Different rounds keep latest position.
    if (op.round!==null && !record(op.round)) reject(400,'轮次格式无效');
    // Composed before a whole-record replacement (import, clear) that another page confirmed:
    // a late position must not bring the replaced round back (third acceptance round, 13).
    if (count(data.replacedRev) && base<data.replacedRev) return 'stale';
    if (op.round && sameRound(op.round,data.round)) {
      const {round,newer}=mergeActiveRound(op.round,data.round,op.t,data.rankAcked);
      data.round=round;
      return newer ? 'applied' : 'merged';
    }
    if (count(data.round?.at) && data.round.at>op.t) return 'stale';
    // A position sent before the round was finished must not bring it back when it
    // arrives late. The finish time is kept as a tombstone next to the round.
    if (count(data.roundEnded) && data.roundEnded>=op.t && op.round) return 'stale';
    if (op.round) data.round={...op.round,at:op.t};
    else { data.round=null; data.roundEnded=Math.max(count(data.roundEnded)?data.roundEnded:0,op.t); }
    return 'applied';
  }
  if (op.type==='clear-history') { data.history=[]; return 'applied'; }
  if (op.type==='unscored') {
    // An answer kept as written, ungraded, because it was written for an earlier version of
    // the question (fourth acceptance round, 16). Kept apart from notes and their size limit.
    const e=op.entry;
    if (!record(e) || !count(e.t) || !key(e.k) || typeof e.ua!=='string' || e.ua.length>4000) reject(400,'旧版作答格式无效');
    const list=Array.isArray(data.unscored)?data.unscored:[];
    data.unscored=[{t:e.t,k:e.k,ua:e.ua},...list].slice(0,200);
    return 'applied';
  }
  if (op.type==='rank-pending') {
    // Ranking answers still waiting for the scoring service, kept with the account so a
    // closed tab or another device can deliver them later. Each page sends its own rounds and
    // the answers it has had confirmed (ack, "nonce key"); they are merged per round and per
    // question, never replacing the whole list, so two devices answering the same round cannot
    // erase each other's answers and a confirmed answer does not come back (fourth round, R14).
    if (!Array.isArray(op.list) || (op.drop!==undefined && !Array.isArray(op.drop)) || (op.ack!==undefined && !Array.isArray(op.ack))) reject(400,'待计分记录格式无效');
    const merged=mergePending(data.rankPending,op.list,op.drop,op.ack,data.rankAcked);
    if (merged===null) reject(400,'待计分记录格式无效');
    keepPending(data,merged);
    // Over capacity: nothing is dropped silently. The rounds already kept stay, the new ones
    // are not taken, and the page is told so it does not promise they are saved.
    return merged.full ? 'full' : 'applied';
  }
  reject(400,'未知的练习操作');
}

export function keepPending(data,merged) {
  if (merged.list.length) data.rankPending=merged.list; else delete data.rankPending;
  if (merged.acked.length) data.rankAcked=merged.acked; else delete data.rankAcked;
}
const ACKED_KEEP=500;
const finalResult=r=>!!r && typeof r==='object' && r.s!=='pending';
// Merge of unconfirmed ranking answers per round (nonce) and per question. A page's answers
// are added to the stored round; a question a page reports as resolved (res) or confirmed
// (ack "nonce key") leaves the list, and confirmed ones are remembered (rankAcked) so an older
// list cannot bring them back. drop removes whole rounds (pages from the third round). Returns
// {list, acked, full} or null when invalid. full: over capacity, new rounds were not taken.
export function mergePending(prior,list,drop=[],ack=[],acked=[]) {
  const nonce=/^[A-Za-z0-9_-]{8,64}$/, ackPattern=/^([A-Za-z0-9_-]{8,64}) (\S{3,200})$/;
  if (!Array.isArray(list) || !Array.isArray(drop || []) || (drop || []).length>50 || !(drop || []).every(n=>typeof n==='string' && nonce.test(n))) return null;
  if (!Array.isArray(ack || []) || (ack || []).length>ACKED_KEEP || !(ack || []).every(a=>typeof a==='string' && ackPattern.test(a))) return null;
  for (const x of list) if (!x || typeof x !== 'object' || typeof x.n!=='string' || !nonce.test(x.n) || !x.q || typeof x.q!=='object' || Array.isArray(x.q) ||
      (x.it !== undefined && !(Array.isArray(x.it) && x.it.length > 0 && x.it.length <= 5000 && x.it.every(key) && new Set(x.it).size === x.it.length))) return null;
  const done=new Set(Array.isArray(acked)?acked:[]);
  for (const a of ack || []) done.add(a);
  const copy=x=>({...x,q:{...(x.q||{})},res:{...(x.res||{})},...(x.fp?{fp:{...x.fp}}:{}),...(!x.id && Array.isArray(x.it) && x.it.length ? {it:x.it.slice()} : {})});
  const merge=(rounds,x)=>{
    const cur=rounds.get(x.n);
    if (!cur) { rounds.set(x.n,copy(x)); return; }
    if (!cur.id && x.id) { cur.id=x.id; delete cur.it; }
    if (!cur.id && !cur.it && Array.isArray(x.it) && x.it.length) cur.it=x.it.slice();
    for (const f of ['pv','s','r']) if (cur[f]===undefined && x[f]!==undefined) cur[f]=x[f];
    if (x.closed) cur.closed=true;
    for (const [k,v] of Object.entries(x.res||{})) if (finalResult(v) || !cur.res[k]) cur.res[k]=v;
    for (const [k,v] of Object.entries(x.q)) if (!finalResult(cur.res[k])) { cur.q[k]=v; if (x.fp?.[k]) (cur.fp ||= {})[k]=x.fp[k]; }
  };
  const settle=rounds=>{
    for (const n of drop || []) rounds.delete(n);
    for (const [n,x] of rounds) {
      for (const k of Object.keys(x.q)) if (done.has(n+' '+k) || finalResult(x.res[k])) { delete x.q[k]; if (x.fp) delete x.fp[k]; }
      if (!Object.keys(x.q).length) rounds.delete(n);
    }
    return [...rounds.values()];
  };
  const start=()=>new Map((Array.isArray(prior)?prior:[]).filter(x=>x && typeof x.n==='string').map(x=>[x.n,copy(x)]));
  const fits=l=>!validation.practiceProblem({stats:{},history:[],notes:{},daily:{},round:null,rankPending:l});
  const all=start();
  for (const x of list) merge(all,x);
  const acknowledged=[...done].slice(-ACKED_KEEP);
  let merged=settle(all);
  if (fits(merged)) return {list:merged,acked:acknowledged,full:false};
  // Too many unconfirmed rounds for the account copy: keep what is stored, update rounds it
  // already holds, and leave new rounds with the page (which warns the learner).
  const kept=start();
  for (const x of list) if (kept.has(x.n)) merge(kept,x);
  merged=settle(kept);
  if (!fits(merged)) return null;
  return {list:merged,acked:acknowledged,full:true};
}

// Independent revisions keep template edits out of routine answer writes.
// Table names are module constants, never supplied by a request.
function privateDocument({sql,box,transaction,reject,storage},table,project) {
  function read(uid) {
    const row=sql('SELECT * FROM '+table+' WHERE uid=?').get(uid);
    if (!row) return {revision:0,data:null};
    return {revision:row.revision,updated:row.updated,data:box.open(table+':'+uid+':'+row.revision,row.payload)};
  }
  // within: already inside a transaction (an import saving practice and templates together).
  function write(uid,body,within=false) {
    const {revision,data}=body;
    if (body.uid!==String(uid).padStart(9,'0')) reject(403,'账号已切换');
    if (!count(revision)) reject(400,'版本号无效');
    const next=revision+1, updated=Date.now();
    (within?fn=>fn():transaction)(()=>{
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

// templates: the template document (templateService), so an import can save both at once.
export function practiceService(context,templates=null) {
  const {sql,box,transaction,reject,config={},storage}=context;
  const now=()=>config.clock?.() ?? Date.now();
  let rankFull=false;
  const {read,write}=privateDocument(context,'practice',(data,previous,at,revision)=>{
    if (!valid(data)) context.reject(400,'练习备份格式无效，请检查备份');
    const {stats,history,notes,daily,rankPending,rankDone,rankAck,unscored}=data;
    const prior=previous();
    // A whole-record write (an import, clear everything, keeping this device's copy) carries a
    // round the server cannot vouch for unless it is the round the account already holds. Any
    // other round is personal practice only, whatever the page says, so an older page that
    // drops the import mark (or a backup it restored) cannot have it scored (fourth round, R11).
    const round=trustedRound(data.round,prior?.round);
    const kept={stats,history,notes,daily,round};
    if (Array.isArray(unscored) && unscored.length) kept.unscored=unscored;
    // A full save merges unconfirmed ranking answers like the op does: another device's
    // entries stay until that round is reported finished.
    const pending=mergePending(prior?.rankPending,Array.isArray(rankPending)?rankPending:[],Array.isArray(rankDone)?rankDone:[],Array.isArray(rankAck)?rankAck:[],prior?.rankAcked);
    if (pending===null) context.reject(400,'待计分记录格式无效');
    keepPending(kept,pending);
    rankFull=pending.full;
    // A full save (import, clear everything) keeps the server's record of when the last
    // round ended, and ends the round itself when it sends none, so a position sent earlier
    // that arrives late cannot bring a finished round back (second acceptance round, 15).
    const before=prior?.roundEnded;
    const ended=Math.max(count(before)?before:0, round===null && prior?.round ? at : 0);
    if (ended) kept.roundEnded=ended;
    kept.replacedRev=revision;     // ops composed on an older base cannot move the round afterwards
    kept.roundChecked=true;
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
        // Each op is judged by the revision the page had when it made the op, not by the
        // revision of the request that finally carries it (fourth acceptance round, 13).
        results[op.id]=applyOp(current,op,reject,count(op.base)?Math.min(op.base,body.revision):body.revision);
        remember.run(uid,op.id,at);
        changed=true;
      }
      const replaced=count(current.replacedRev) && (body.revision<current.replacedRev || body.ops.some(op=>count(op.base) && op.base<current.replacedRev));
      sql('DELETE FROM practice_ops WHERE uid=? AND created<?').run(uid,at-RETAIN_MS);
      if (!changed) return {revision:prior,updated:row ? sql('SELECT updated FROM practice WHERE uid=?').get(uid).updated : 0,results,merged:body.revision!==prior,...(replaced?{replaced:true}:{})};
      if (!valid(current)) reject(400,'练习备份格式无效，请检查备份');
      const next=prior+1;
      const {stats,history,notes,daily,round,roundEnded,rankPending,rankAcked,replacedRev,unscored}=current;
      const kept={stats,history,notes,daily,round};
      if (count(roundEnded)) kept.roundEnded=roundEnded;
      if (count(replacedRev)) kept.replacedRev=replacedRev;
      if (Array.isArray(rankPending) && rankPending.length) kept.rankPending=rankPending;
      if (Array.isArray(rankAcked) && rankAcked.length) kept.rankAcked=rankAcked;
      if (Array.isArray(unscored) && unscored.length) kept.unscored=unscored;
      kept.roundChecked=true;
      const sealed=box.seal('practice:'+uid+':'+next,kept);
      storage?.require(uid,'practice',sealed.length,sql('SELECT length(CAST(payload AS BLOB)) AS n FROM practice WHERE uid=?').get(uid)?.n || 0);
      sql('INSERT OR REPLACE INTO practice VALUES(?,?,?,?)').run(uid,next,sealed,at);
      return {revision:next,updated:at,results,merged:body.revision!==prior,...(replaced?{replaced:true}:{})};
    });
  }
  // Legacy rounds stored before this release (e.g. a guest backup imported on 923b714) lack
  // roundChecked. A round that matches an existing server ranking_rounds row keeps continuing
  // normally (user-rollout); any round whose origin cannot be verified is marked personal-only
  // so upgrading a real database never scores pre-existing imported drafts (fifth round, guest-rollout).
  function verifiedRoundId(uid,round) {
    const rk=round && typeof round==='object' ? round.rk : null;
    if (!rk || typeof rk!=='object') return null;
    if (typeof rk.id==='string') {
      const hit=sql('SELECT id FROM ranking_rounds WHERE uid=? AND id=?').get(uid,rk.id);
      if (hit) return hit.id;
    }
    if (typeof rk.n==='string') {
      const hit=sql('SELECT id FROM ranking_rounds WHERE uid=? AND nonce=?').get(uid,rk.n);
      if (hit) return hit.id;
    }
    return null;
  }
  function checkLegacyRow(uid,row,persist=true) {
    const data=box.open('practice:'+uid+':'+row.revision,row.payload);
    if (!data || typeof data!=='object' || data.roundChecked) return {revision:row.revision,updated:row.updated,data};
    let round=data.round;
    if (round && typeof round==='object' && !round.rk?.off) {
      const rid=verifiedRoundId(uid,round);
      if (rid) {
        if (persist && count(round.started)) {
          sql('INSERT INTO ranking_practice VALUES(?,?,?,?) ON CONFLICT DO NOTHING')
            .run(uid,round.started,typeof round.rid==='string' ? round.rid : '',rid);
        }
      } else {
        round=personalOnly(round);
      }
    }
    const next={...data,round,roundChecked:true};
    if (persist) {
      const sealed=box.seal('practice:'+uid+':'+row.revision,next);
      sql('UPDATE practice SET payload=? WHERE uid=? AND revision=?').run(sealed,uid,row.revision);
    }
    return {revision:row.revision,updated:row.updated,data:next};
  }
  function checkLegacy() {
    if (config.writesPaused) return;
    transaction(()=>{
      const mark=sql("SELECT value FROM metadata WHERE key='legacy_rounds_checked'").get()?.value;
      const since=mark!==undefined && /^\d+$/.test(mark) ? Number(mark) : null;
      const rows=since===null
        ? sql('SELECT uid,revision,payload,updated FROM practice').all()
        : sql('SELECT uid,revision,payload,updated FROM practice WHERE updated>=?').all(since);
      let top=since || 0;
      for (const row of rows) {
        checkLegacyRow(row.uid,row,true);
        if (row.updated>top) top=row.updated;
      }
      sql("INSERT INTO metadata VALUES('legacy_rounds_checked',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(top));
    });
  }
  // replacedRev, rankAcked and roundChecked are server bookkeeping; pages, exports and tests never see them.
  function visible(uid) {
    const row=sql('SELECT * FROM practice WHERE uid=?').get(uid);
    if (!row) return {revision:0,data:null};
    const doc=checkLegacyRow(uid,row,!config.writesPaused);
    if (!doc.data || !('replacedRev' in doc.data || 'rankAcked' in doc.data || 'roundChecked' in doc.data)) return doc;
    const {replacedRev,rankAcked,roundChecked,...data}=doc.data;
    return {...doc,data,...(count(replacedRev)?{replacedRev}:{})};
  }
  // An import that brings question templates saves them in the same transaction as its practice
  // records: both are kept or neither (fourth acceptance round, refuse-template). A refusal of the
  // templates half says so (part: 'templates').
  function save(uid,body) {
    rankFull=false;
    let saved;
    if (body.templates===undefined || !templates) saved=write(uid,body);
    else {
      const t=body.templates;
      if (!record(t) || !count(t.revision)) reject(400,'题目模板格式无效',{},{part:'templates'});
      try { validation.questionTemplates(t.data); }
      catch (error) { reject(400,'题目模板 · '+error.message,{},{part:'templates'}); }
      saved=transaction(()=>{
        const kept=write(uid,body,true);
        const tsaved=templates.write(uid,{uid:body.uid,revision:t.revision,data:t.data},true);
        return {...kept,templatesRevision:tsaved.revision};
      });
    }
    return rankFull ? {...saved,rankFull:true} : saved;
  }
  return {read:visible,write:save,ops,checkLegacy};
}

export function templateService(context) {
  return privateDocument(context,'question_templates',data=>{
    try { return validation.questionTemplates(data); }
    catch (error) { context.reject(400,error.message); }
  });
}
