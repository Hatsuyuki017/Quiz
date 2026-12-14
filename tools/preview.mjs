// Build a self-contained, disposable preview. Only the local copy is written.
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {directory} from '../server/directory.mjs';
const at=path=>new URL('../'+path,import.meta.url);
const read=path=>readFileSync(at(path),'utf8');
const assets={directory,template:JSON.parse(read('templates/bank.template.json')),logic:JSON.parse(read('templates/quickstart.zh.json'))};
const css=path=>read(path).replace(/url\(([\w./-]+\.(woff2|png))\)/g,(_,f,ext)=>
  'url(data:'+(ext==='png'?'image/png':'font/woff2')+';base64,'+readFileSync(new URL(f,at(path))).toString('base64')+')');
const banner=`<div class="previewbar">
  <div><strong>本地预览</strong><span>演示数据仅保留到刷新前</span></div>
  <div class="segmented" aria-label="切换预览身份">
    <button type="button" data-demo-role="guest">访客注册</button>
    <button type="button" data-demo-role="student">学生主页</button>
    <button type="button" data-demo-role="owner">站长审核</button>
  </div>
</div>`;
const styles=`.previewbar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding:9px 28px;border-bottom:1px solid var(--rule);background:var(--surface-2);font-size:.84rem}
.previewbar strong{color:var(--accent-ink);letter-spacing:.08em}
.previewbar span{color:var(--ink-70);margin-left:12px;font-size:.8rem}
@media(max-width:860px){.previewbar{padding:8px 16px}.previewbar .segmented{max-width:100%}.previewbar button{padding:5px 9px;font-size:.8rem}}`;
const bridge=`
  const demo=root.preview;
  const request=demo.request;
  demo.start();
  async function init() {
    user=(await request('me')).user;
    sync={ready:()=>true,unsaved:()=>false,status:()=>tr('本页临时保存','In memory only')};
    QL.store.privateSession(demo.records[demo.role] || null);
    if(user) {
      catalog.semesters.push(privateTerm);
      await personal();
    }
    await publicList();
  }
  demo.change=async role=>{
    if (role!==demo.role) {
      demo.records[demo.role]=QL.store.exportAll().data;
      demo.role=role;
      registrationDraft=undefined;
      fullUID=false; mine=[]; queue=[]; privateTerm.courses=[];
      inbox={own:[],open:[]}; problem=''; directory=null;
      QL.quiz.round=QL.quiz.summary=ui.detail=ui.pick=null;
      catalog.banks={};catalog.courses={};catalog.pending={};
      await catalog.init(); await init();
      selectSemester(catalog.defaultSemester);
      const courses=QL.store.round()?.courses;
      if(courses?.length && courses.every(id=>privateTerm.courses.some(c=>c.id===id))) selectSemester('private',courses[0]);
      await QL.app.restorePractice();
      QL.quiz.restore();
    }
    authPage=role==='guest'?'register':'login';
    api.go('account'); QL.render();
  };
`;
function splice(source,a,b,value) {
  const start=source.indexOf(a), end=source.indexOf(b,start+a.length);
  if(start<0||end<0) throw Error('Preview hook missing: '+a);
  return source.slice(0,start)+value+source.slice(end);
}
function code(path) {
  if (path==='js/config.js') return 'window.QL_CONFIG={accountHost:true,accountOrigin:location.origin,pages:"#home"};\nwindow.demoAssets='+
    JSON.stringify(assets)+';\n'+read('tools/preview-browser.js');
  if (path==='js/sync.js') return '';
  // The single-file preview is offline: it always carries every bank.
  if (path==='js/offline.js') return read('banks/bundle.js');
  let source=read(path);
  if(path==='js/bank.js') source=source.replace("if (root.location && root.location.protocol === 'file:')","if (true)");
  if(path==='js/store.js') source=splice(source,'  var local = {','  function blank(',`  var local = {
    get:k=>mem[k] || null, set:(k,value)=>{mem[k]=value;return true;}, remove:k=>{delete mem[k];}
  };
`);
  if(path==='js/app.js') {
    source=source.replace('QL.app = { init:', 'QL.app = { restorePractice:restorePractice, init:');
    source=source.replace("root.fetch('templates/bank.template.json')","Promise.resolve({ok:true,text:()=>JSON.stringify(root.demoAssets.template,null,2)})");
    source=source.replace('QL.community.mounted(name);','QL.community.mounted(name);root.preview.mark();');
  }
  if(path==='js/views.js') {
    source=source.replace('href="templates/all-types.zh.json"','href="data:application/json;base64,'+Buffer.from(read('templates/all-types.zh.json')).toString('base64')+'"');
  }
  if(path==='js/community.js') {
    source=splice(source,'  function reset()','  function addEntries(',bridge);
    source=splice(source,'  async function init() {\n    if (!enabled)','  function selectSemester(','');
    source=splice(source,"    on('sync-now',","    on('clear-search',","    on('logout',()=>demo.change('guest'));\n");
    source=splice(source,"    if (hosted) {\n      root.addEventListener('pageshow'","  QL.views.account",`    for (const name of ['mfa','email','forgot','delete-account']) {
      on(name,()=>sheet('本地完整版','<p>请使用 start-local.command 启动数据库版，体验邮箱验证、账号安全与注销。单文件预览不接收账号密码。</p>'));
    }
  }
`);
    source=splice(source,"      const submit = $('accountSubmit')","    document.addEventListener('input',e=>",`      if (form.dataset.endpoint==='register') await request('register',registrationLook());
      await demo.change('student');
    });
`);
    source=splice(source,"    if (hosted && view==='account') {","    if ($('accountForm')","");
    source=splice(source,"    function beginReport(key)","    on('report-question',",`    function beginReport(key) {
      if(user) sheet('纠错与举报',reportForm(key));
      else toast('请先在上方切换到学生主页');
    }
`);
    source=splice(source,"  function backupNote()","  function showIdentity(view)",`  function backupNote() {
    return '预览数据只保存在本页，请在刷新前导出备份。使用 start-local.command 可体验持久保存、真实注册和登录。';
  }
`);
    source=source.replace("btn('sync-now',tr('同步 / 获取更新','Sync / fetch latest'))","''")
      .replace("tr('返回 GitHub Pages','GitHub Pages')","tr('返回题库','Home')")
      .replace("tr('练习同步','Practice sync')","tr('练习记录','Practice records')")
      .replace('练习记录自动同步到账号。','本页暂存练习记录。').replace('Practice syncs to your account.','Progress lasts until refresh.')
      .replaceAll('href="templates/bank.template.json"','href="data:application/json;base64,'+Buffer.from(read('templates/bank.template.json')).toString('base64')+'"');
  }
  return source;
}
const fontLicenses=readdirSync(at('vendor/typography/')).filter(f=>f.startsWith('LICENSE-')).sort()
  .map(f=>'vendor/typography/'+f);
const notices=['LICENSE','vendor/katex/LICENSE',...fontLicenses,'server/data/LICENSE-cn-universities','server/data/LICENSE-kaoyan','server/data/LICENSE-hipo','docs/DIRECTORY.md'].map(read).join('\n\n');
const html=read('index.html')
  .replace('<title>Quiz Ledger</title>',`<title>Quiz Ledger · 本地预览</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">`)
  .replace(/<link rel="stylesheet" href="([^"]+)">/g,(_,file)=>'<style>'+css(file)+'</style>')
  .replace('</head>',()=>'<style>'+styles+'</style></head>')
  .replace('<header class="topbar">',()=>banner+'<header class="topbar">')
  .replace(/<script src="([^"]+)"><\/script>/g,(_,file)=>'<script data-source="'+file+'">\n'+code(file).replace(/<\/script/gi,'<\\/script')+'\n</script>')
  .replace('</body>',()=>'<script type="text/plain" id="licenses">'+notices.replace(/<\/script/gi,'<\\/script')+'</script></body>');
writeFileSync(at('Quiz-Ledger-Preview.html'),html);
console.log('Quiz-Ledger-Preview.html',Buffer.byteLength(html),'bytes');
