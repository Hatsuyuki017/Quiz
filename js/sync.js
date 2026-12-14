/* Each encrypted account document has its own revision and write queue. */
(function (QL) {
  'use strict';
  QL.cloudPractice = function (request, uid, toast, tr) {
    let stopped=false;
    const practice={path:'practice',snapshot() {
      const {stats,history,notes,daily,round}=QL.store.exportAll().data;
      return {stats,history,notes,daily,round};
    }};
    const templates={path:'question-templates',snapshot:()=>QL.store.pref('questionTemplates',[])};
    const documents=[practice,templates];
    function ready() { return documents.every(d=>d.revision!==undefined); }
    function unsaved() { return documents.some(d=>d.dirty || d.sending); }
    function status() {
      if (!ready()) return tr('尚未读完云端数据，请重试','Some cloud data is unavailable. Retry to load it.');
      return practice.failure || templates.failure || (unsaved() ? tr('同步中…','Syncing…') : tr('已同步','Synced'));
    }
    function paint() {
      const el=document.getElementById('practiceStatus');
      if (el) el.textContent=status();
    }
    async function drain(doc) {
      while (doc.dirty && !doc.failure && !stopped) {
        doc.dirty=false;
        try {
          const response=await request(doc.path,{uid,revision:doc.revision,data:doc.snapshot()});
          doc.revision=response.revision;
        } catch(e) {
          if (stopped) return;
          doc.dirty=true;
          doc.failure=(doc===templates ? tr('题目模板 · ','Question templates · ') : '')+e.message;
          toast(doc.failure+tr(' · 请到个人主页处理',' · Open My account'),true);
        }
      }
    }
    function send(doc) {
      if (!doc.sending && doc.dirty && !doc.failure && doc.revision!==undefined) {
        doc.sending=Promise.resolve().then(()=>drain(doc)).finally(()=>{doc.sending=null;paint();});
      }
      return doc.sending;
    }
    async function flush() {
      await Promise.all(documents.map(send));
      return !unsaved();
    }
    function changed(key) {
      if (stopped) return;
      const doc=key==='questionTemplates' ? templates : practice;
      if (doc.revision===undefined && !doc.dirty) toast(status(),true);
      doc.dirty=true;
      paint();
      send(doc);
    }
    async function start() {
      QL.store.privateSession(null,changed);
      const results=await Promise.allSettled(documents.map(d=>request(d.path)));
      if (stopped) return;
      // If one read fails the other document stays available for edits.
      results.forEach((r,i)=>{if (r.status==='fulfilled') documents[i].revision=r.value.revision;});
      QL.store.privateSession(results[0].value?.data,changed,results[1].value?.data);
      const failure=results.find(r=>r.status==='rejected');
      if (failure) throw failure.reason;
    }
    async function retry(ask) {
      await Promise.all(documents.map(d=>d.sending));
      const latest=await Promise.all(documents.map(d=>request(d.path)));
      let reload=false;
      for (const [i,doc] of documents.entries()) {
        if (doc.revision!==latest[i].revision) {
          // Reload only after flushing edits to the other document.
          if (!doc.dirty && !doc.sending) { reload=true; continue; }
          const prompt=doc===templates ?
            tr('云端模板有更新。确定用本页全部模板覆盖云端？取消后可先导出模板。','Replace newer cloud templates with this page’s templates? Cancel to export first.') :
            tr('云端有新进度。确定用本页全部记录覆盖云端？取消后可先导出备份，刷新读取云端。','Overwrite newer cloud progress with this page? Cancel to export first, then reload.');
          if (!await ask(prompt)) return;
          doc.revision=latest[i].revision;
        }
        doc.failure='';
      }
      if (await flush()) {
        if (reload) location.reload();
        else toast(tr('已同步','Synced'));
      }
    }
    window.addEventListener('online',()=>{
      for (const doc of documents) if (doc.failure) {doc.failure='';send(doc);}
    });
    window.addEventListener('beforeunload',event=>{
      if (!stopped && unsaved()) { event.preventDefault();event.returnValue=''; }
    });
    return {start,flush,retry,unsaved,status,ready,stop(){stopped=true;QL.store.privateSession(null);}};
  };
})(window.QL);
