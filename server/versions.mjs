import { randomUUID } from 'node:crypto';
import validation from '../js/validation.js';

export function versionsService(context,describe,original) {
  const {sql,box,missing,reject,transaction,readProfile,classify}=context;
  function record(row,number,note) {
    sql('INSERT INTO bank_versions VALUES(?,?,?,?,?)').run(row.id,number,row.payload,
      box.seal('change:'+row.id+':'+number,note),row.created);
  }
  function current(id) {
    const v=sql('SELECT number,note FROM bank_versions WHERE bank=? ORDER BY number DESC LIMIT 1').get(id);
    return v ? {version:v.number,change:box.open('change:'+id+':'+v.number,v.note)} : {version:1,change:''};
  }
  function history(id,uid,number) {
    // Item 08: private history is the author's; the owner sees it only while a submission is pending.
    const bank=sql("SELECT uid,created FROM banks WHERE id=? AND (uid=? OR (?=1 AND status='pending'))").get(id,uid,uid);
    if (!bank) missing();
    if (number) {
      const item=sql('SELECT payload FROM bank_versions WHERE bank=? AND number=?').get(id,number);
      if (item) return original({...bank,id,payload:item.payload});
      if (number!==1) missing();
      return original(sql('SELECT * FROM banks WHERE id=?').get(id));
    }
    const rows=sql('SELECT number,note,created FROM bank_versions WHERE bank=? ORDER BY number DESC').all(id);
    return rows.length ? rows.map(r=>({...r,note:box.open('change:'+id+':'+r.number,r.note)})) :
      [{number:1,note:'',created:bank.created}];
  }
  function publicHistory(id,number) {
    if (number) {
      const v=sql('SELECT payload FROM public_versions WHERE public_id=? AND number=?').get(id,number);
      if (!v && number!==1) missing();
      const row=v || sql('SELECT payload FROM published WHERE id=?').get(id);
      if (!row) missing();
      return JSON.parse(row.payload);
    }
    const rows=sql('SELECT number,note,created FROM public_versions WHERE public_id=? ORDER BY number DESC').all(id);
    if (rows.length) return rows;
    const old=sql('SELECT created FROM published WHERE id=?').get(id);
    if (!old) missing();
    return [{number:1,note:'',created:old.created}];
  }
  function revise(id,uid,body) {
    const {bank,note,base}=body;
    if (typeof note!=='string'||!note.trim()||note.length>300) reject(400,'请填写 1–300 字的更新说明');
    if (Buffer.byteLength(JSON.stringify(bank || null))>validation.limit) reject(413,'题库不得大于 2 MiB');
    const offering=classify(bank?.course);
    let clean;
    try { clean=validation.publishable(bank,offering.school); } catch(e) { reject(400,e.message); }
    return transaction(()=>{
      const row=sql('SELECT * FROM banks WHERE id=? AND uid=?').get(id,uid);
      if (!row) missing();
      const {version}=current(id);
      if (base!==version || row.status==='pending') reject(409,'待审中或版本已变动，请撤稿或刷新');
      if (version>=30) reject(409,'已达 30 版上限');
      const previous=original(row);
      if (previous.id!==bank.id) reject(400,'更新须保留原文件中的题库 id');
      const summary=box.open('summary:'+uid+':'+id,row.summary);
      if (summary.school && summary.term &&
          (summary.school!==offering.school || summary.title!==offering.title || summary.term!==offering.term))
        reject(400,'学校、课程名称或开设学期不同，请另存为新题库');
      const types=new Map(previous.questions.map(q=>[q.id,q.type]));
      for (const q of bank.questions) {
        if (types.has(q.id) && types.get(q.id)!==q.type) reject(400,'更改题型时请使用新的题号');
      }
      const scope=uid+':'+id;
      const payload=box.seal('bank:'+scope,bank);
      // Item 06: the new version adds its own payload (and the first archived copy once).
      context.storage?.require(uid,'bank',Buffer.byteLength(payload)*2+(version===1?Buffer.byteLength(row.payload):0),Buffer.byteLength(row.payload));
      if (version===1) record(row,1,'');
      record({id,payload,created:Date.now()},version+1,note.trim());
      sql("UPDATE banks SET summary=?,payload=?,status='private',feedback=NULL,submitted=NULL WHERE id=?")
        .run(box.seal('summary:'+scope,describe(clean)),payload,id);
      return {version:version+1};
    });
  }
  // Invoked within the owner's approval transaction. Public version numbers have no gaps for private drafts.
  function byline(row) {
    if (row.status!=='pending'||!sql('SELECT signed FROM submission_options WHERE bank=?').get(row.id)?.signed) return '';
    return readProfile(sql('SELECT * FROM users WHERE uid=?').get(row.uid)).username;
  }
  function tag(row) {
    if (row.status!=='pending') return '';
    const entry=sql('SELECT school FROM school_tags WHERE bank=?').get(row.id);
    return entry ? box.open('tag:'+row.id,entry.school) : '';
  }
  function publish(row) {
    const bank=validation.publishable(original(row),tag(row));
    const link=sql('SELECT public_id FROM publication_links WHERE bank=?').get(row.id);
    bank.id=link?.public_id || 'public-'+randomUUID();
    const number=sql('SELECT coalesce(max(number),0)+1 AS n FROM public_versions WHERE public_id=?').get(bank.id).n;
    const payload=JSON.stringify(bank), now=Date.now();
    const summary={...describe(bank),version:number};
    sql('INSERT INTO published VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET summary=excluded.summary,payload=excluded.payload,created=excluded.created')
      .run(bank.id,JSON.stringify(summary),payload,now);
    const credit=byline(row);
    sql('DELETE FROM credits WHERE public_id=?').run(bank.id);
    if (credit) sql('INSERT INTO credits VALUES(?,?,?)').run(bank.id,row.uid,credit);
    if (!link) sql('INSERT INTO publication_links VALUES(?,?)').run(row.id,bank.id);
    sql('INSERT INTO public_versions VALUES(?,?,?,?,?)').run(bank.id,number,payload,current(row.id).change,now);
  }
  return {tag,byline,current,history,publicHistory,revise,publish};
}
