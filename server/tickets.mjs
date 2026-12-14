import { randomUUID, createHash } from 'node:crypto';
// Task 05: pending directory requests for one school/department are merged,
// the queue has a cap, and requests nobody handled expire after EXPIRE_MS.
export const DIRECTORY_EXPIRE_MS = 60 * 86400e3;
const dedupeKey = (...parts) => createHash('sha256').update(parts.map(p => String(p).normalize('NFKC').trim().toLowerCase()).join('\0')).digest('hex').slice(0, 32);
import { readFileSync } from 'node:fs';
const read = file => JSON.parse(readFileSync(new URL('../banks/'+file,import.meta.url)));
const builtin = new Map(read('catalog.json').semesters.flatMap(s=>s.courses.map(c=>[c.id,read(c.bank)])));

export function ticketService(context) {
  const {schools,sql,box,transaction,throttle,reject,missing,config={}}=context;
  const audit=(...args)=>context.audit?.(...args);
  const now=()=>config.clock?.() ?? Date.now();
  function expire() {
    sql("UPDATE tickets SET state='expired' WHERE category='directory' AND state='pending' AND created<?").run(now()-DIRECTORY_EXPIRE_MS);
  }
  function describe(row) {
    return {id:row.id,state:row.state,category:row.category,created:row.created,
      ...box.open('ticket:'+row.id,row.content),
      reply:row.reply ? box.open('reply:'+row.id,row.reply) : ''};
  }
  function list(uid) {
    const own=sql('SELECT * FROM tickets WHERE uid=? ORDER BY created DESC LIMIT 100').all(uid).map(describe);
    expire();
    const open=uid===1 ? sql("SELECT * FROM tickets WHERE state='pending' ORDER BY created LIMIT 100").all().map(describe):[];
    return {own,open};
  }
  function create(uid,data) {
    if (uid) throttle('tickets:'+uid,15);
    const {category,message}=data;
    if (typeof message!=='string'||!message.trim()||message.length>1000) reject(400,'请填入 1–1000 字的说明');
    const content={message:message.trim()};
    let dedupe=null;
    if (category==='directory') {
      const {school,department=''}=data;
      const name=s=>typeof s==='string'&&s.trim()===s&&s.length<=100&&
        !/[\x00-\x1f<>]/.test(s)&&!(s in Object.prototype);
      if (!school || !name(school) || !name(department) || (schools.has(school)&&!department)) reject(400,'请检查学校或学院全称');
      let url;
      try {url=new URL(message);} catch {}
      if (!url || !['http:','https:'].includes(url.protocol) || url.username || url.password) reject(400,'请提供学校官网资料链接');
      Object.assign(content,{title:school,question:department||'—',department});
      expire();
      dedupe='dir:'+dedupeKey(school,department);
      const same=sql("SELECT id FROM tickets WHERE dedupe=? AND state='pending'").get(dedupe);
      // A second request for the same pending school is recorded once; the directory itself changes only on approval.
      if (same) return {duplicate:true};
      const waiting=sql("SELECT count(*) AS n FROM tickets WHERE category='directory' AND state='pending'").get().n;
      if (waiting>=(config.directoryQueueCap||200)) reject(503,'补录申请较多，暂时无法受理。请稍后再试，或先选择“其他学校”继续使用',{'Retry-After':'3600'},{retryAfter:3600});
    } else if (category==='appeal') {
      // Task 11: the author of a taken-down public bank can ask for a review.
      const {bank}=data;
      if (!uid || typeof bank!=='string' || !/^public-[a-f0-9-]{36}$/.test(bank)) reject(400,'请选择要申诉的公开题库');
      const owner=sql('SELECT b.uid FROM publication_links l JOIN banks b ON b.id=l.bank WHERE l.public_id=?').get(bank)?.uid;
      const down=sql('SELECT reason FROM takedowns WHERE public_id=?').get(bank);
      if (owner!==uid || !down) missing();
      dedupe='appeal:'+bank;
      if (sql("SELECT 1 FROM tickets WHERE dedupe=? AND state='pending'").get(dedupe)) reject(409,'已有待处理的申诉');
      Object.assign(content,{bank,title:JSON.parse(sql('SELECT summary FROM published WHERE id=?').get(bank)?.summary || '{}').title || bank,question:down.reason || '—'});
    } else if (category==='correction' || category==='report') {
      const {bank,question}=data;
      if (typeof bank!=='string'||typeof question!=='string') missing();
      const current=builtin.get(bank) || JSON.parse(sql('SELECT payload FROM published WHERE id=?').get(bank)?.payload || 'null');
      const item=current?.questions.find(q=>q.id===question);
      if (!item) missing();
      Object.assign(content,{bank,question,title:current.course.title,stem:item.question,answer:item.answer});
    } else reject(400,'无效类别');
    const id=randomUUID();
    if (uid) context.storage?.require(uid,'ticket',Buffer.byteLength(JSON.stringify(content))*2);
    sql('INSERT INTO tickets(id,uid,category,content,created,dedupe) VALUES(?,?,?,?,?,?)')
      .run(id,uid,category,box.seal('ticket:'+id,content),now(),dedupe);
    if (category==='appeal') audit(uid,'appeal.create',data.bank);
    return {id};
  }
  function decide(uid,data) {
    if (uid!==1) reject(403,'仅限站长');
    const {id,state,reply}=data;
    if (typeof id!=='string'||!['resolved','dismissed'].includes(state)||typeof reply!=='string'||!reply.trim()||reply.length>500) reject(400,'请填写处理意见');
    const result=transaction(()=>{
      const row=sql("SELECT * FROM tickets WHERE id=? AND state='pending'").get(id);
      if (!row) reject(409,'申请已处理或不存在');
      if (row.category==='directory' && state==='resolved') {
        const {title,department}=describe(row);
        sql('INSERT OR IGNORE INTO approved_schools VALUES(?,?)').run(title,department);
      }
      sql('UPDATE tickets SET state=?,reply=? WHERE id=?').run(state,box.seal('reply:'+id,reply),id);
      if (row.category==='appeal') audit(uid,'appeal.'+state,describe(row).bank,reply.slice(0,200));
      return {state};
    });
    schools.refresh();
    return result;
  }
  return {list,create,decide};
}
