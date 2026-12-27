(async function () {
  'use strict';
  const status=document.querySelector('#status');
  async function post(action,body) {
    const res=await fetch('/api/sso/'+action,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body),cache:'no-store',credentials:'same-origin',redirect:'error'});
    if (!res.ok) throw Error();
    return res.json();
  }
  function failed() {
    status.textContent='无法确认登录，请返回重试。 / Could not verify sign-in. Go back and try again.';
  }
  if (location.pathname==='/api/sso/authorize') {
    const button=document.querySelector('button');
    if (!button) return;
    document.querySelector('#who').textContent=decodeURIComponent(button.dataset.user);
    button.onclick=async ()=>{
      button.disabled=true;
      const state=new URL(location.href).searchParams.get('state');
      try { location.replace((await post('grant',{state,uid:button.dataset.uid})).url); }
      catch { failed(); }
    };
    return;
  }
  const args=new URLSearchParams(location.hash.slice(1));
  history.replaceState(null,'',location.pathname);
  try {
    const {workspace}=await post('exchange',{state:args.get('state'),code:args.get('code')});
    let hash='#account';
    try {
      const previous=sessionStorage.getItem('ql-return:'+workspace);
      if (previous?.startsWith('#')) hash=previous;
      sessionStorage.removeItem('ql-return:'+workspace);
      const channel=new BroadcastChannel('ql-auth');
      channel.postMessage('changed'); channel.close();
    } catch {}
    location.replace(workspace+hash);
  } catch { failed(); }
})();
