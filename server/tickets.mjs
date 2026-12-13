import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
const read = file => JSON.parse(readFileSync(new URL('../banks/'+file,import.meta.url)));
const builtin = new Map(read('catalog.json').semesters.flatMap(s=>s.courses.map(c=>[c.id,read(c.bank)])));

export function ticketService({schools,sql,box,transaction,throttle,reject,missing}) {
  function describe(row) {
    return {id:row.id,state:row.state,category:row.category,created:row.created,
      ...box.open('ticket:'+row.id,row.content),
      reply:row.reply ? box.open('reply:'+row.id,row.reply) : ''};
  }
  function list(uid) {
    const own=sql('SELECT * FROM tickets WHERE uid=? ORDER BY created DESC LIMIT 100').all(uid).map(describe);
    const open=uid===1 ? sql("SELECT * FROM tickets WHERE state='pending' ORDER BY created LIMIT 100").all().map(describe):[];
    return {own,open};
  }
  function create(uid,data) {
    if (uid) throttle('tickets:'+uid,15);
    const {category,message}=data;
    if (typeof message!=='string'||!message.trim()||message.length>1000) reject(400,'请填入 1–1000 字的说明');
    const content={message:message.trim()};
    if (category==='directory') {
      const {school,department=''}=data;
      const name=s=>typeof s==='string'&&s.trim()===s&&s.length<=100&&
        !/[\x00-\x1f<>]/.test(s)&&!(s in Object.prototype);
      if (!school || !name(school) || !name(department) || (schools.has(school)&&!department)) reject(400,'请检查学校或学院全称');
      let url;
      try {url=new URL(message);} catch {}
      if (!url || !['http:','https:'].includes(url.protocol) || url.username || url.password) reject(400,'请提供学校官网资料链接');
      Object.assign(content,{title:school,question:department||'—',department});
    } else if (category==='correction' || category==='report') {
      const {bank,question}=data;
      if (typeof bank!=='string'||typeof question!=='string') missing();
      const current=builtin.get(bank) || JSON.parse(sql('SELECT payload FROM published WHERE id=?').get(bank)?.payload || 'null');
      const item=current?.questions.find(q=>q.id===question);
      if (!item) missing();
      Object.assign(content,{bank,question,title:current.course.title,stem:item.question,answer:item.answer});
    } else reject(400,'无效类别');
    const id=randomUUID();
    sql('INSERT INTO tickets(id,uid,category,content,created) VALUES(?,?,?,?,?)')
      .run(id,uid,category,box.seal('ticket:'+id,content),Date.now());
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
      return {state};
    });
    schools.refresh();
    return result;
  }
  return {list,create,decide};
}
