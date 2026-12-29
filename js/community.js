/* Optional account service. Static Pages can only read approved public banks. */
(function (root) {
  'use strict';
  const QL = root.QL, h = QL.esc, ui = QL.ui, catalog = QL.catalog;
  const cfg = root.QL_CONFIG || {}, origin = cfg.accountOrigin;
  const hosted = !!cfg.accountHost && origin === location.origin;
  let enabled = hosted;
  if (!hosted && origin && location.protocol !== 'file:') {
    try { enabled = new URL(origin).protocol === 'https:' && new URL(origin).origin === origin; }
    catch { enabled = false; }
  }
  const $ = id => document.getElementById(id);
  const tr = (zh,en) => QL.lang === 'zh' ? zh : en;
  const btn = (act, label, arg = '', style = '') =>
    `<button type="button" class="btn ${style}" data-act="${act}" data-arg="${h(arg)}">${label}</button>`;
  const panel = (title, body, note = '') =>
    `<section class="panel"><div class="panel__head"><h3 class="panel__title">${title}</h3>${note}</div>${body}</section>`;
  const privateTerm = {id:'private', label:{zh:'私有题库', en:'Private banks'}, courses:[]};
  let api, user, mine = [], queue = [], directory, identity, problem = '', offline = false;
  let sync;
  let inbox={own:[],open:[]};
  let authChannel, avatarChannel, registrationDraft, deadline, fullUID = false;

  let checking=false, unavailableSession=false, retryTimer, refreshing=false, leaving=false;
  const returnKey=()=> 'ql-return:'+(QL.omni?'/omni/':'/');
  function rememberRoute(hash=location.hash) {
    if (!hash || /^#\/?(account|activate)(\/|$)/.test(hash) || hash.length>2048) return;
    try { root.sessionStorage.setItem(returnKey(),hash); } catch {}
  }
  function afterLogin() {
    try {
      const previous=root.sessionStorage.getItem(returnKey());
      root.sessionStorage.removeItem(returnKey());
      if (previous?.startsWith('#') && !root.sessionStorage.getItem('ql-issue')) return previous;
    } catch {}
    return '#account';
  }
  function reset() {
    leave('#account');
  }
  function leave(hash) {
    if (leaving) return;
    leaving=true;
    clearTimeout(retryTimer);
    if (user) {
      rememberRoute();
      // A dirty editor may cancel beforeunload. Keep its contents in memory
      // behind a modal until this same UID has been authenticated again.
      if (root.HTMLDialogElement) {
        const previous=location.hash;
        const lock=document.createElement('dialog');
        lock.className='identity-lock';
        lock.setAttribute('aria-labelledby','sessionLockTitle');
        lock.innerHTML='<h3 id="sessionLockTitle">'+tr('登录状态已变更','Session changed')+'</h3><p role="status">'+
          tr('如有未保存的编辑，请在另一标签页登录原账户，然后返回这里继续。重新加载会丢弃未保存的编辑。','To keep unsaved edits, sign in to the original account in another tab, then resume here. Reloading discards unsaved edits.')+
          '</p><button type="button" class="btn btn--solid">'+tr('继续编辑','Resume')+'</button> <button type="button" class="btn">'+tr('重新加载','Reload')+'</button>';
        lock.oncancel=e=>e.preventDefault();
        const [resume,reload]=lock.querySelectorAll('button');
        resume.onclick=async()=>{
          resume.disabled=true;
          try {
            const session=await request('me');
            if (session.user?.uid!==user.uid) throw Error();
            root.history.replaceState(null,'',previous || location.pathname+location.search);
            leaving=false;
            lock.close();
            lock.remove();
            scheduleCheck(session);
            root.dispatchEvent(new Event('online'));
          } catch {
            lock.querySelector('p').textContent=tr('未能确认原账户，请在另一标签页登录后重试。','Could not verify the original account. Sign in in another tab and retry.');
          } finally { resume.disabled=false; }
        };
        reload.onclick=()=>location.reload();
        document.body.append(lock);
        lock.showModal();
      }
    }
    if (root.history) root.history.replaceState(null,'',hash);
    else location.replace(hash);
    location.reload();
  }
  async function request(path, data, raw = false) {
    if (leaving && path!=='me') throw Error(tr('登录状态已变更','Session changed'));
    const open = path.startsWith('public');
    if (!enabled || (!open && !hosted)) throw Error(tr('账号服务尚未连接','Account service not connected'));
    // Public reads revalidate with the server's ETag; private data is never cached.
    const options = {credentials:open ? 'omit' : 'same-origin', cache:open ? 'no-cache' : 'no-store', redirect:'error'};
    if (data !== undefined) Object.assign(options, {
      method:'POST',headers:{'Content-Type':'application/json'},body:raw ? data : JSON.stringify(data)
    });
    if (!open && user) options.headers={...options.headers,'X-Quiz-Uid':user.uid};
    if (!user && ['register','activate','login','login/confirm'].includes(path))
      options.headers['X-Quiz-Uid']='signed-out';
    const controller = new AbortController();
    const timeout = setTimeout(()=>controller.abort(),open ? 5500 : 20000);
    try {
      const endpoint = open && !hosted && cfg.publicOrigin ? cfg.publicOrigin : origin;
      const response = await fetch(endpoint + '/api/' + path, {...options,signal:controller.signal});
      const value = await response.json().catch(()=>({}));
      if (path==='me' && response.ok && !Object.hasOwn(value,'user'))
        throw Error(tr('暂时无法检查登录状态','Unable to check sign-in status'));
      if (response.status === 401 && user) reset();
      if (!user && response.status===409 && value.sessionChanged) refreshIdentity(true);
      if (!response.ok) {
        // Keep what the sync layer and forms need to choose a recovery path.
        const wait = Number(value.retryAfter || response.headers.get('retry-after')) || 0;
        const error = Error(QL.serviceError(value.error) || (response.status === 429 && wait ? tr('请求过多，请 '+wait+' 秒后重试','Too many requests. Retry in '+wait+' s') : 'HTTP ' + response.status));
        error.status = response.status;
        error.retryAfter = wait;
        error.requestId = response.headers.get('x-request-id') || '';
        error.details = value;
        if ((path==='login'||path==='login/confirm') && response.status===403 && value.mfaRequired===true) error.mfaRequired=true;
        throw error;
      }
      return value;
    } finally { clearTimeout(timeout); }
  }
  function addEntries(term, list, kind) {
    const kept = term.courses.filter(c=>c.remote !== kind);
    const ids = new Set(list.map(x=>x.id));
    for (const c of term.courses) {
      if (c.remote === kind && !ids.has(c.id)) {
        delete catalog.courses[c.id];
        delete catalog.banks[c.id];
        ui.selected = ui.selected.filter(id=>id !== c.id);
      }
    }
    term.courses = kept;
    for (const row of list) {
      if (!(new RegExp('^'+kind+'-[a-f0-9-]{36}$')).test(row.id)) continue;
      const entry = {...row, semester:term.id, slot:kept.length % 5 + 1, remote:kind};
      const old=catalog.courses[row.id];
      if (old && old.version!==entry.version && !QL.quiz.round?.courses.includes(entry.id)) delete catalog.banks[entry.id];
      catalog.courses[row.id] = entry;
      kept.push(entry);
    }
  }
  async function publicList() {
    if (!enabled) return;
    try {
      // Item 18: read the list page by page (bounded) and merge, so a long list never drops courses.
      const all = [];
      let cursor = '';
      for (let page = 0; page < 50; page++) {
        const data = await request('public?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
        // A server from before paging answers with the whole array.
        if (Array.isArray(data)) { all.push(...data); break; }
        all.push(...data.items);
        if (!data.next) break;
        cursor = data.next;
      }
      addEntries(catalog.semester(catalog.defaultSemester), all, 'public');
      offline = false;
    } catch { offline = true; }
  }
  async function personal() {
    if (!user) return;
    usage=null;
    [mine,queue,inbox] = await Promise.all([request('banks'),user.owner ? request('owner/queue') : [],request('tickets')]);
    addEntries(privateTerm,mine,'private');
  }
  async function init() {
    if (!enabled) return;
    if (hosted) {
      if ('BroadcastChannel' in root) {
        authChannel = new BroadcastChannel('ql-auth');
        authChannel.onmessage = ()=>refreshIdentity(true);
        avatarChannel = new BroadcastChannel('ql-avatar');
        avatarChannel.onmessage = refreshIdentity;
      }
      try {
        checking=true;
        const session = await request('me');
        user = session.user;
        if (user) {
          sync=QL.cloudPractice(request,user.uid,api.toast,tr);
          scheduleCheck(session);
          catalog.semesters.push(privateTerm);
          const checks=await Promise.allSettled([personal(),sync.start()]);
          const failed=checks.find(r=>r.status==='rejected');
          if (failed) {
            problem=failed.reason.message;
            scheduleCheck(null);
          }
          const round=QL.store.round();
          if (round?.courses?.length && round.courses.every(id=>privateTerm.courses.some(c=>c.id===id))) {
            QL.store.setPref('semester','private');
            QL.store.setPref('selected',round.courses);
          }
        }
      } catch (e) {
        unavailableSession=!user;
        problem=unavailableSession?tr('暂时无法验证会话，联网后将自动重试。','Cannot check your session. Retrying when online.'):e.message;
        scheduleCheck(null);
      } finally { checking=false; }
    }
    // A slow public feed must not hold up an ordinary built-in practice round.
    const stored = QL.store.pref('selected',[]), selected = Array.isArray(stored) ? stored : [];
    const round = QL.store.round();
    const needsFeed = selected.concat(round?.courses || []).some(id=>String(id).startsWith('public-'));
    const feed = publicList();
    if (needsFeed) await feed;
    else feed.then(()=>{
      if (!QL.app.isReady()) return;
      if (['home','history'].includes(api.route())) QL.render(true);
      else api.meter(); // Keep the current answer or form intact while the catalog arrives.
    });
  }
  function selectSemester(id, chosen) {
    const term = catalog.semester(id);
    if (!term) return;
    resetSearch();
    if (chosen) QL.bankFilter?.reset(id);
    ui.semester = id;
    ui.selected = chosen ? [chosen] : term.courses.filter(c=>!c.remote).slice(0,1).map(c=>c.id);
    ui.defaultChoice = !chosen && ui.selected.length===1;
    ui.wcourse = ui.scourse = ui.hcourse = ui.stype = 'all';
    ui.setup = {scope:'all',types:null,units:{},difficulty:null,tags:null,order:'seq',limit:0};
    QL.store.setPref('semester',id);
    QL.store.setPref('selected',ui.selected);
    QL.store.setPref('setup',ui.setup);
  }

  function tabs() {
    const priv = ui.semester === 'private';
    return `<div class="segmented"><button type="button" data-act="space" data-arg="public" aria-pressed="${!priv}">${tr('公共题库','Public')}</button>
      <button type="button" data-act="space" data-arg="private" aria-pressed="${priv}">${tr('私有题库','Private')}</button></div>`;
  }
  const periods={spring:['春季学期','Spring'],summer:['夏季学期','Summer'],autumn:['秋季学期','Autumn'],
    winter:['冬季学期','Winter'],s1:['第一学期','Semester 1'],s2:['第二学期','Semester 2'],s3:['第三学期','Semester 3']};
  function termLabel(term, expanded=false) {
    if (!QL.validation.validTerm(term)) return tr('学期待补充','Term unspecified');
    const [year,period]=term.split('-');
    const full=year+' '+tr(...periods[period]);
    if (!/^s[123]$/.test(period)) return full;
    const code=year.slice(-2)+period.toUpperCase();
    return expanded ? code+' · '+full : code;
  }
  // A filter key only. Never store the group label in the school directory or bank.
  const generalGroup=':general';
  const generalLabels=['通用题库','General banks'];
  function schoolLabel(school) {
    if (school===generalGroup) return tr(...generalLabels);
    return catalog.schoolLabels?.[school]?.[QL.lang] || school;
  }
  function courseInfo(c) {
    const local=!c.remote && catalog.banks[c.id]?.course;
    if ((c.scope || local?.scope)==='general')
      return {school:generalGroup,term:String(c.year || local?.year || '')};
    return {school:c.school || local?.institution || '', term:c.term || local?.term || ''};
  }
  function offeringLine(c) {
    const {school,term}=courseInfo(c);
    if (school===generalGroup)
      return `<span class="offering"><span>${schoolLabel(school)}</span>${term ? '<span>'+h(term)+'</span>' : ''}</span>`;
    return `<span class="offering"><span>${h(schoolLabel(school) || tr('学校待补充','School unspecified'))}</span><span title="${h(termLabel(term,true))}">${h(termLabel(term))}</span></span>`;
  }
  function courseLabel(c) {
    const {school,term}=courseInfo(c);
    return [schoolLabel(school),c.title,school===generalGroup ? term : termLabel(term,true)].filter(Boolean).join(' · ');
  }
  const norm=s=>String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g,'');
  const schoolNames=school=>school===generalGroup ? generalLabels : [school,...Object.values(catalog.schoolLabels?.[school] || {})];
  function titleOptions(courses) {
    const names=new Map();
    for (const c of courses) {
      if (!c.title) continue;
      if (!names.has(c.title)) names.set(c.title,new Set());
      if (c.code && c.code!==c.title) names.get(c.title).add(c.code);
    }
    return [...names].sort(([a],[b])=>a.localeCompare(b,QL.lang))
      .map(([name,codes])=>'<option value="'+h(name)+'">'+h([...codes].join(' · '))+'</option>').join('');
  }
  const search={school:'',schoolId:'',course:'',term:''};
  function resetSearch() { search.school=search.schoolId=search.course=search.term=''; }
  function syncSearchChoices() {
    const courses=catalog.semester(ui.semester).courses;
    const query=norm(search.school);
    const school=query && courses.map(c=>courseInfo(c).school).find(s=>schoolNames(s).some(n=>norm(n)===query)) || '';
    const scoped=school ? courses.filter(c=>courseInfo(c).school===school) : courses;
    if (school!==search.schoolId) {
      search.term='';
      search.schoolId=school;
      // Drop a selected title from the previous school, but keep a free-text search.
      if (school && courses.some(c=>c.title===search.course) && !scoped.some(c=>c.title===search.course)) {
        $('courseSearch').value=search.course='';
      }
    }
    $('courseNames').innerHTML=titleOptions(scoped);
    const select=$('termSearch');
    const general=school===generalGroup;
    const terms=school ? [...new Set(scoped.map(c=>courseInfo(c).term||'unknown'))] : [];
    $('termFilter').hidden=select.disabled=!school || (general && terms.every(t=>t==='unknown'));
    $('termFilterLabel').textContent=general ? tr('考试年份','Exam year') : tr('开设学期','Term offered');
    const order=key=>key==='unknown'?0:general?Number(key):Number(key.slice(0,4))*10+Object.keys(periods).indexOf(key.slice(5));
    terms.sort((a,b)=>order(b)-order(a));
    if (!terms.includes(search.term)) search.term='';
    const label=v=>general ? (v==='unknown'?tr('未标年份','Year unspecified'):v) : termLabel(v,true);
    select.innerHTML='<option value="">'+(general ? tr('全部年份','All years') : tr('全部学期','All terms'))+'</option>'+
      terms.map(v=>'<option value="'+h(v)+'"'+(v===search.term?' selected':'')+'>'+h(label(v))+'</option>').join('');
  }
  function searchBar() {
    const entries=catalog.semester(ui.semester).courses.map(courseInfo);
    const schools=[...new Set(entries.map(e=>e.school).filter(Boolean))].sort((a,b)=>a.localeCompare(b,QL.lang));
    return `<div class="bank-search">
      <label>${schools.includes(generalGroup)?tr('学校或通用题库','School or general banks'):tr('学校','School')}<input type="search" id="schoolSearch" list="courseSchools" autocomplete="off" value="${h(search.school)}" placeholder="${tr('全部题库','All banks')}"></label>
      <datalist id="courseSchools">${schools.map(s=>'<option value="'+h(schoolLabel(s))+'">'+(s===generalGroup?'':h(s))+'</option>').join('')}</datalist>
      <label>${schools.includes(generalGroup)?tr('课程或题库名称','Course or bank name'):tr('课程名称','Course name')}<input type="search" id="courseSearch" list="courseNames" autocomplete="off" value="${h(search.course)}" placeholder="${tr('选择课程或输入名称、简称、代码','Select a course or type a name or code')}"></label>
      <datalist id="courseNames"></datalist>
      <label id="termFilter" hidden><span id="termFilterLabel"></span><select id="termSearch" disabled></select></label>
      <div class="row search-actions">
      <span class="num" role="status" id="matchCount"></span>
      ${btn('clear-search',tr('重置','Reset'),'','btn--sm btn--ghost')}</div>
      </div><p class="account-note" id="matchHint" hidden><span id="matchMessage"></span>
      <button type="button" class="linkbtn" data-act="clear-hidden" id="clearHidden" hidden>${tr('取消选择隐藏课程','Deselect hidden courses')}</button></p>`;
  }
  function matchesSearch(c) {
    if (QL.bankFilter) return QL.bankFilter.matches(c);
    if (!c) return false;
    const {school,term}=courseInfo(c);
    const matchesSchool=search.schoolId ? school===search.schoolId : schoolNames(school).some(name=>norm(name).includes(norm(search.school)));
    return matchesSchool && norm(c.code+' '+c.title+(school===generalGroup?' '+term:'')).includes(norm(search.course))
      && (!search.term || search.term===(term||'unknown'));
  }
  function applySearch() {
    if (!$('matchCount')) return;
    let count=0;
    const hidden=[];
    const cards=document.querySelectorAll('[data-act="toggle-course"]');
    for (const card of cards) {
      const c=catalog.courses[card.dataset.arg];
      const show=matchesSearch(c);
      (card.closest('.published-course') || card).hidden=!show;
      if (show) count++;
      else if (ui.selected.includes(c.id)) hidden.push(c.code || c.title);
    }
    $('matchCount').textContent=count+' / '+cards.length;
    const hint=$('matchHint');
    hint.hidden=!!count&&!hidden.length;
    $('clearHidden').hidden=!hidden.length;
    const names=hidden.slice(0,3).join('、')+(hidden.length>3?' …':'');
    $('matchMessage').textContent=(count?'':tr('没有匹配的课程，请调整筛选条件。','No matching courses. Try a different filter. '))+
      (hidden.length ? tr(names+' 已隐藏，仍在本轮选择中。',names+' hidden but still selected. ') : '');
  }
  function unavailable(id) {
    return (offline && id.startsWith('public-')) || (!!problem && id.startsWith('private-'));
  }
  function homeNotice() {
    if (user && !sync.ready()) return '<div class="banner"><p>'+h(sync.status())+'</p>'+btn('sync-now',tr('重试','Retry'))+'</div>';
    if (ui.semester === 'private' && !mine.length) return '';
    if (ui.semester === 'private') return `<div class="banner"><p>${tr('点选题库加载题目。练习记录自动同步到账号。','Select a bank to load it. Practice syncs to your account.')}</p><a class="btn" href="#account">${tr('管理与上传','Manage & upload')}</a></div>`;
    if (offline) return `<div class="banner"><p>${tr('暂时无法获取新投稿，内置题库仍可使用。','Community banks unavailable. Built-in banks are ready.')}</p>${btn('refresh-banks',tr('重试','Retry'))}</div>`;
    return '';
  }
  function loadHint(c) {
    return c.count + tr(' 题 · 点选加载',' questions · Select to load');
  }
  async function load(entry) {
    const path = entry.remote === 'public' ? 'public/' : 'banks/';
    const raw = await request(path + entry.id);
    return QL.validation.publishable(raw,entry.school);
  }
  function accountLink(issue) {
    if (hosted || !enabled) return '#account';
    const query=issue ? '?issue='+encodeURIComponent(issue) : '';
    return origin+'/'+query+'#account';
  }
  const loginLink = () => `<a class="btn btn--solid" href="${h(accountLink())}">${tr('登录 / 注册','Sign in / Register')}</a>`;
  function templateLink() {
    return `<a class="btn template-link" href="templates/bank.template.json" download="bank.template.json">${tr('下载 JSON 题库模板','Download JSON template')}</a>`;
  }
  function uploadPanel(showTemplate=true) {
    const title = enabled ? tr('上传 JSON 题库','Upload a JSON bank') : tr('校验 JSON 题库','Check a JSON bank');
    const guide = '<a class="btn" href="https://github.com/Hatsuyuki017/Quiz/blob/hatsuyuki-backend/docs/CONTRIBUTING.md" target="_blank" rel="noopener noreferrer">'+tr('GitHub 投稿指南','GitHub contribution guide')+'</a>';
    return panel(title,`
      <p class="account-note">${!enabled ? tr('文件只在当前浏览器中校验，不会上传。公开投稿请按下方步骤在 GitHub 提交合并请求，请勿提交私人资料。','Files are checked in this browser only. To contribute a public bank, follow the steps below to open a GitHub pull request. Omit personal information.') :
      user ? tr('先保存到私有题库。只有你和项目拥有者可查看，投稿需另行确认。','Saving is private to you and the owner. Submission is a separate step.') :
      tr('可直接在浏览器中校验文件。登录后可保存到私有题库，再选择是否投稿。','Check a file locally. Sign in to save a private bank and optionally submit it.')}</p>
      <div class="row upload-row"><label class="account-field"><span>${tr('题库文件','Bank file')}</span><input id="bankFile" type="file" required accept=".json,application/json"></label></div>
      <p class="account-note">${tr('支持 Quizzz 原题库。请选择主文件 .json，已收录的配图会自动匹配。','Quizzz banks are supported. Select the main JSON file to reuse matching built-in figures.')}</p>
      ${user?'<div id="offeringEditor" hidden></div>':''}
      <p class="account-note" id="bankResult" role="status">${tr('UTF-8 编码，最大 2 MiB，最多 3,000 题。','UTF-8 · 2 MiB · up to 3,000 questions.')}</p>
      <div class="row upload-row">${user ? '<button class="btn btn--solid" type="button" data-act="save-bank" id="saveBank" disabled>'+tr('保存到私有题库','Save privately')+'</button>' : enabled ? loginLink() : guide}</div>`,showTemplate?templateLink():'');
  }
  // Keep the visible mark in sync with native form validation, including conditional fields.
  function markRequired(container) {
    for (const wrap of container.querySelectorAll('.account-field')) {
      const required=wrap.querySelector('[required]');
      const mark=wrap.querySelector('.required-star');
      if (!required) mark?.remove();
      else if (!mark) {
        const star=document.createElement('sup');
        star.setAttribute('aria-hidden','true');
        star.className='required-star';
        star.textContent='*';
        wrap.appendChild(star);
      }
    }
  }
  function field(name,label,type,more='') {
    return `<label class="account-field"><span>${label}</span><input type="${type}" name="${name}" ${more}></label>`;
  }
  function setPasswordVisible(input,visible) {
    const button=input.nextElementSibling;
    input.type=visible?'text':'password';
    button.title=visible?tr('隐藏密码','Hide password'):tr('显示密码','Show password');
    button.setAttribute('aria-label',button.title);
  }
  let passwordId=0;
  function preparePasswords(container) {
    // Keep the original input and its validation. The toggle is outside its label.
    for (const input of container.querySelectorAll('label.account-field > input:is([name="password"],[name="next"])[type="password"]')) {
      const label=input.parentElement, field=document.createElement('div'), control=document.createElement('div');
      field.className='account-field';
      control.className='password-control';
      input.id ||= 'password-'+(++passwordId);
      input.setAttribute('spellcheck','false');
      input.setAttribute('autocapitalize','none');
      input.setAttribute('autocorrect','off');
      label.replaceWith(field);
      label.classList.remove('account-field');
      label.setAttribute('for',input.id);
      control.innerHTML=`<button type="button" class="password-toggle" data-act="toggle-password" aria-controls="${input.id}">
        <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>
          <path class="eye-slash" d="M3 3l18 18"/>
        </svg></button>`;
      control.prepend(input);
      field.append(label,control);
      setPasswordVisible(input,false);
      control.lastElementChild.addEventListener('pointerdown',e=>{
        if (document.activeElement===input) e.preventDefault();
      });
    }
  }
  function picker(name,label) {
    const isSchool=name==='school';
    const region=isSchool?`<select id="schoolRegion" aria-label="${tr('国家或地区','Country or region')}" disabled><option>${tr('全部国家和地区','All countries and regions')}</option></select>`:'';
    const hint=isSchool?tr('校名或缩写','Name or abbreviation'):tr('搜索','Filter');
    return `<div class="account-field${isSchool?' school-choice':''}"><label for="${name}Choice">${label}</label>
      <div class="chooser">${region}<input type="search" placeholder="${hint}" aria-label="${tr('搜索','Filter ')+label}" autocomplete="off" data-filter="${name}" disabled>
      <select id="${name}Choice" name="${name}" required disabled><option value="">${tr('读取目录中…','Loading…')}</option></select></div></div>`;
  }
  const otpField = () => field('otp',tr('站长动态码或备用码','Owner authenticator or recovery code'),'text','required autocomplete="one-time-code" autocapitalize="none" spellcheck="false" maxlength="24"');
  const passwordHint = () => tr('8–128 个字符，至少包含一个英文字母和一个数字，可使用空格和常见标点符号。','Use 8–128 characters with at least one letter (A–Z or a–z) and one digit (0–9). Spaces and punctuation are allowed.');
  function newPasswordField(label,name='password') {
    const hint=passwordHint();
    // Let the pattern check the whole pasted value rather than silently clipping it.
    return '<div class="password-entry">'+field(name,label,'password',
      'required minlength="8" autocomplete="new-password" pattern="'+QL.validation.passwordPattern+
      '" aria-describedby="passwordHint" title="'+h(hint)+'"')+
      '<p class="account-note" id="passwordHint">'+hint+'</p></div>';
  }
  const passwordField = () => field('password',tr('当前密码','Current password'),'password','required autocomplete="current-password"');
  function form(name,body,submit,style='btn--solid') {
    return `<form class="stack feature-form" data-task="${name}" method="post">${body}
      <div class="row"><button class="btn ${style}" type="submit">${submit}</button><span class="account-error" role="alert"></span></div></form>`;
  }
  function sheet(title,body) {
    $('sheetTitle').textContent=title;
    $('sheetBody').innerHTML=body;
    preparePasswords($('sheetBody'));
    markRequired($('sheetBody'));
    if (!$('sheet').open) $('sheet').showModal();
  }
  function reportLink(q) {
    if (q.bank.startsWith('private-') || !enabled) return '';
    return btn('report-question',tr('纠错 / 举报','Report issue'),q.key,'btn--sm btn--ghost');
  }
  function reportForm(key) {
    return form('report',`<input type="hidden" name="key" value="${h(key)}">
      <p class="account-note">${h(key)}</p><label class="account-field"><span>${tr('类型','Type')}</span><select name="category" required>
      <option value="correction">${tr('题目纠错','Correction')}</option><option value="report">${tr('内容举报','Report')}</option></select></label>
      <label class="account-field"><span>${tr('说明问题并附上依据，请勿填写个人信息','Describe the issue and evidence without personal information')}</span>
      <textarea name="message" required maxlength="1000"></textarea></label>`,tr('提交给站长','Submit to owner'));
  }
  let usage=null;
  function storageLine() {
    if (!usage) { request('account/storage').then(u=>{usage=u; QL.render(true);}).catch(()=>{}); return ''; }
    const mb=n=>(n/1048576).toFixed(1);
    const full=usage.total>=usage.quota*0.9;
    return '<p class="account-note'+(full?' account-error':'')+'">'+tr('已用存储 ','Storage used ')+mb(usage.total)+' / '+mb(usage.quota)+' MiB'+
      (full?tr('。空间将满：请先导出备份，再删除旧版本或不用的私有题库；练习进度另有预留空间。','. Almost full: export a backup, then delete old versions or unused banks. Progress has its own reserve.'):'')+'</p>';
  }
  function ticketsPanel() {
    function row(ticket,review) {
      const title=ticket.category==='directory'?tr('目录补充','Directory'):ticket.category==='correction'?tr('纠错','Correction'):ticket.category==='appeal'?tr('下架申诉','Appeal'):tr('举报','Report');
      const state={pending:tr('待处理','Open'),resolved:tr('已处理','Resolved'),dismissed:tr('未采纳','Declined'),expired:tr('已过期，可重新申请','Expired, you may ask again')}[ticket.state];
      return `<article class="account-bank"><div class="row"><span class="tag">${title}</span>
        <strong>${h(ticket.title)} · ${h(ticket.question)}</strong><span class="account-note">${state}</span>
        ${review?btn('review-ticket',tr('查看与处理','Review'),ticket.id):''}</div>
        <p>${h(ticket.message)}</p>${ticket.reply?'<p class="account-note">'+h(ticket.reply)+'</p>':''}</article>`;
    }
    return (user.owner && inbox.open.length?panel(tr('待处理反馈','Open feedback'),inbox.open.map(t=>row(t,true)).join('')):'')+
      (inbox.own.length?panel(tr('我的反馈','My feedback'),inbox.own.map(t=>row(t,false)).join('')):'');
  }
  function requestLink() {
    return btn('missing-school',tr('学校或院系缺失？申请补充','Request a missing school or department'),'','btn--ghost');
  }
  function accountTools() {
    return panel(tr('账户与安全','Account & security'),
      identity.tools(user)+'<div class="row">'+
        (user.owner?btn('mfa',user.mfa?tr('管理双重验证','Manage 2FA'):tr('开启双重验证','Enable 2FA'),'','btn--solid'):btn('delete-account',tr('注销账号','Delete account'),'','btn--danger'))+'</div>');
  }
  function registrationLook() {
    return registrationDraft || {avatar:QL.validation.defaultAvatar,avatarFavorites:[]};
  }
  function registrationPreview() {
    const {avatar,avatarFavorites}=registrationLook();
    const {names,catalogue,series,badge}=QL.avatars;
    const count=avatarFavorites.length;
    return '<span class="portrait">'+badge(avatar)+'</span><span>'+h(names[avatar.id])+
      '<small>'+h(series[catalogue[avatar.id].group])+(count?' · '+tr('收藏 '+count,count+' saved'):'')+'</small></span>'+
      btn('choose-avatar',tr('挑选头像','Choose avatar'),'','btn--sm');
  }
  function studyFields() {
    return '<div class="account-fields">'+picker('school',tr('学校','University'))+
      picker('department',tr('学院 / 院系','Department'))+picker('major',tr('专业','Major'))+
      picker('grade',tr('年级（入学年份）','Entry year'))+'</div>';
  }

  const foldStudy = text => text.normalize('NFKD').toLowerCase().replace(/\p{M}/gu,'')
    .replace(/&/g,'and').replace(/[^\p{L}\p{N}]/gu,'');
  const studyNames = new Map();
  let indexedSchools, schoolIndex, regionLabels;
  function studyName(value) {
    if (!studyNames.has(value)) {
      const [zh,short=''] = directory.aliases?.[value] || [];
      const keys=[value,zh,short,...short.split(' ')].filter(Boolean).map(foldStudy);
      studyNames.set(value,{zh,keys});
    }
    return studyNames.get(value);
  }
  function optionLabel(value) {
    const {zh}=studyName(value);
    return zh ? tr(zh+' · '+value,value+' · '+zh) : value;
  }
  function prepareSchoolIndex() {
    if(indexedSchools!==directory.schools || schoolIndex?.length!==directory.schools.length) {
      indexedSchools=directory.schools;
      studyNames.clear();
      const codes=new Set((directory.schoolRegions||[]).filter(Boolean));
      const regions=locale=>typeof Intl.DisplayNames==='function'?new Intl.DisplayNames([locale],{type:'region'}):null;
      const zh=regions('zh-Hans'), en=regions('en');
      regionLabels=new Map([...codes].map(code=>[code,[zh?.of(code)||code,en?.of(code)||code]]));
      schoolIndex=directory.schools.map((value,i)=>{
        const code=directory.schoolRegions?.[i]||'';
        const labels=regionLabels.get(code)||[];
        return {value,code,keys:studyName(value).keys,regionKeys:labels.map(foldStudy),priority:code && directory.departments[value]?1:0};
      });
    }
  }
  function prepareRegions(form) {
    const region=form.querySelector('#schoolRegion');
    prepareSchoolIndex();
    const label=code=>regionLabels.get(code)[QL.lang==='zh'?0:1];
    const sorted=[...regionLabels.keys()].sort((a,b)=>label(a).localeCompare(label(b),QL.lang));
    region.innerHTML='<option value="">'+tr('全部国家和地区','All countries and regions')+'</option>'+
      '<option value="local">'+tr('国内及补充院校','Domestic and added schools')+'</option>'+
      sorted.map(code=>'<option value="'+h(code)+'">'+h(label(code))+' · '+h(code)+'</option>').join('');
    region.disabled=false;
  }
  function schoolOptions(form,select,needle,old) {
    const country=form.querySelector('#schoolRegion').value;
    const hits=[];
    for(const item of schoolIndex) {
      const {value,keys,code,regionKeys,priority}=item;
      if(country && (code||'local')!==country) continue;
      let rank=0;
      if(needle) {
        if(keys.includes(needle)) rank=5;
        else if(keys.some(s=>s.startsWith(needle))) rank=4;
        else if(keys.some(s=>s.includes(needle))) rank=3;
        else if(code.toLowerCase()===needle || regionKeys.some(s=>s.includes(needle))) rank=2;
        else continue;
      }
      hits.push({value,code,score:rank*3+priority});
    }
    hits.sort((a,b)=>b.score-a.score);
    // Keep the initial dropdown small. A region filter exposes every school in it.
    const visible=country?hits:hits.slice(0,180);
    const selected=old && hits.find(item=>item.value===old);
    if(selected && !visible.includes(selected)) visible.push(selected);
    const prompt=!hits.length?tr('未找到匹配项','No matches'):hits.length>visible.length?
      tr('请搜索或选地区','Search or select region')+' · '+visible.length+' / '+hits.length:
      tr('请选择','Select')+' · '+hits.length;
    select.innerHTML='<option value="">'+prompt+'</option>'+visible.map(({value,code})=>
      '<option value="'+h(value)+'"'+(value===old?' selected':'')+'>'+h(optionLabel(value))+(code?' · '+h(code):'')+'</option>').join('');
    select.disabled=false;
  }
  function filter(name, form, keep = true) {
    const select = form.elements.namedItem(name), query = form.querySelector('[data-filter="'+name+'"]');
    const old=keep && select.value, needle=foldStudy(query.value);
    query.disabled=false;
    if (name==='school') return schoolOptions(form,select,needle,old);
    const school=form.elements.namedItem('school').value;
    const local=name==='department'?directory.departments[school]||[]:directory.schoolMajors?.[school]||[];
    let groups;
    if (name==='grade') groups=[['',directory.grades]];
    else {
      const general=name==='department'?directory.common:directory.majors;
      const intl=directory.international?.[name==='department'?'departments':'majors']||[];
      const excluded=new Set([...local,...intl]);
      const options=[
        [tr('通用候选 · 中文','General · Chinese'),general.filter(v=>!excluded.has(v))],
        [tr('通用候选 · 英文','General · English'),intl.filter(v=>!local.includes(v))]
      ];
      if(school && directory.schoolRegions?.[directory.schools.indexOf(school)]) options.reverse();
      groups=[[name==='department'?tr('本校院系候选','School suggestions'):tr('本校专业候选','Program suggestions'),local],...options];
    }
    let total = 0;
    const html = groups.map(([label,values])=>{
      const matches=needle?values.filter(v=>studyName(v).keys.some(key=>key.includes(needle))):values;
      if(needle) matches.sort((a,b)=>Number(studyName(b).keys.includes(needle))-Number(studyName(a).keys.includes(needle)));
      total += matches.length;
      const options = matches.map(v=>`<option value="${h(v)}"${v===old?' selected':''}>${h(optionLabel(v))}</option>`).join('');
      return !matches.length ? '' : label ? `<optgroup label="${label}">${options}</optgroup>` : options;
    }).join('');
    select.innerHTML = '<option value="">'+(total?tr('请选择','Select')+' · '+total:tr('未找到匹配项','No matches'))+'</option>'+html;
    query.disabled = select.disabled = name === 'department' && !school;
  }
  function changeSchool(form) {
    form.querySelector('[data-filter="department"]').value = '';
    filter('department',form,false);
    filter('major',form);
  }
  async function populate(form,values={}) {
    try {
      if (!directory) directory = await request('directory');
      if (!form.isConnected) return;
      prepareRegions(form);
      for (const name of ['school','department','major','grade']) {
        const value=values[name];
        const select=form.elements.namedItem(name);
        if (value) select.innerHTML='<option selected value="'+h(value)+'">'+h(value)+'</option>';
        filter(name,form);
      }
      form.querySelector('[type="submit"]').disabled=false;
    } catch (e) {
      if (form.isConnected) form.querySelector('[role="alert"]').textContent = tr('目录读取失败，请刷新重试。','Directory unavailable. Reload to retry.');
    }
  }

  function status(value) {
    return {private:tr('仅自己使用','Private'),pending:tr('待审核','Pending'),approved:tr('已发布','Published'),rejected:tr('已退回','Returned')}[value];
  }
  function bankRows(list, review) {
    if (!list.length) return '<p class="account-note">'+(review ? tr('暂无待审投稿。','No pending submissions.') :
      tr('还没有题库。上传后可直接练习，也可提交审核。','Upload your first bank to practise or submit it.'))+'</p>';
    return list.map(b=>{
      let actions = review ? btn('review',tr('查看投稿','Review'),b.id,'btn--solid') :
        btn('practise',tr('练习','Practise'),b.id,'btn--solid') + btn('download-bank',tr('下载','Download'),b.id);
      if (!review) {
        actions += btn('versions',tr('历史版本','Versions'),b.id);
        const ready=b.scope==='general' || (b.school && b.term);
        if (b.status!=='pending') actions += ready ? btn('revise',tr('上传新版','New version'),b.id) :
          btn('complete-offering',tr('补全课程信息','Complete course details'),b.id,'btn--solid');
        if (b.status==='private' && ready) actions += btn('preview',tr('投稿到公共题库','Submit for review'),b.id);
        if (b.status === 'pending') actions += btn('withdraw',tr('撤回投稿','Withdraw'),b.id);
        if (b.takedown !== undefined) actions += btn('appeal',tr('对下架提出申诉','Appeal takedown'),b.publicId);
        actions += btn('remove-bank',tr('删除私有副本','Delete private copy'),b.id,'btn--ghost btn--danger');
      }
      return `<article class="account-bank">${offeringLine(b)}<div class="row"><span class="tag">${h(b.code)}</span><strong>${h(b.title)}</strong>
        <span class="account-note">${b.count} ${tr('题','questions')} · v${b.version} · ${status(b.status)}</span></div>
        ${b.feedback ? '<p class="account-note">'+tr('审核意见 · ','Feedback · ')+h(b.feedback)+'</p>' : ''}
        ${b.takedown !== undefined ? '<p class="account-note" role="note">'+tr('公开版本已下架，不再出现在公共列表、详情、历史和排行榜中。已被他人下载的副本无法收回。','The public copy was taken down and no longer appears in lists, details, history or rankings. Copies others already downloaded cannot be recalled.')+(b.takedown ? ' '+tr('原因 · ','Reason · ')+h(b.takedown) : '')+'</p>' : ''}
        <div class="row">${actions}</div></article>`;
    }).join('');
  }
  function dashboard() {
    const entries = [[tr('学校','University'),user.school],[tr('院系','Department'),user.department],
      [tr('专业','Major'),user.major],[tr('年级','Year'),user.grade],[tr('邮箱','Email'),user.email || '—']];
    const uid = btn('uid','UID · '+h(fullUID ? user.uid : user.uid.slice(-3))+'  '+(fullUID?tr('收起','Hide'):tr('查看完整','Reveal')),'','btn--sm');
    const avatar='<span class="portrait" id="accountAvatar">'+QL.avatars.badge(user.avatar)+'</span>';
    const edit=btn('choose-avatar',tr('更换头像','Change avatar'),'','btn--sm avatar-edit');
    return panel(avatar+h(user.username)+(user.owner?' · '+tr('项目拥有者','Owner'):'')+edit,
      '<dl class="account-profile">'+entries.map(([k,v])=>`<div><dt>${k}</dt><dd>${h(v||'—')}</dd></div>`).join('')+'</dl>'+
      (identity.profile?.(user)||'')+'<div class="row study-actions">'+btn('study',tr('编辑学业资料','Edit study details'),'','btn--sm')+requestLink()+'</div>',uid) +
      accountTools() +
      (user.owner ? panel(tr('投稿审核','Review queue')+' · '+queue.length,bankRows(queue,true)) : '') +
      panel(tr('我的私有题库','My private banks')+' · '+mine.length,bankRows(mine,false),btn('refresh-banks',tr('刷新','Refresh'),'','btn--sm')) +
      uploadPanel() + (QL.rankings ? QL.rankings.accountPanel() : '') + panel(tr('练习同步','Practice sync'),'<div class="row"><span id="practiceStatus" role="status">'+h(sync.status())+'</span>'+btn('sync-now',tr('同步 / 获取更新','Sync / fetch latest'))+'</div>'+storageLine()) + ticketsPanel() + '<p class="account-note">'+backupNote()+'</p>';
  }
  function account() {
    const activate = location.hash === '#activate' && !user;
    let body = '';
    if (problem) body += `<div class="banner"><p>${h(problem)}</p>${btn('refresh-banks',tr('重试','Retry'))}</div>`;
    if (!hosted) {
      const note = enabled ? tr('请前往独立的账号服务登录、管理私有题库及投稿。','Continue to the account service to sign in, manage banks and submit.') :
        tr('当前开放公共题库，练习记录保存在此浏览器中。账号与私有题库暂未开放。','Public practice is available. Progress stays in this browser. Accounts and private banks are not yet available.');
      body += panel(tr('私有题库','Private banks'),`<p class="account-note">${note}</p><div class="row upload-row">
        ${enabled?loginLink():''}<a class="btn" href="#contribute">${tr('校验 JSON','Check JSON')}</a></div>`);
    } else if (user) body += dashboard();
    else if (!unavailableSession) body += identity.card(activate);
    const right = (hosted ? (QL.omni ? `<a class="btn btn--ghost" href="#overview">${tr('返回总览','Overview')}</a><a class="btn" href="#practice">${tr('练习','Practice')}</a>` :
      `<a class="btn" href="/omni/">Omni</a><a class="btn btn--ghost" href="${h(cfg.pages)}">${tr('返回 GitHub Pages','GitHub Pages')}</a>`) :'')+
      (user ? btn('logout',tr('退出登录','Sign out')):'');
    const entry=hosted&&!user;
    return {title:entry?tr('云端账户','Cloud account'):QL.t('nav.account'),
      sub:entry?tr('Omni 与 Quiz Ledger 共用账户和练习进度','One account for Omni and Quiz Ledger'):tr('私有题库与投稿','Private banks and submissions'),right,
      body:'<div class="pad stack account'+(entry?' identity-entry':'')+'">'+body+'</div>'};
  }
  function backupNote() {
    return user ? tr('作答、笔记、进度和题目模板随账号同步。备份含私人数据，请妥善保存。','Practice and notes sync with your account. Keep exported backups private.') : QL.t('set.backupNote');
  }
  function showIdentity(view) {
    const link=$('profileLink'), face=$('profileAvatar'), uid=$('profileUid');
    const account=QL.t('nav.account');
    const label=user ? user.username : enabled ? tr('登录 / 注册','Sign in / Register') : account;
    uid.textContent=user ? 'UID · '+user.uid.slice(-3) : '';
    uid.hidden=!user;
    const avatar=user ? user.avatar || QL.validation.defaultAvatar : 'guest';
    const href=accountLink();
    link.setAttribute('href',href);
    link.setAttribute('aria-label',user ? [account,label,uid.textContent].join(' · ') : enabled ? account+' · '+label : account);
    link.title=link.getAttribute('aria-label');
    if (view==='account' && href==='#account') link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
    $('profileLabel').textContent=label;
    const look=JSON.stringify(avatar);
    if (face.dataset.look!==look) {
      face.dataset.avatar=user ? String(avatar.id) : 'guest';
      face.dataset.look=look;
      face.innerHTML=QL.avatars.badge(avatar);
    }
  }
  function applyLook({avatar,avatarFavorites,avatarRevision}) {
    if (avatarRevision<=user.avatarRevision) return;
    Object.assign(user,{avatar,avatarFavorites,avatarRevision});
    showIdentity(api.route());
    if ($('accountAvatar')) $('accountAvatar').innerHTML=QL.avatars.badge(avatar);
  }
  // Only definitive server responses end a session. Timers must not clear
  // the active working copy while offline.
  function scheduleCheck(session) {
    clearTimeout(retryTimer);
    if (leaving || !root.setTimeout) return;
    deadline=session && !session.persistent ? Date.now()+session.remaining : Infinity;
    const delay=session ? (session.persistent ? 15*60000 : Math.max(1000,deadline-Date.now())) : 30000;
    retryTimer=root.setTimeout(()=>{
      if (!document.hidden || Date.now()>=deadline) refreshIdentity(true);
    },delay);
    retryTimer?.unref?.();
  }
  async function refreshIdentity(force=false) {
    if (checking || refreshing || leaving || (!user && !unavailableSession && !force)) return;
    refreshing=true;
    try {
      const session=await request('me');
      if (!user) {
        if (session.user) { leave(location.hash||'#account'); return; }
        if (unavailableSession) {
          unavailableSession=false;
          problem='';
          if (api.route()==='account') QL.render(true);
        }
        return;
      }
      if (session.user?.uid!==user.uid) { reset(); return; }
      scheduleCheck(session);
      applyLook(session.user);
      const changed=['email','emailVerified','emailConflict','school','department','major','grade','mfa']
        .some(field=>session.user[field]!==user[field]) || session.user.campus?.email!==user.campus?.email;
      Object.assign(user,session.user);
      if (changed && api.route()==='account' && !$('sheet')?.open) QL.render(true);
      if (problem) {
        await personal();
        if (!sync.ready() && (sync.unsaved() || !await sync.ensureLoaded())) {
          scheduleCheck(null);
          return;
        }
        problem='';
        if (api.route()==='account' && !$('sheet')?.open) QL.render(true);
      }
    } catch { scheduleCheck(null); }
    finally { refreshing=false; }
  }
  function exchangeOptions() {
    const host=$('identityExchange');
    if (!host || !cfg.issuers?.length) return;
    const menu=document.createElement('details');
    const title=document.createElement('summary');
    title.textContent=tr('在其他站点已登录？','Already signed in on another site?');
    menu.append(title);
    for (const issuer of cfg.issuers) {
      if (root.__omniMac && !cfg.macIssuers?.includes(issuer)) continue;
      const link=document.createElement('button');
      link.type='button';
      link.className='btn btn--sm';
      link.textContent=new URL(issuer).host;
      link.onclick=async()=>{
        link.disabled=true;
        try {
          const remember=!!$('accountForm')?.elements.namedItem('remember')?.checked;
          const result=await request('sso/start',{issuer,omni:!!QL.omni,remember});
          if (new URL(result.url).origin!==issuer) throw Error();
          location.assign(result.url);
        } catch {
          link.disabled=false;
          $('authError').textContent=tr('暂时无法连接，请重试。','Could not connect. Please try again.');
        }
      };
      menu.append(link);
    }
    host.replaceChildren(menu);
  }
  function mounted(view) {
    showIdentity(view);
    if ($('accountForm')) preparePasswords($('accountForm'));
    if (['account','activate','contribute'].includes(view)) markRequired($('view'));
    if (view==='home' && $('schoolSearch')) { syncSearchChoices(); applySearch(); }
    if (view !== 'account') fullUID = false;
    if (hosted && view==='account') {
      try {
        const key=new URL(location.href).searchParams.get('issue') || root.sessionStorage.getItem('ql-issue');
        if (key && /^[a-z0-9-]+:[\w.-]+$/.test(key)) {
          if (user) {
            root.sessionStorage.removeItem('ql-issue');
            root.history.replaceState(null,'',location.pathname+'#account');
            sheet(tr('纠错与举报','Report an issue'),reportForm(key));
          } else root.sessionStorage.setItem('ql-issue',key);
        }
      } catch {}
    }
    if (hosted) {
      identity.mounted();
      if (!user) { rememberRoute(); exchangeOptions(); }
    }
    if ($('badge-account')) $('badge-account').textContent = user ? user.uid.slice(-3) : '';
  }

  function offeringEditor(course,prefix) {
    const [year,period]=QL.validation.validTerm(course.term)?course.term.split('-'):['',''];
    const school=typeof course.institution==='string'?course.institution:'';
    const general=course.scope==='general';
    return `<div class="offering-editor">
      <label class="account-field"><span>${tr('题库范围','Bank scope')}</span>
        <select id="${prefix}Scope" data-scope-picker="${prefix}">
          <option value="school"${general?'':' selected'}>${tr('学校课程','School course')}</option>
          <option value="general"${general?' selected':''}>${tr('通用题库（无需学校）','General bank (no school)')}</option>
        </select></label>
      <label class="account-field" id="${prefix}SchoolField"><span>${tr('开课学校','School offering the course')}</span>
        <input id="${prefix}School" list="${prefix}Schools" data-school-picker="${prefix}" autocomplete="off" required maxlength="300" value="${h(school)}" placeholder="${tr('输入校名或缩写，选择学校','Find a school by name or abbreviation')}"></label>
      <datalist id="${prefix}Schools"></datalist>
      <label class="account-field"><span id="${prefix}TitleLabel"></span>
        <input id="${prefix}Title" list="${prefix}Titles" autocomplete="off" required maxlength="160" value="${h(course.title||'')}" placeholder="${tr('选择或输入课程名称','Select or enter a course name')}"></label>
      <datalist id="${prefix}Titles"></datalist>
      <label class="account-field" id="${prefix}ExamField" hidden><span>${tr('考试年份（选填）','Exam year (optional)')}</span>
        <input id="${prefix}ExamYear" disabled inputmode="numeric" maxlength="4" pattern="[1-9][0-9]{3}" placeholder="${tr('例如 2026','e.g. 2026')}" value="${general && course.year ? h(String(course.year)) : ''}"></label>
      <div class="account-field" id="${prefix}Term" hidden><label for="${prefix}Year">${tr('开设学期','Term offered')}</label>
        <div class="term-fields"><input id="${prefix}Year" required disabled inputmode="numeric" maxlength="4" pattern="[1-9][0-9]{3}" placeholder="${tr('四位年份','Year')}" aria-label="${tr('开课年份','Year offered')}" value="${h(year)}">
        <select id="${prefix}Period" aria-label="${tr('学期','Term')}" required disabled><option value="">${tr('选择学期','Select term')}</option>
        ${Object.entries(periods).map(([id,label])=>'<option value="'+id+'"'+(period===id?' selected':'')+'>'+tr(...label)+'</option>').join('')}</select></div></div>
    </div><p class="account-note">${tr('考研真题等可选“通用题库”，无需填写学校和学期。审核通过后会公开以上题库信息。','Choose a general bank for exams without a school or term. The details above become public upon approval.')}</p>`;
  }
  function syncOffering(prefix) {
    const general=$(prefix+'Scope').value==='general';
    const school=$(prefix+'School');
    $(prefix+'TitleLabel').textContent=general ? tr('题库名称','Bank name') : tr('课程名称','Course name');
    $(prefix+'SchoolField').hidden=school.disabled=general;
    school.toggleAttribute('required',!general);
    $(prefix+'ExamField').hidden=$(prefix+'ExamYear').disabled=!general;
    if (general) {
      $(prefix+'Term').hidden=$(prefix+'Year').disabled=$(prefix+'Period').disabled=true;
      $(prefix+'Titles').innerHTML=titleOptions(Object.values(catalog.courses).filter(c=>c.scope==='general'));
    } else {
      suggestSchools(prefix,true);
    }
    markRequired($(prefix+'Scope').closest('.offering-editor'));
  }
  function suggestSchools(prefix,scopeChanged=false) {
    const value=$(prefix+'School').value.trim();
    const query=foldStudy(value);
    const hits=schoolIndex.filter(s=>s.keys.some(k=>k.includes(query)));
    if(query) hits.sort((a,b)=>Number(b.keys.includes(query))-Number(a.keys.includes(query)));
    $(prefix+'Schools').innerHTML=hits.slice(0,50).map(s=>'<option value="'+h(s.value)+'">'+h(optionLabel(s.value))+'</option>').join('');
    const school=directory.schools.includes(value) ? value : '';
    const group=$(prefix+'Term'), year=$(prefix+'Year'), period=$(prefix+'Period');
    if (!scopeChanged && group.dataset.school===school) return;
    if (group.dataset.school && group.dataset.school!==school) { year.value=''; period.selectedIndex=0; }
    group.dataset.school=school;
    group.hidden=year.disabled=period.disabled=!school;
    const courses=Object.values(catalog.courses);
    $(prefix+'Titles').innerHTML=titleOptions(school ? courses.filter(c=>courseInfo(c).school===school) : courses);
  }
  async function offeringDirectory() {
    if (!directory) directory=await request('directory');
    prepareSchoolIndex();
  }
  function readOffering(raw,prefix) {
    const course=raw.course;
    course.title=$(prefix+'Title').value.trim();
    if ($(prefix+'Scope').value==='general') {
      course.scope='general';
      delete course.institution;
      delete course.term;
      const year=$(prefix+'ExamYear').value.trim();
      if (year && !/^[1-9][0-9]{3}$/.test(year)) throw Error(tr('考试年份应为四位整数','Use a four-digit exam year'));
      if (year) course.year=Number(year);
      else delete course.year;
    } else {
      if (course.scope==='general') delete course.scope;
      delete course.year;
      course.institution=$(prefix+'School').value.trim();
      course.term=$(prefix+'Year').value.trim()+'-'+$(prefix+'Period').value;
      if (!directory.schools.includes(course.institution)) throw Error(tr('请选择目录中的学校，或改选通用题库','Select a listed school or choose a general bank'));
    }
    QL.validation.offering(course);
    return raw;
  }
  async function readFile(file, useCatalog=true) {
    if (!file || !/\.json$/i.test(file.name) || file.size > QL.validation.limit) throw Error(tr('请选取不超过 2 MiB 的 JSON 文件','Choose a JSON file up to 2 MiB'));
    const source = new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
    const input=JSON.parse(source);
    if (!input?.schema && /\.figures\.json$/i.test(file.name))
      throw Error(tr('这是配图文件，请选择同名的题库主文件 .json。','This file contains figures. Select the corresponding bank JSON instead.'));
    const raw=useCatalog ? QL.validation.withCatalogTerm(input,Object.values(catalog.courses)) : input;
    const bank = QL.validation.publishable(raw);
    return {raw,bank,fromCatalog:raw!==input};
  }
  async function inspectFile(input) {
    const file = input.files[0], output = $('bankResult'), save = $('saveBank');
    if (save) { save.disabled = true; $('offeringEditor').hidden=true; $('offeringEditor').replaceChildren(); }
    output.textContent = '';
    if (!file) return;
    try {
      const {bank,raw,fromCatalog} = await readFile(file);
      if (save) await offeringDirectory();
      if (input.files[0] !== file || !input.isConnected) return;
      if (save) {
        const editor=$('offeringEditor');
        editor.innerHTML=offeringEditor(raw.course,'offering');
        editor.hidden=false;
        syncOffering('offering');
      }
      let result=tr('校验通过','Valid');
      try { QL.validation.offering(raw.course); }
      catch { result=tr('题目校验通过，请补全开课信息或选择通用题库','Questions valid. Add course details or select a general bank'); }
      output.textContent = [result,bank.course.title,bank.units.length+tr(' 章',' units'),bank.questions.length+tr(' 题',' questions')].join(' · ');
      output.classList.remove('account-error');
      if (save) save.disabled = false;
      else if (bank.course.scope==='general') output.textContent+=' · '+tr(...generalLabels)+(bank.course.year?' · '+bank.course.year:'');
      else output.textContent+=' · '+(typeof raw.course.institution==='string' && raw.course.institution || tr('学校待补充','School unspecified'))+' · '+termLabel(bank.course.term);
      if (fromCatalog) output.textContent+=' · '+tr('学期来自内置目录','Term from the built-in catalog');
    } catch (e) {
      output.textContent = e.message;
      output.classList.add('account-error');
    }
  }
  async function preview(id, review) {
    const info=(review?queue:mine).find(item=>item.id===id);
    const bank = await request('banks/'+id+'/preview');
    $('sheetTitle').textContent = tr('公开内容预览','Public preview');
    const warning = tr('通过后所有人均可查看下方课程、章节、题目、答案和解析。系统会替换题库 ID。请核对版权，移除文件正文中的个人信息。','Approval makes these fields public under a new bank ID. Check rights and remove personal information from the text.');
    $('sheetBody').innerHTML = `${review?'':templateLink()}<p class="account-note">${warning}</p>
      ${review?'<p>'+tr('公开署名 · ','Public credit · ')+h(info.author||tr('匿名','Anonymous'))+'</p>':
        `<label class="row"><input id="signSubmission" type="checkbox">${tr('公开署名为','Credit me as')} ${h(user.username)} · ${tr('不勾选则匿名','Leave unchecked for anonymous submission')}</label>`}
      <p><strong>${h(courseLabel(info))}</strong></p>
      ${review?'':`<label class="row"><input id="confirmOffering" type="checkbox">${info.scope==='general'?tr('确认公开通用题库名称及已填写的考试年份','Confirm publication of the bank name and any exam year'):tr('确认公开开课学校、课程名称和开设学期','Confirm publication of the school, course name and term')}</label>`}
      ${info.change?'<p>'+tr('公开更新说明 · ','Public change note · ')+h(info.change)+'</p>':''}
      <pre class="bank-preview">${h(JSON.stringify({...bank,id:'public-…'},null,2))}</pre>
      ${review ? '<label class="account-field">'+tr('审核意见（选填）','Feedback (optional)')+'<input id="feedback" maxlength="300"></label>' : ''}
      <div class="row upload-row">${review ? btn('approve',tr('通过并公开','Approve and publish'),id,'btn--solid')+btn('reject',tr('退回','Return'),id) :
        btn('submit-bank',tr('确认有权分享并投稿','Confirm rights and submit'),id,'btn--solid')}</div><p class="account-error" id="reviewError" role="alert"></p>`;
    $('sheet').showModal();
  }
  function report(e) {
    if ($('sheet').open && $('reviewError')) $('reviewError').textContent = e.message;
    else api.toast(e.message,true);
  }
  function wire(helpers) {
    api = helpers;
    QL.omni?.connect(()=>user,(kind,data)=>request('omni/'+kind,data),api.ask);
    const {actions,go,toast,ask} = api;
    actions['toggle-password']=(_,button)=>{
      const input=button.previousElementSibling;
      setPasswordVisible(input,input.type==='password');
    };
    // Omni loads the owner's Outlook settings asynchronously inside a disclosure.
    if (QL.omni) document.addEventListener('toggle',e=>{
      if (e.target.open && e.target.matches('details')) preparePasswords(e.target);
    },true);
    document.addEventListener('submit',e=>{
      for (const input of e.target.querySelectorAll('.password-control input[type="text"]')) setPasswordVisible(input,false);
    },true);
    function on(name,handler) {
      actions[name] = async (arg,el)=>{
        if (el) el.disabled = true;
        try { await handler(arg); }
        catch (e) { report(e); }
        finally { if (el) el.disabled = false; }
      };
    }
    const tasks = {};
    identity=QL.identityUI({request,getUser:()=>user,field,form,sheet,btn,newPasswordField,passwordField,
      otpField,passwordHint,markRequired,actions,on,tasks,toast,changedSession});
    document.addEventListener('submit',async event=>{
      const target=event.target, task=target.dataset.task;
      if (!task) return;
      event.preventDefault();
      const button=target.querySelector('button[type="submit"]'), output=target.querySelector('[role="alert"]');
      if (button.disabled) return;
      button.disabled=true;
      target.setAttribute('aria-busy','true');
      output.textContent='';
      try {
        const result=await tasks[task](Object.fromEntries(new FormData(target)),target);
        if (result && target.isConnected) {
          output.textContent=result;
          output.classList.remove('account-error');
        }
      } catch (e) {
        output.textContent=e.message;
        output.classList.add('account-error');
      } finally {button.disabled=false; target.removeAttribute('aria-busy');}
    });
    function beginReport(key) {
      if (user) sheet(tr('纠错与举报','Report an issue'),reportForm(key));
      else {
        if (!hosted) { location.assign(accountLink(key)); return; }
        try { root.sessionStorage.setItem('ql-issue',key); } catch {}
        go('account');
        toast(tr('登录后可提交反馈','Sign in to report an issue'));
      }
    }
    on('report-question',beginReport);
    tasks.report=async data=>{
      const [bank,question]=data.key.split(':');
      await request('tickets',{category:data.category,message:data.message,bank,question});
      $('sheet').close(); await personal(); toast(tr('已提交，可在个人主页查看','Submitted. Check My account.'));
    };
    on('missing-school',async ()=>{
      if (!directory) directory=await request('directory');
      sheet(tr('申请补充目录','Directory request'),
      form('missing-school','<p class="account-note">'+tr('仅用于申请补充。请提交学校官网依据，不要填写个人信息。通过后请刷新账户页重新选择。','Provide an official source without personal details. Once approved, reload your account page to select it.')+'</p>'+
        field('school',tr('学校全称','School name'),'text','required maxlength="100"')+
        field('department',tr('学院全称（仅新增学校时可留空）','Department (optional for a new school)'),'text','maxlength="100"')+
        field('message',tr('学校官网资料链接','Official source URL'),'url','required maxlength="1000"'),tr('提交申请','Submit request')));
    });
    on('appeal',id=>{
      sheet(tr('下架申诉','Appeal a takedown'),form('appeal','<input type="hidden" name="bank" value="'+h(id)+'"><p class="account-note">'+
        tr('站长会重新审阅并在个人主页回复。申诉不会自动恢复公开。','The owner reviews it and replies on My account. An appeal does not restore the bank by itself.')+'</p>'+
        '<label class="account-field"><span>'+tr('说明理由和依据，请勿填写个人信息','Reasons and evidence, without personal information')+'</span><textarea name="message" required maxlength="1000"></textarea></label>',tr('提交申诉','Submit appeal')));
    });
    tasks.appeal=async data=>{
      await request('tickets',{category:'appeal',bank:data.bank,message:data.message});
      $('sheet').close(); await personal(); QL.render(true); toast(tr('申诉已提交','Appeal submitted'));
    };
    tasks['missing-school']=async data=>{
      const sent=await request('directory/request',data);
      if (user) {await personal(); QL.render(true);}
      $('sheet').close();
      toast(sent.duplicate ? tr('同一学校的申请已在处理中，无需重复提交','A request for this school is already being reviewed') : tr('申请已提交，审核后生效','Request sent for review'));
    };
    on('review-ticket',id=>{
      const ticket=inbox.open.find(t=>t.id===id);
      const supplement=ticket.category==='directory';
      sheet(tr('处理反馈','Review feedback'),`<p>${h(ticket.title)} · ${h(ticket.question)}</p>
        ${supplement?'<p>'+tr('请核实官网。采纳后该校名与院系将出现在注册目录。','Check the official source before adding these names to the directory.')+'</p>':'<p>'+h(ticket.stem)+'</p><p>'+tr('答案','Answer')+' · '+h(JSON.stringify(ticket.answer))+'</p>'}<p>${h(ticket.message)}</p>`+
        form('decide-ticket',`<input type="hidden" name="id" value="${id}"><label class="account-field"><span>${tr('处理结果','Decision')}</span><select name="state" required><option value="resolved">${supplement?tr('采纳并加入目录','Approve and add'):tr('已处理','Resolved')}</option><option value="dismissed">${tr('未采纳','Declined')}</option></select></label>
        <label class="account-field"><span>${tr('处理意见','Reply')}</span><textarea name="reply" maxlength="500" required></textarea></label>`,tr('确认并回复','Confirm')));
    });
    tasks['decide-ticket']=async data=>{
      await request('owner/tickets',data); $('sheet').close(); await refresh();
    };
    on('mfa',()=>sheet(tr('站长双重验证','Owner two-factor authentication'),user.mfa?
      form('mfa-disable',passwordField()+otpField(),tr('关闭双重验证','Disable 2FA'),'btn--danger'):
      form('mfa-begin',passwordField(),tr('绑定验证器','Set up authenticator'))));
    tasks['mfa-begin']=async data=>{
      const {secret}=await request('owner/mfa/begin',data);
      sheet(tr('绑定验证器','Link authenticator'),form('mfa-enable',
        `<p class="account-note">${tr('在验证器中手动添加 Quiz Ledger。选择基于时间的验证码，SHA-1、6 位、30 秒。请在 10 分钟内完成绑定，密钥请勿分享。','Add Quiz Ledger manually in an authenticator. TOTP, SHA-1, 6 digits, 30 seconds. Confirm within 10 minutes. Keep this secret private.')}</p><code class="secret">${h(secret)}</code>`+
        field('otp',tr('首个动态码','First code'),'text','required pattern="[0-9]{6}" autocomplete="one-time-code"'),tr('确认绑定','Confirm')));
    };
    tasks['mfa-enable']=async data=>{
      const result=await request('owner/mfa/enable',data);
      user.mfa=true;
      QL.render(true);
      sheet(tr('请保存备用码','Save recovery codes'),'<p>'+tr('每个备用码只能使用一次，关闭此窗口后无法再次查看。请离线保存。','Each code works once. Save these offline before closing.')+'</p><pre class="secret">'+result.codes.map(h).join('\n')+'</pre>');
    };
    tasks['mfa-disable']=async data=>{
      await request('owner/mfa/disable',data);
      user.mfa=false; $('sheet').close(); QL.render(true);
    };
    on('delete-account',()=>sheet(tr('永久注销账号','Delete account permanently'),
      form('delete-account','<p class="account-error">'+tr('Quiz Ledger 和 Omni 共用账号。注销将永久删除个人资料、私有题库、题目模板、待审稿、反馈、练习数据、Omni 云端日历、文章、草稿、会议笔记、科研资料及附件、Outlook 授权和邮件摘要，并退出所有设备。请先从科研管理页下载备份。已公开的题库、历史版本、更新说明和学校标签保留，用户名署名将移除。请提前下载需要的文件。','This deletes your shared Quiz Ledger and Omni account, profile, private banks, question templates, pending submissions, feedback, practice, cloud calendar, posts, drafts, conference notes, research files, Outlook connection and mail summaries, and signs you out everywhere. Export your research library first. Published versions, release notes and school tags remain without username credit. Export anything you need first.')+'</p>'+
        passwordField()+field('confirm',tr('输入 DELETE 确认','Type DELETE to confirm'),'text','required pattern="DELETE" autocomplete="off"'),tr('确认永久注销','Permanently delete'),'btn--danger')));
    tasks['delete-account']=async data=>{
      await request('account/delete',data); changedSession();
    };
    on('choose-avatar',()=>{
      if (!user && !document.querySelector('#accountForm .registration-look')) return;
      sheet(tr('头像收藏册','Avatar collection'),form('avatar','<div class="folio"></div>',
        user ? tr('保存头像与收藏','Save avatar and collection') : tr('使用此搭配','Use this look')));
      const host=$('sheetBody').querySelector('.folio');
      const editor=QL.folio.mount(host,user || registrationLook());
      // Pin edits to the account and revision at open, including across tab updates.
      host.closest('form').avatarEdit={editor,uid:user?.uid,revision:user?.avatarRevision};
    });
    tasks.avatar=async (_,target)=>{
      const {editor,uid,revision}=target.avatarEdit;
      if (user?.uid!==uid) throw Error(tr('账户已切换，请重新打开收藏册。','Account changed. Reopen the collection.'));
      const look=editor.value();
      if (!user) {
        const preview=document.querySelector('#accountForm .registration-look');
        if (preview) {
          registrationDraft=look;
          preview.innerHTML=registrationPreview();
        }
      } else {
        let saved;
        try {
          saved=await request('account/avatar',{...look,avatarRevision:revision});
        } catch (e) {
          if (e.status!==409) throw e;
          await refreshIdentity();
          throw Error(tr('头像或收藏已在别处更新。请重新打开收藏册查看最新搭配。','Your collection has changed. Reopen it to see the latest version.'));
        }
        if (user?.uid!==uid) return;
        applyLook(saved);
        avatarChannel?.postMessage('updated');
        toast(tr('头像与收藏已保存','Avatar and collection saved'));
      }
      if (target.isConnected && $('sheet').open) $('sheet').close();
    };
    on('study',async()=>{
      const note=tr('可用校名或缩写搜索。请从目录中选择四项资料，通用院系和专业不代表学校实际开设情况。','Search for an institution by name or abbreviation. Choose all four details. General suggestions may differ from actual offerings.');
      sheet(tr('学业资料','Study details'),form('study','<p class="account-note">'+note+'</p>'+studyFields(),tr('保存','Save')));
      const target=$('sheetBody').querySelector('form');
      target.querySelector('button[type="submit"]').disabled=true;
      await populate(target,user);
    });
    tasks.study=async data=>{
      Object.assign(user,await request('account/study',data));
      $('sheet').close();
      QL.render(true);
      toast(tr('学业资料已保存','Study details saved'));
    };
    function changedSession() {
      if (authChannel) authChannel.postMessage('changed');
      if (!user) leave(afterLogin());
      else {
        try { root.sessionStorage.removeItem(returnKey()); } catch {}
        reset();
      }
    }
    async function refresh() {
      await Promise.all([personal(),publicList()]);
      QL.render(true);
    }
    on('refresh-banks',async ()=>{
      if (problem) return refreshIdentity(true);
      await refresh();
    });
    on('uid',()=>{fullUID=!fullUID; QL.render(true);});
    on('sync-now',()=>sync.retry(ask));
    on('logout',async ()=>{
      if (QL.omni && !await QL.omni.flush()) throw Error(tr('Omni 还有未同步的修改，请先重试或导出。','Some Omni changes are unsaved. Retry or export them first.'));
      if (sync.unsaved() && !await sync.flush() && !await ask(tr('还有更改未同步，确定退出并丢弃这些更改？','Discard unsynced changes and sign out?'))) return;
      // Unconfirmed ranking answers travel with the account's practice copy; drop this tab's
      // local copy so the next person on a shared device never holds them.
      if (QL.rankings && QL.rankings.forgetLocal) QL.rankings.forgetLocal();
      await request('logout',{});
      sync.stop();
      changedSession();
    });
    on('clear-search',()=>{
      resetSearch();
      $('schoolSearch').value=$('courseSearch').value='';
      syncSearchChoices();
      applySearch();
    });
    on('space',async kind=>{
      if (kind === 'private' && user && !mine.length) { go('account'); return; }
      if (kind === 'private' && !user) {
        if (enabled && !hosted) location.assign(accountLink());
        else go('account');
        return;
      }
      const id = kind === 'private' ? 'private' : catalog.defaultSemester;
      if (id === ui.semester) return;
      // Resuming a private round can leave the public banks unloaded.
      const missing=catalog.semester(id).courses.filter(c=>!c.remote && !catalog.banks[c.id]);
      if (missing.length) await catalog.loadMany(missing.map(c=>c.id));
      selectSemester(id);
      go('home');
    });
    on('practise',async id=>{
      if (!await catalog.load(id)) throw Error(tr('读取失败，请刷新重试','Could not load bank'));
      selectSemester('private',id);
      go('home');
    });
    on('download-bank',async id=>{
      const raw = await request('banks/'+id);
      if (!await api.saveFile(raw.id+'.json',JSON.stringify(raw,null,2))) throw Error(QL.t('set.exportFail'));
    });
    on('save-bank',async ()=>{
      const file=$('bankFile').files[0];
      const {raw}=await readFile(file);
      if ($('bankFile')?.files[0]!==file) return;
      await request('banks',JSON.stringify(readOffering(raw,'offering')),true);
      await personal();
      go('account');
      toast(tr('已保存到私有题库','Saved privately'));
    });
    on('versions',async id=>{
      const path=(id.startsWith('private-')?'banks/':'public/')+id+'/versions';
      const rows=await request(path);
      sheet(tr('版本记录','Versions'),rows.map(v=>
        `<div class="account-bank"><div class="row"><strong>v${v.number}</strong>
        <span class="account-note">${h(new Date(v.created).toLocaleDateString())}</span>
        ${btn('download-version',tr('下载 JSON','Download JSON'),path+'/'+v.number)}</div>
        <p>${h(v.note || tr('首次发布','Initial version'))}</p></div>`).join(''));
    });
    on('download-version',async path=>{
      const data=await request(path);
      await api.saveFile(data.id+'-v'+path.split('/').pop()+'.json',JSON.stringify(data,null,2));
    });
    on('complete-offering',async id=>{
      if (QL.quiz.round?.courses.includes(id)) throw Error(tr('请先结束当前练习','Finish this round first'));
      const bank=mine.find(b=>b.id===id);
      const [raw]=await Promise.all([request('banks/'+id),offeringDirectory()]);
      sheet(tr('补全课程信息','Complete course details'),form('classify',
        `<input type="hidden" name="id" value="${h(id)}"><input type="hidden" name="base" value="${bank.version}">`+
        offeringEditor(raw.course,'legacy'),tr('保存为私有新版','Save private revision')));
      syncOffering('legacy');
    });
    tasks.classify=async data=>{
      const bank=readOffering(await request('banks/'+data.id),'legacy');
      await request('banks/'+data.id+'/versions',{base:Number(data.base),bank,note:tr('补全课程信息','Added course details')});
      $('sheet').close();
      await personal();
      QL.render(true);
    };
    on('revise',id=>{
      if (QL.quiz.round?.courses.includes(id)) throw Error(tr('请先结束当前练习','Finish this round first'));
      const bank=mine.find(b=>b.id===id);
      sheet(tr('上传新版本','Upload revision'),form('revise',`<p class="account-note">${bank.scope==='general'?tr('请保留通用题库范围、名称、考试年份、题库 ID 和原题号。新版审核通过后公开。','Keep the general scope, name, exam year and IDs. Drafts stay private until approval.'):tr('请保留原有学校、课程名称、开设学期、题库 ID 和原题号。其他学期请单独上传。新版先存为私有，审核通过后公开。','Keep the school, course name, term and IDs. Upload other terms separately. Drafts stay private until approval.')}</p>
        <input type="hidden" name="id" value="${id}"><input type="hidden" name="base" value="${bank.version}">
        <label class="account-field"><span>${tr('题库文件','Bank file')}</span><input type="file" id="revisionFile" required accept=".json,application/json"></label>
        ${field('note',tr('更新说明','Change note'),'text','required maxlength="300"')}`,tr('保存新版本','Save new version')));
    });
    tasks.revise=async data=>{
      const {raw}=await readFile($('revisionFile').files[0],false);
      const old=mine.find(b=>b.id===data.id);
      if (old.scope==='general') {
        raw.course.scope ??= 'general';
        if (old.year!==undefined) raw.course.year ??= old.year;
      } else if (raw.course.scope!=='general') {
        raw.course.institution ||= old.school;
        raw.course.term ||= old.term;
      }
      await request('banks/'+data.id+'/versions',{base:Number(data.base),bank:raw,note:data.note});
      $('sheet').close();
      await personal();
      await catalog.load(data.id);
      QL.render(true);
    };
    on('preview',id=>preview(id,false));
    on('review',id=>preview(id,true));
    on('submit-bank',async id=>{
      if (!$('confirmOffering').checked) throw Error(tr('请确认公开课程信息','Confirm publication of the course details'));
      const info=mine.find(b=>b.id===id);
      await request('banks/'+id+'/submit',{signed:!!$('signSubmission').checked,school:info.school,version:info.version});
      $('sheet').close();
      await personal();
      QL.render(true);
    });
    on('withdraw',async id=>{
      await request('banks/'+id+'/withdraw',{});
      await personal();
      QL.render(true);
    });
    on('remove-bank',async id=>{
      if (!await ask(tr('永久删除私有副本并撤回待审稿？已发布的公共副本将保留。','Permanently delete this private copy and cancel pending review? Published copies remain.'))) return;
      await request('banks/'+id+'/remove',{});
      if (QL.quiz.round?.courses.includes(id)) { QL.quiz.round = null; QL.store.setRound(null); }
      QL.quiz.summary = null;
      await personal();
      if (!mine.length && ui.semester === 'private') selectSemester(catalog.defaultSemester);
      QL.render(true);
    });
    for (const action of ['approve','reject']) {
      on(action,async id=>{
        const decision = action === 'approve' ? 'approved' : 'rejected';
        const item=queue.find(t=>t.id===id);
        await request('owner/review/'+id,{decision,feedback:$('feedback').value,submitted:item?.submitted,version:item?.version});
        $('sheet').close();
        await refresh();
      });
    }
    document.addEventListener('submit',async event=>{
      const form = event.target;
      if (form.id !== 'accountForm') return;
      event.preventDefault();
      await identity.submit(form);
    });
    document.addEventListener('input',e=>{
      if (e.target.matches('input[autocomplete="new-password"]')) {
        e.target.setCustomValidity?.(e.target.value && !QL.validation.validNewPassword(e.target.value) ? passwordHint() : '');
      }
      if (e.target.dataset.schoolPicker) { suggestSchools(e.target.dataset.schoolPicker); return; }
      if (e.target.name==='school' && e.target.closest('[data-task="missing-school"]')) {
        const form=e.target.closest('form');
        form.elements.namedItem('department').toggleAttribute('required',directory.schools.includes(e.target.value.trim()));
        markRequired(form);
      }
      if (!QL.bankFilter && (e.target.id==='schoolSearch' || e.target.id==='courseSearch')) {
        search[e.target.id==='schoolSearch'?'school':'course']=e.target.value;
        if (e.target.id==='schoolSearch') syncSearchChoices();
        applySearch(); return;
      }
      const name = e.target.dataset.filter;
      if (!['school','department','major','grade'].includes(name) || !directory) return;
      const form = e.target.closest('form');
      const resetSchool = name==='school' && form.elements.namedItem('school').value;
      filter(name,form,false);
      if (resetSchool) changeSchool(form);
    });
    document.addEventListener('change',e=>{
      if (e.target.dataset.scopePicker) { syncOffering(e.target.dataset.scopePicker); return; }
      if (e.target.id==='termSearch') { search.term=search.schoolId ? e.target.value : ''; applySearch(); return; }
      if (e.target.id === 'bankFile') inspectFile(e.target);
      if (e.target.id === 'schoolRegion') {
        const form=e.target.closest('form');
        form.querySelector('[data-filter="school"]').value='';
        filter('school',form,false);
        changeSchool(form);
      }
      if (e.target.id === 'schoolChoice') changeSchool(e.target.closest('form'));
    });
    $('sheet').addEventListener('close',()=>{ if (!$('sheet').open) $('sheetBody').replaceChildren(); });
    if (hosted) {
      root.addEventListener('pageshow',e=>{ if (e.persisted) refreshIdentity(true); });
      root.addEventListener('online',()=>refreshIdentity(true));
      document.addEventListener('visibilitychange',()=>{
        if (!document.hidden) refreshIdentity(true);
      });
    }
  }
  QL.views.account = account;
  QL.views.activate = account;
  // The rankings module reuses this request layer: same-origin, credentials only on the account site.
  const rankingApi=()=>({request,user:()=>user,hosted,enabled,origin,ask:(...a)=>api.ask(...a),toast:(...a)=>api.toast(...a)});
  QL.community = {
    rememberDifficultyChart:()=>rememberRoute(QL.omni?'#practice/hard':'#home/hard'),
    // Import support: wait for the practice upload; when the service refuses it, restore the cloud copy.
    flushPractice:()=>sync ? sync.flush() : Promise.resolve(true),
    practiceRefused:()=>!!(sync && sync.blocked()),
    discardPractice:()=>sync ? sync.discard() : Promise.resolve(false),
    syncReady:()=>!sync || sync.ready(),
    ensureLoaded:()=>sync && sync.ensureLoaded ? sync.ensureLoaded() : Promise.resolve(true),
    rankingApi,uid:()=>user?.uid || '',username:()=>user ? user.username : '',syncStatus:()=>sync ? sync.status() : '',rankPending:()=>sync && sync.rankPending ? sync.rankPending() : [],searchBar,matchesSearch,offeringLine,termLabel,courseLabel,reportLink,unavailable, signedIn:()=>!!user, init, wire, mounted, tabs, homeNotice, loadHint, load, selectSemester, uploadPanel, templateLink, backupNote};
})(window);
