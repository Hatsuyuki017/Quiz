/* Account-scoped, encrypted on the server. Only one outstanding snapshot per page. */
(function (QL) {
  'use strict';
  QL.cloudPractice = function (request, uid, toast, tr) {
    let rev, dirty=false, sending=null, blocked=false, failure='', ready=false, stopped=false;
    function status() {
      if (!ready) return tr('尚未读取云端进度，请刷新重试','Cloud data unavailable. Reload to retry.');
      return failure || (dirty||sending ? tr('同步中…','Syncing…') : tr('已同步','Synced'));
    }
    function paint() {
      const el=document.getElementById('practiceStatus');
      if (el) el.textContent=status();
    }
    function snapshot() {
      const {stats,history,notes,daily,round}=QL.store.exportAll().data;
      return {stats,history,notes,daily,round};
    }
    async function drain() {
      while (dirty && !blocked && !stopped) {
        dirty=false;
        try {
          const response=await request('practice',{uid,revision:rev,data:snapshot()});
          rev=response.revision;
          failure='';
        } catch(e) {
          if (stopped) return;
          blocked=true;
          dirty=true;
          failure=e.message;
          toast(failure+tr(' · 请到个人主页处理',' · Open My account'),true);
        }
      }
    }
    async function flush() {
      if (!ready || blocked) return false;
      if (!sending && dirty) {
        sending=Promise.resolve().then(drain).finally(()=>{sending=null; paint();});
      }
      await sending;
      return !blocked;
    }
    function changed() {
      if (stopped) return;
      if (!ready && !dirty) toast(status(),true);
      dirty=true; paint();
      if (ready && !blocked) flush();
    }
    async function start() {
      QL.store.privateSession(null,changed);
      const latest=await request('practice');
      rev=latest.revision;
      QL.store.privateSession(latest.data,changed);
      ready=true;
    }
    function unsaved() {return !!(dirty||sending);}
    async function retry(ask) {
      if (!ready) { location.reload(); return; }
      await sending;
      const latest=await request('practice');
      if (latest.revision!==rev) {
        if (!unsaved()) {location.reload(); return;}
        if (!await ask(tr('云端有新进度。确定用本页全部记录覆盖云端？取消后可先导出备份，刷新读取云端。','Overwrite newer cloud progress with this page? Cancel to export first, then reload.'))) return;
        rev=latest.revision;
      }
      blocked=false; failure='';
      if (await flush()) toast(tr('已同步','Synced'));
    }
    window.addEventListener('online',()=>{if (ready && blocked) {blocked=false;flush();}});
    window.addEventListener('beforeunload',event=>{
      if (!stopped && unsaved()) { event.preventDefault();event.returnValue=''; }
    });
    return {start,flush,retry,unsaved,status,ready:()=>ready,stop:()=>{stopped=true;}};
  };
})(window.QL);
