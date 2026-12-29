/* Same workspace in Quiz, Omni and the offline reader. Browsing and manual
 * marks never submit answers or replace the round in progress. */
(function(Q){
  'use strict';
  const m=Q.examModel, h=Q.esc, media=Q.examPrint;
  const tr=(zh,en)=>Q.lang==='en'?en:zh;
  const directory=()=>m.directory(Q.catalog.courses);
  function courseName(id,table=directory()){
    const info=table[id];
    return Q.lang==='en'?info.en:info.title;
  }
  function courseOptions(value,all=false){
    const table=directory(), entries=Object.entries(table);
    const titles=entries.map(([k])=>courseName(k,table));
    const pairs=entries.map(([k,c],i)=>{
      const t=titles[i],bank=Q.catalog.courses[c.banks[0]];
      return [k,titles.indexOf(t)!==titles.lastIndexOf(t)?t+' · '+bank.code+' · '+bank.id:t];
    });
    if(all) pairs.unshift(['',tr('全部课程','All courses')+' · '+entries.length]);
    return options(pairs,value);
  }
  const courseFor=q=>q && Object.entries(directory()).find(([,c])=>c.banks.includes(q.bank))?.[0];
  const desk=()=>Q.store.pref('examDesk',{});
  const write=(key,value)=>Q.store.setExamEntry(key,value);
  const score=n=>n+tr(' 分',' pt');
  const count=n=>n+tr(' 题',' questions');
  const type=t=>t.startsWith('pde-')?t.slice(4):Q.t('type.'+t);
  const unique=list=>Array.from(new Set(list));
  const wrong=q=>Q.store.isWrong(Q.store.stat(q.key));
  const flag=(kind,key)=>!!desk()[kind+':'+key];
  const title=id=>(courseName(id)+' · '+tr('练习卷','Practice')).slice(0,100);
  const cart=id=>desk()['cart:'+id]||{course:id,title:title(id),items:[]};
  const batch=6;
  let dialog,s;
  const $=css=>dialog.querySelector(css);
  const btn=(action,label,arg='',on=false,disabled=false)=>
    `<button type="button" data-exam="${action}" data-x="${h(arg)}" class="btn btn--sm ${on?'btn--solid':'btn--ghost'}"${disabled?' disabled':''}>${h(label)}</button>`;
  const options=(pairs,value)=>pairs.map(([key,label])=>
    `<option value="${h(key)}"${String(value)===String(key)?' selected':''}>${h(label)}</option>`).join('');
  const select=(name,label,pairs,value)=>`<select aria-label="${label}" data-filter="${name}">${options([['',label],...pairs],value)}</select>`;
  const hint=text=>'<p class="exam-hint">'+h(text)+'</p>';
  const summary=items=>count(items.length)+' · '+score(m.total(items));
  const blank=()=>({paper:'',topic:'',type:'',difficulty:'',status:'',search:''});
  const marks=(id,key)=>{
    const fav=flag('fav',key),known=flag('know',key),added=cart(id).items.some(x=>x.key===key);
    return btn('fav',fav?tr('★ 已收藏','★ Saved'):tr('☆ 收藏','☆ Save'),key,fav)
      +btn('know',known?tr('✓ 已掌握','✓ Mastered'):tr('标记掌握','Master'),key,known)
      +btn('add',added?tr('移出组卷篮','Remove'):tr('＋ 组卷篮','＋ Basket'),key,added);
  };

  function entry(name) {
    const q=name==='quiz' && !location.hash.startsWith('#quiz/')?Q.quiz.current():name==='detail'?Q.catalog.question(Q.ui.detail?.key||''):null;
    const id=courseFor(q);
    if(id) return `<div class="exam-entry row" data-bank="${h(id)}">${marks(id,q.key)}${btn('open',tr('试卷与题单','Papers & lists'),id)}${canVote(id)?btn('hard-detail',tr('难题标记','Difficulty mark'),q.key):''}</div>`;
    if(!['home','search','wrong'].includes(name) && !(name==='quiz'&&!q)) return '';
    const table=directory();
    if(!Object.keys(table).length) return '';
    const pinned=unique([...(Q.ui.selected||[]).map(bank=>courseFor({bank})).filter(Boolean).slice(0,1),'real','ode','pde']).filter(k=>table[k]);
    return '<div class="exam-entry row"><strong>'+tr('试卷与题单','Papers & lists')+'</strong>'+
      pinned.map(c=>btn('open',courseName(c,table),c)).join('')+
      btn('boards',name==='wrong'?tr('高频错题榜','Most marked'):tr('知识点 & 榜单','Topics & charts'),
        (name==='wrong'?'hard':'map')+':'+(pinned[0]||Object.keys(table)[0]))+
      '<select data-exam-course aria-label="'+tr('全部课程','All courses')+'">'+courseOptions('',true)+'</select></div>';

  }

  const names=()=>({papers:tr('试卷库','Papers'),topics:tr('知识点 & 榜单','Topics & charts'),browse:tr('自由浏览','Browse'),
    lists:tr('我的题单','My lists'),cart:tr('组卷篮','Basket')+' '+cart(s.course).items.length});
  const saved=()=>Object.entries(desk()).filter(([key,v])=>key.startsWith('set:')&&v.course===s.course);
  const sources=()=>Object.values(Q.catalog.courses).filter(c=>c.local||c.offlineImport||c.remote==='private');
  const paperName=id=>s.papers[id]?.title || tr('专项练习','Extra practice');

  // The public examples use the built-in PDE course. Consume the link once,
  // without selecting another bank or changing the learner's saved setup.
  function openLinkedBoard(){
    const home=Q.omni?'#practice':'#home';
    const returning=location.hash===home+'/hard';
    if(!returning && (location.hash!==home || !location.search)) return;
    const url=new URL(location.href);
    const board=returning?'hard':url.searchParams.get('board');
    if(!['past','hard'].includes(board) || !builtIn('pde')) return;
    url.hash=home;
    url.searchParams.delete('board');
    history.replaceState(history.state,'',url.href);
    if(!document.querySelector('dialog[open]')) return open('pde',board);
  }

  async function open(course,board='',questionKey=''){
    if(!dialog){
      dialog=document.createElement('dialog');
      dialog.className='exam-desk';
      dialog.setAttribute('aria-label',tr('试卷与题单','Papers and lists'));
      document.body.append(dialog);
      dialog.addEventListener('close',()=>{
        if(dialog.open) return;
        s=null; dialog.replaceChildren();
        refreshEntry();
      });
      dialog.addEventListener('keydown',e=>{
        e.stopPropagation();
        if(s?.tab!=='browse'||!s.focus||e.target.matches('input,select,textarea')||e.altKey||e.metaKey||e.ctrlKey) return;
        const delta=({'ArrowLeft':-1,'ArrowRight':1})[e.key];
        if(delta){ e.preventDefault(); move(delta); }
      });
      dialog.addEventListener('change',onChange);
      dialog.addEventListener('input',onInput);
      window.addEventListener('hashchange',()=>dialog.close());
    }
    const session=s={course,tab:board?'topics':'papers',board:board||'map',filters:blank(),page:0,focus:false,solutions:new Set(),rows:new Map(),savedKey:'',index:0};
    dialog.innerHTML=hint(tr('正在载入课程…','Loading…'))+btn('close',tr('关闭','Close'));
    if(!dialog.open) dialog.showModal();
    try{
      const info=directory()[course];
      await Q.catalog.loadMany(info.banks);
      if(s!==session) return;
      if(Q.catalog.loadFigures) await Promise.all(info.banks.filter(id=>Q.catalog.banks[id]?.figuresState==='idle' || Q.catalog.banks[id]?.figuresState==='failed').map(id=>Q.catalog.loadFigures(id)));
      if(s!==session) return;
      Object.assign(s,m.describe(course,Q.catalog.banks,info,type));
      for(const r of s.base) s.rows.set(r.q.key,r);
      const ids=unique([...saved().map(([,v])=>v),cart(course)].flatMap(v=>v.items.map(i=>i.key.split(':')[0])));
      for(const c of sources().filter(c=>ids.includes(c.id)&&!info.banks.includes(c.id))) {
        const bank=await Q.catalog.load(c.id);
        if(s!==session) return;
        if(bank) register(bank);
      }
      if(questionKey) return focusKey(questionKey);
      draw();
    }catch(err){
      if(s===session) dialog.innerHTML=hint(tr('课程载入失败，请检查题库。','Check course availability.')+' '+err.message)+btn('close',tr('关闭','Close'));
    }
  }
  function register(bank){
    for(const q of bank.questions) {
      const topics=unique([q.topic,...q.tags].filter(Boolean));
      s.rows.set(q.key,{q,topics:topics.length?topics:[tr('未分类','Other')],section:q.section||type(q.type),paper:'user',points:null});
    }
  }
  function refreshEntry(){
    const el=document.querySelector('#view .exam-entry[data-bank]');
    if(el) el.outerHTML=entry(Q.ui.detail&&location.hash==='#detail'?'detail':'quiz');
  }
  function notice(message){
    if(!dialog?.open||!$('.exam-message')) return;
    $('.exam-message').textContent=message;
  }
  function draw(keep=false,message=''){
    const top=keep?$('.exam-content')?.scrollTop:0;
    const activeControl=document.activeElement?.closest('.exam-desk [data-exam]')?.dataset;
    const active=s.tab==='preview'?'cart':s.tab;
    const body={papers:library,topics:topics,browse:browse,lists:lists,cart:basket,preview:preview}[s.tab]();
    dialog.innerHTML=`<header class="exam-head row"><select aria-label="${tr('课程','Course')}" data-course>${courseOptions(s.course)}</select>
      <nav class="row">${Object.entries(names()).map(([id,title])=>btn('tab',title,id,id===active)).join('')}</nav>
      ${btn('close',tr('关闭 ×','Close ×'))}</header><div role="status" class="exam-message"></div><div class="exam-content" tabindex="-1"><div class="exam-body">${body}</div></div>`;
    if(activeControl) {
      const control=[...dialog.querySelectorAll('[data-exam]')].find(el=>
        el.dataset.exam===activeControl.exam && el.dataset.x===activeControl.x && !el.disabled);
      (control || $('.exam-content')).focus({preventScroll:true});
    }
    $('.exam-content').scrollTop=top||0;
    notice(message);
    if((s.tab==='browse' || (s.tab==='topics'&&s.board==='hard')) && canVote(s.course) && !s.hard && !s.failed && !s.loading) loadHard();
    if(s.tab==='preview') media.preview($('.exam-pages'),cart(s.course),s.rows,s.answers).catch(err=>notice(err.message));
  }
  function go(tab,message=''){ s.tab=tab;draw(false,message); }
  function explore(filters={},savedKey='',focus=false){
    Object.assign(s,{filters:{...blank(),...filters},savedKey,page:0,index:0,focus});
    go('browse');
  }
  function breakdown(items){
    const sections=[];
    for(const item of items){
      if(sections.at(-1)?.name!==item.section) sections.push({name:item.section,items:[]});
      sections.at(-1).items.push(item);
    }
    return `<details class="exam-breakdown"><summary>${tr('查看分值分布','Points by section')}</summary>
      ${sections.map(({name,items})=>`<div><span>${h(name)} · ${count(items.length)}</span><strong>${score(m.total(items))}</strong></div>`).join('')}</details>`;
  }
  function card(id,doc,kind,description){
    const built=!!s.papers[id];
    return `<section class="panel exam-card"><div class="exam-label">${h(kind)}</div><h3>${h(doc.title)}</h3>
      <strong>${summary(doc.items)}</strong>${description?hint(description):''}${breakdown(doc.items)}
      <div class="row">${btn('read',tr('浏览','Browse'),id,true)}${btn('use',tr('装入组卷篮','Load basket'),id)}
      ${btn('practice',tr('按题型练习','Practise by type'),id)}${built?'':btn('delete',tr('删除','Delete'),id)}</div></section>`;
  }
  function documentFor(id){
    const p=s.papers[id];
    if(!p) return id?desk()[id]:cart(s.course);
    return {course:s.course,title:(courseName(s.course)+' · '+p.title).slice(0,100),items:s.base.filter(r=>r.paper===id).map(m.choice)};
  }
  function library(){
    const docs=Object.entries(s.papers);
    const past=[...docs.filter(([,p])=>p.past),...saved().filter(([,v])=>v.year)].sort((a,b)=>b[1].year-a[1].year);
    function section(title,entries,kind){
      if(!entries.length) return '';
      return '<h2>'+title+'</h2><div class="exam-grid">'+entries.map(([id,p])=>
        card(id,documentFor(id),kind(p),p.source)).join('')+'</div>';
    }
    const credit=s.course==='pde'?'<p class="exam-hint"><a href="https://andyrong921.github.io/ouc-pde-question-bank/" target="_blank" rel="noopener noreferrer">'+
      tr('来源 · AndyRong921 《数学物理方程》历年真题库','Source · AndyRong921 · OUC PDE')+'</a> · '+
      tr('保留原站解析与勘误。2016 秋季 B 卷按原标分合计 99 分。','Includes original errata. Autumn 2016 B totals 99 as listed.')+'</p>':'';
    const extra=s.base.filter(r=>r.paper==='extra').length;
    const personal=sources(), years=unique(past.map(([,v])=>v.year));
    return `<div class="row"><h2>${tr('历年试卷','Past papers')}</h2>${btn('archive',tr('＋ 收录历年卷','＋ Archive paper'))}
      ${years.length>1?select('year',tr('全部年份','All years'),years.map(y=>[y,y]),s.archiveYear):''}</div>
      ${credit}${past.length?'<div class="exam-grid">'+past.filter(([,v])=>!s.archiveYear||v.year===s.archiveYear).map(([id,d])=>d.past?card(id,documentFor(id),tr('历年真题','Past paper'), 'AndyRong921 · OUC'):card(id,d,d.year+tr(' · 自录，未核验',' · User supplied'),d.source)).join('')+'</div>':
        hint(tr('暂无核验过的历年原卷。可从个人题库选题，核对顺序与分值后，按年份和出处收录。','No verified past papers yet. Import your own bank, check order and marks, then record the year and source.'))}
      ${personal.length?`<div class="row"><select id="exam-import" aria-label="${tr('个人题库','My banks')}">${options(personal.map(c=>[c.id,c.code+' · '+c.title]))}</select>${btn('import',tr('从个人题库装卷','Load my bank'))}</div>`:''}
      ${section(tr('模拟卷','Mock papers'),docs.filter(([,p])=>!p.past&&!p.practice),p=>p.year+p.term+tr(' · 模拟',' · Mock'))}
      ${section(tr('练习卷','Practice papers'),docs.filter(([,p])=>p.practice),()=>tr('按题库顺序编排 · 每题暂定 5 分','Bank order · 5 points each by default'))}
      <div class="row exam-bar">${extra?btn('extra',tr('专项练习','Extra practice')+' · '+count(extra)):''}
      ${btn('all',tr('浏览全部','All questions')+' · '+count(s.base.length))}</div>`;
  }
  function lists(){
    const docs=saved().filter(([,v])=>!v.year);
    return `<div class="row"><h2>${tr('我的题单','My lists')}</h2>${btn('status',tr('收藏','Saved')+' '+s.base.filter(r=>flag('fav',r.q.key)).length,'fav')}
      ${btn('status',tr('已掌握','Mastered')+' '+s.base.filter(r=>flag('know',r.q.key)).length,'know')}
      ${btn('status',tr('错题','Mistakes')+' '+s.base.filter(r=>wrong(r.q)).length,'wrong')}</div>
      ${hint(tr('在组卷篮中选题、调整顺序和分值，再存为独立题单。','Save a copy of your basket to keep the order and points.'))}
      <div class="exam-grid">${docs.map(([id,d])=>card(id,d,courseName(s.course),'')).join('')}</div>
      <div class="row exam-bar">${btn('tab',tr('前往组卷篮','Open basket'),'cart',true)}</div>`;
  }
  // Only an explicit mark on a built-in question contributes. Local answers,
  // private banks, favourites and the practice mistake flag stay separate.
  function builtIn(course){
    return !!directory()[course]?.banks.every(id=>{
      const c=Q.catalog.courses[id];
      return c?.bank && !c.remote && !c.local && !c.offlineImport;
    });
  }
  function canVote(course){
    return !!Q.community?.uid?.() && builtIn(course);
  }
  function focusKey(key){
    const index=s.base.findIndex(r=>r.q.key===key);
    if(index<0) return notice(tr('原题已变更，请重新打开课程。','Question not found. Reopen the course.'));
    Object.assign(s,{filters:blank(),savedKey:'',index,page:Math.floor(index/batch),focus:true});
    go('browse');
  }
  function contribution(){
    if(s.failed) return hint(tr('无法确认难题标记。请刷新后再试。','Could not check marks. Refresh to retry.'))+
      btn('rank-refresh',tr('刷新标记','Refresh marks'),'',false,s.loading);
    return hint(tr('标为难题会计入匿名榜。每人每题计一次，满 3 人才上榜，可随时撤销。','Difficulty marks count towards the anonymous chart. One per person, shown from 3 people. You can undo a mark at any time.'));
  }
  function hardLabel(key){
    return s.hard?.mine.has(key)?tr('取消难题标记','Unmark difficult'):tr('标为难题','Mark difficult');
  }
  function hardButton(row){
    if(!canVote(s.course)||row.paper==='user') return '';
    const key=row.q.key;
    return `<button type="button" data-exam="hard" data-x="${h(key)}" class="btn btn--sm exam-hard"
      aria-pressed="${!!s.hard?.mine.has(key)}" ${!s.hard||s.loading||s.failed?'disabled':''}>${hardLabel(key)}</button>`;
  }
  function updateHard(){
    if(s.tab==='topics'&&s.board==='hard') return draw(true);
    if(s.tab!=='browse') return;
    const note=$('.exam-contribution');
    if(note) note.innerHTML=contribution();
    // Keep the search input, caret and any open solution intact during fetch.
    if(s.filters.status==='hard'&&!s.loading) $('#exam-results').innerHTML=results();
    for(const button of dialog.querySelectorAll('.exam-hard')){
      const key=button.dataset.x;
      button.textContent=hardLabel(key);
      button.setAttribute('aria-pressed',String(!!s.hard?.mine.has(key)));
      button.disabled=!!(s.loading||s.failed||!s.hard);
    }
  }
  async function loadHard(key){
    if(s.loading||!canVote(s.course)) return;
    const session=s, uid=Q.community.uid(), course=s.course;
    if(key && (!s.hard||s.failed||!s.base.some(r=>r.q.key===key))) return;
    const marked=key && !s.hard.mine.has(key);
    s.loading=true;
    updateHard();
    let result;
    try{
      const {request}=Q.community.rankingApi();
      const data=await (key?request('exam/difficult',{course,key,marked}):
        request('exam/difficult?course='+encodeURIComponent(course)));
      const publicRows=new Map(session.base.map(r=>[r.q.key,r]));
      const items=data.items.filter(i=>publicRows.has(i.key)&&Number.isSafeInteger(i.count)&&i.count>=3)
        .slice(0,20).map(i=>({row:publicRows.get(i.key),count:i.count}));
      result={items,mine:new Set(data.mine.filter(k=>publicRows.has(k)))};
    }catch{ /* Do not assume a timed-out write failed. Re-read before toggling again. */ }
    if(s!==session || !dialog.open || Q.community.uid()!==uid) return;
    s.loading=false;
    s.failed=!result;
    if(result) s.hard=result;
    updateHard();
    if(result && key && s.tab==='browse') notice(marked?tr('已标为难题，可在匿名榜查看我的标记。','Marked difficult. See your marks on the chart.'):
      tr('难题标记已撤销。','Difficulty mark removed.'));
  }
  function topics(){
    const tabs=[['map',tr('知识点','Topics')],['hard',tr('高频错题榜 Top 20','Most marked · Top 20')],
      ['past',tr('历年高频真题 Top 20','Recurring questions · Top 20')]];
    return `<div class="exam-boards" role="group" aria-label="${tr('知识点与榜单','Topics and charts')}">
      ${tabs.map(([id,label])=>`<button type="button" data-exam="board" data-x="${id}" aria-pressed="${s.board===id}">${h(label)}</button>`).join('')}
      </div>${s.board==='map'?topicMap():ranking()}`;
  }
  function ranked(){
    if(s.board==='past') return s.recurring??=m.frequent(s.base,s.papers);
    return s.hard?.items || [];
  }
  function basketContents(){
    const contents=new Set();
    for(const {key} of cart(s.course).items){
      const row=s.rows.get(key);
      if(row) contents.add(m.identity(row));
    }
    return contents;
  }
  function appendRanked(key){
    const contents=basketContents(), rows=[];
    for(const {row} of ranked()){
      if(key && row.q.key!==key) continue;
      const fragment=m.identity(row);
      if(!contents.has(fragment)){
        rows.push(row);
        contents.add(fragment);
      }
    }
    if(rows.length) merge(rows);
    const message=rows.length?tr('已追加 '+rows.length+' 题，保留原有顺序和分值。','Added '+rows.length+'. Existing order and marks kept.'):
      tr('题目已在组卷篮中。','Already in your basket.');
    if(key) draw(true,message);
    else go('cart',message);
  }
  function ranking(){
    const past=s.board==='past', archived=Object.values(s.papers).filter(p=>p.past).length;
    const headline=past?tr('历年高频真题','Recurring questions'):tr('匿名高频错题榜','Most marked difficult');
    const intro=past?tr('按相同原题出现的不同真题卷数排序。每卷只计一次，至少出现两次。已核验 '+archived+' 套原卷。',
      'Ranked by distinct past papers. Identical questions must occur in at least two papers. '+archived+' verified papers.'):
      tr('统计本课程中主动标为难题的人数。同一账户只计一次，满 3 人才展示。榜单隐藏个人信息，答错不自动计入。',
      'Only voluntary marks count, once per account. A question needs 3 people. No names or automatic votes from incorrect answers.');
    let head=`<div class="exam-rank-head"><h2>${headline} <small>Top 20</small></h2>${hint(intro)}</div>`;
    if(!past){
      if(!builtIn(s.course)) return head+hint(tr('匿名榜仅用于内置题库，个人题库不参与。','Charts are limited to built-in banks. Private questions stay private.'));
      if(!canVote(s.course)) return head+hint(tr('登录云端工作区后即可查看和标记难题。访客和离线空间可浏览历年榜。','Sign in to the online workspace to see and mark difficult questions. Past papers are available offline.'))+
        (Q.community?.rankingApi?.().hosted?btn('rank-signin',tr('前往登录','Sign in'),'',true):'');
      head+='<div class="row exam-rank-actions">'+btn('rank-refresh',s.loading?tr('更新中…','Updating…'):tr('刷新','Refresh'),'',false,s.loading)+
        (s.hard&&!s.failed?btn('status',tr('我的难题','My marks')+' · '+s.hard.mine.size,'hard',false,!s.hard.mine.size):'')+
        btn('all',tr('去标记难题','Browse and mark'))+'</div>';
      if(s.loading||!s.hard&&!s.failed) return head+hint(tr('正在读取匿名统计…','Loading totals…'));
      if(s.failed) return head+hint(tr('榜单暂时不可用。请检查连接并刷新。','Chart unavailable. Check your connection and refresh.'));
    }
    const list=ranked();
    if(!list.length) return head+'<div class="panel exam-empty">'+
      (past?tr('本课程还没有跨卷重复的真题。模拟卷、练习卷与个人收录的试卷不计入。','No recurring questions yet. Mock, practice and personal papers are excluded.'):
        tr('还没有题目达到上榜人数。你可以在「自由浏览」中标记难题。','No question has enough marks yet. Use Browse to mark a question.'))+
      '</div>';
    const inCart=basketContents();
    const remaining=list.some(({row})=>!inCart.has(m.identity(row)));
    return head+`<div class="row exam-bar"><strong>${count(list.length)}</strong>
      ${btn('rank-all',remaining?(past?tr('上榜真题全部加入组卷篮','Add all to basket'):tr('上榜难题全部加入组卷篮','Add all to basket')):tr('全部已入篮 · 查看','All added · View basket'),'',true)}
      <span>${tr('按排名追加，相同题目自动跳过。','Append in chart order. Duplicates are skipped.')}</span></div>
      <ol class="exam-ranks">${list.map(({row,count:n,occurrences},i)=>{
        const {q}=row, exists=inCart.has(m.identity(row));
        const metric=past?tr(n+' 套卷',n+' papers'):tr(n+' 人标记',n+' people');
        const refs=(occurrences||[row]).map(r=>btn('rank-read',paperName(r.paper)+' · '+(r.number?'#'+r.number:r.q.id),r.q.key)).join('');
        return `<li class="exam-rank-row" data-key="${h(q.key)}">
          <span class="exam-place">${String(i+1).padStart(2,'0')}</span>
          <div class="exam-rank-main"><div class="row exam-label"><strong>${metric}</strong>
          <progress aria-label="${h(metric)}" max="${list[0].count}" value="${n}"></progress>
          <span>${h(row.topics[0]||row.section)}</span></div>
          ${media.prompt(q)}<div class="row exam-sources">${refs}</div></div>
          ${btn('rank-add',exists?tr('已入篮','Added'):tr('＋ 组卷篮','＋ Basket'),q.key,false,exists)}
        </li>`;
      }).join('')}</ol>`;
  }
  function topicMap(){
    return `<h2>${tr('知识点','Topics')} · ${s.topics.length}</h2>
    ${hint(tr('同一题可以关联多个知识点。掌握数来自手动标记，错题按练习记录统计。','Questions may cover several topics. Mastery is manual. Mistakes come from practice.'))}
    <div class="exam-grid">${s.topics.map(name=>{
      const rows=s.base.filter(r=>r.topics.includes(name));
      const done=rows.filter(r=>flag('know',r.q.key)).length;
      return `<button type="button" class="panel exam-topic" data-exam="topic" data-x="${h(name)}">
        <strong>${h(name)}</strong><span>${count(rows.length)} · ${unique(rows.map(r=>r.q.bank)).length} ${tr('个题库','banks')}</span>
        <progress max="${rows.length}" value="${done}"></progress><small>${tr('掌握','Mastered')} ${done}/${rows.length} · ${tr('错题','Mistakes')} ${rows.filter(r=>wrong(r.q)).length}</small></button>`;
    }).join('')}</div>`;
  }
  function pool(){
    if(!s.savedKey) return s.base;
    return (desk()[s.savedKey]?.items||[]).map(i=>({...s.rows.get(i.key),section:i.section,points:i.points})).filter(r=>r.q);
  }
  function filtered(){
    const f=s.filters, search=f.search.trim().toLowerCase();
    return pool().filter(({q,paper,topics,section,kind})=>{
      if(f.paper && paper!==f.paper || f.type && (kind||q.type)!==f.type || f.topic && !topics.includes(f.topic) ||
         f.difficulty && String(q.difficulty)!==f.difficulty) return false;
      if(f.status && !({wrong:wrong(q),unseen:!Q.store.stat(q.key)?.a,learning:!flag('know',q.key),
        hard:s.hard?.mine.has(q.key),fav:flag('fav',q.key),know:flag('know',q.key)})[f.status]) return false;
      return !search||[q.id,q.question,q.topic,section,...topics,...q.tags].join(' ').toLowerCase().includes(search);
    });
  }
  function browse(){
    const f=s.filters,rows=pool();
    const statuses=[['fav',tr('收藏','Saved')],['know',tr('已掌握','Mastered')],['learning',tr('未掌握','Learning')],['wrong',tr('错题','Mistakes')],['unseen',tr('未做','Unseen')]];
    if(canVote(s.course)) statuses.push(['hard',tr('我标记的难题','Marked difficult')]);
    return `<div class="row exam-filter" ${s.focus?'hidden':''}>${s.savedKey?'<strong>'+h(desk()[s.savedKey]?.title)+'</strong>':select('paper',tr('全部来源','All sources'),unique(rows.map(r=>r.paper)).map(id=>[id,paperName(id)]),f.paper)}
      ${select('topic',tr('全部知识点','All topics'),unique(rows.flatMap(r=>r.topics)).map(t=>[t,t]),f.topic)}
      ${select('type',tr('全部题型','All types'),unique(rows.map(m.kind)).map(t=>[t,type(t)]),f.type)}
      ${select('difficulty',tr('全部难度','Difficulty'),unique(rows.map(r=>r.q.difficulty)).sort().map(d=>[d,d?'★ '+d:tr('未标注','Unrated')]),f.difficulty)}
      ${select('status',tr('全部状态','All states'),statuses,f.status)}
      <input type="search" id="exam-search" value="${h(f.search)}" aria-label="${tr('搜索','Search')}" placeholder="${tr('题号或关键词','ID or keyword')}">${btn('all',tr('重置','Reset'))}</div>
      ${canVote(s.course)?'<div class="exam-contribution">'+contribution()+'</div>':''}<div id="exam-results">${results()}</div>`;
  }
  function results(){
    const rows=filtered(), n=rows.length;
    if(!n) return hint(tr('没有匹配的题目，请调整筛选条件。','No matches. Adjust the filters.'))+btn('all',tr('浏览全部','All questions'));
    s.index=Math.min(s.index,n-1);
    s.page=Math.min(s.page,Math.ceil(n/batch)-1);
    const start=s.focus?s.index:s.page*batch, end=Math.min(n,start+(s.focus?1:batch));
    const pager=btn('move','← '+tr(s.focus?'上一题':'上一页','Prev'),'-1',false,start===0)+
      '<strong>'+(start+1)+(end>start+1?'–'+end:'')+' / '+n+'</strong>'+btn('move',tr(s.focus?'下一题':'下一页','Next')+' →','1',false,end===n);
    return `<div class="row exam-bar">${pager}${btn('toggle',s.focus?tr('返回列表','List'):tr('单题专注','Focus'))}
      ${btn('all-add',tr('筛选结果入篮','Add matches'))}${btn('practice',tr('按题型练习','Practise by type'),'filtered')}</div>
      <div class="${s.focus?'exam-focus':''}">${rows.slice(start,end).map((r,i)=>question(r,start+i)).join('')}</div>`;
  }
  function question(r,index){
    const {q}=r, stats=Q.store.stat(q.key), shown=s.solutions.has(q.key);
    const source=r.paper==='user'?Q.catalog.banks[q.bank].code:paperName(r.paper);
    return `<article class="panel exam-question" data-question="${h(q.key)}"><div class="row exam-label">${h(source)} · ${h(q.id)} · ${h(r.section)} · ${r.points?score(r.points):tr('自定分值','Custom marks')}
      ${stats?' · '+tr('答对','Correct')+' '+stats.c+'/'+stats.a:''}${wrong(q)?' · '+tr('错题','Mistake'):''}
      ${s.focus?'':btn('focus',tr('专注','Focus'),index)}</div>${media.prompt(q)}
      <div class="row exam-tags">${r.topics.map(t=>btn('topic',t,t)).join('')}</div>
      ${shown?media.solution(q):''}<div class="row">${btn('answer',shown?tr('收起解析','Hide'):tr('答案与解析','Solution'),q.key,true)}
      ${marks(s.course,q.key)}${hardButton(r)}</div></article>`;
  }
  function move(delta){
    const n=filtered().length;
    if(s.focus) s.index=Math.min(Math.max(0,s.index+delta),Math.max(0,n-1));
    else s.page=Math.min(Math.max(0,s.page+delta),Math.max(0,Math.ceil(n/batch)-1));
    draw();
  }
  function put(items,name=cart(s.course).title){
    write('cart:'+s.course,{course:s.course,title:name,items});
  }
  function merge(rows){
    const items=cart(s.course).items.slice();
    const keys=new Set(items.map(i=>i.key));
    for(const r of rows) if(!keys.has(r.q.key)){items.push(m.choice(r));keys.add(r.q.key);}
    if(items.length>200) throw Error(tr('一次最多装入 200 题，请先按卷别或知识点筛选。','Filter by paper or topic to add up to 200 questions.'));
    put(items);
  }
  function candidates(){
    const rows=s.filtered?filtered():s.base;
    return rows.filter(r=>(!s.buildTopic||r.topics.includes(s.buildTopic)) &&
      (!s.buildDifficulty||String(r.q.difficulty)===s.buildDifficulty));
  }
  function quotaRows(){
    const defaults={true_false:[5,2],single_choice:[5,3],fill_blank:[3,5],numeric:[2,5],short_answer:[2,10],essay:[3,10]};
    if(s.course==='ode') Object.assign(defaults,{short_answer:[3,10],fill_blank:[1,5]});
    const pool=candidates();
    return unique(s.base.map(m.kind)).map(t=>{
      const available=new Set(pool.filter(r=>m.kind(r)===t).map(m.identity)).size;
      const [count,points]=defaults[t]||({'pde-简答题':[3,3],'pde-解答题':[5,6],'pde-计算题':[3,10],'pde-证明题':[2,10],'pde-综合题':[1,11],multiple_choice:[3,4]})[t]||[1,5];
      return {type:t,count:Math.min(count,available),points};
    });
  }
  const numberInput=(label,value,min,max,attr)=>`<input type="number" aria-label="${h(label)}" value="${value}" min="${min}" max="${max}" step="1" ${attr} required>`;
  function builder(){
    s.quotas??=quotaRows();
    return `<details class="panel exam-builder"${s.build?' open':''}><summary>${tr('智能组卷','Generate paper')}</summary>
      <div class="row exam-bar"><label><input type="checkbox" id="exam-filtered" ${s.filtered?'checked':''}> ${tr('沿用浏览筛选','Use browse filters')} (${filtered().length})</label>
      <label><input type="checkbox" id="exam-weak" ${s.weak===false?'':'checked'}> ${tr('优先错题和未掌握题','Prefer mistakes and unmastered questions')}</label></div>
      <div class="row exam-bar">
        ${select('buildTopic',tr('全部知识点','All topics'),s.topics.map(t=>[t,t]),s.buildTopic)}
        ${select('buildDifficulty',tr('全部难度','Difficulty'),unique(s.base.map(r=>r.q.difficulty)).sort().map(d=>[d,d?'★ '+d:tr('未标注','Unrated')]),s.buildDifficulty)}
        <span>${tr('可选','Available')} ${count(candidates().length)}</span></div>
      <div class="exam-quotas"><b>${tr('题型','Type')}</b><b>${tr('题数','Count')}</b><b>${tr('每题分值','Points each')}</b>
      ${s.quotas.map((q,i)=>`<span>${type(q.type)}</span>${['count','points'].map(k=>numberInput(type(q.type)+' '+(k==='count'?tr('题数','Count'):tr('分值','Points')),q[k],k==='count'?0:1,k==='count'?200:1000,'data-quota="'+i+'" data-field="'+k+'"')).join('')}`).join('')}</div>
      <div class="row exam-bar"><strong id="exam-expected">${expected()}</strong>${btn('generate',tr('生成试卷','Generate'),'',true)}</div>
      ${hint(tr('按题型抽取，优先覆盖不同知识点。题量不足时保留原组卷篮。','Varies topic coverage. The basket stays intact if a quota cannot be met.'))}</details>`;
  }
  function expected(){
    return count(s.quotas.reduce((a,q)=>a+q.count,0))+' · '+score(s.quotas.reduce((a,q)=>a+q.points*q.count,0));
  }
  function basket(){
    const doc=cart(s.course), list=doc.items;
    return `${builder()}<div class="row exam-bar"><h2>${summary(list)}</h2>${btn('tab',tr('继续选题','Add questions'),'browse')}
      ${list.length?btn('clear',tr('清空','Clear')):''}</div>
      ${!list.length?hint(tr('从试卷库装入一套试卷，或在浏览时逐题加入。','Load a paper or add questions while browsing.')):`
      <div class="row"><input id="exam-title" maxlength="100" aria-label="${tr('试卷名称','Paper title')}" value="${h(doc.title)}">
        ${btn('save',tr('存为题单','Save list'))}${btn('archive',tr('收录历年卷','Archive'))}
        ${btn('practice',tr('按题型练习','Practise by type'))}${btn('preview',tr('A4 预览与导出','Preview & PDF'),'',true)}</div>
      ${hint(tr('可改分值与分组，换题优先选同知识点、同题型。无原始分值的题默认 5 分。','Edit sections and points. Replacement prefers matching topics of the same type. Unscored questions start at 5 pt.'))}
      ${s.archive?`<div class="panel exam-archive"><div class="row">${numberInput(tr('年份','Year'),s.year||new Date().getFullYear(),1900,2100,'id="exam-year"')}
        <input id="exam-source" aria-label="${tr('出处','Source')}" placeholder="${tr('出处、学期与考试名称','Source, term and exam')}" value="${h(s.source||'')}" maxlength="160">
        ${btn('record',tr('保存自录卷','Save paper'),'',true)}${btn('archive',tr('取消','Cancel'))}</div>
        ${hint(tr('请核对题目和原始分值。自录卷以题库引用保存，删除原题库会影响使用。','Verify all marks. Saved references require the source bank.'))}</div>`:''}
      <div class="exam-items">${list.map((item,i)=>{
        const q=s.rows.get(item.key)?.q;
        return `<section class="exam-item panel"><div class="row"><strong>${i+1} · ${h(q?.id||item.key)}</strong>
          <input data-section="${i}" maxlength="120" aria-label="${i+1} ${tr('分组','Section')}" value="${h(item.section)}">
          <label>${numberInput((i+1)+' '+tr('分值','Points'),item.points,1,1000,'data-score="'+i+'"')} ${tr('分','pt')}</label>
          ${btn('up','↑',i,false,!i)}${btn('down','↓',i,false,i===list.length-1)}${btn('swap',tr('换题','Swap'),i,false,!q)}
          ${btn('remove',tr('移除','Remove'),i)}</div><div class="rich">${q?Q.rich(q.question)+media.figure(q):tr('原题库不可用，请恢复题库或移除该题。','Restore the missing bank or remove this question.')}</div></section>`;
      }).join('')}</div>`}`;
  }
  function preview(){
    return `<div class="row exam-bar exam-tools">${btn('tab',tr('返回编辑','Edit'),'cart')}
      ${btn('mode',tr('空白卷','Blank'),'blank',!s.answers)}${btn('mode',tr('答案卷','Solutions'),'answers',s.answers)}
      ${btn('print',tr('打印 / 保存 PDF','Print / Save PDF'),'',true,true)}<span>${summary(cart(s.course).items)}</span></div>
      <div class="exam-pages"></div>`;
  }
  function generate(){
    if($('.exam-builder input:invalid')||s.quotas.reduce((n,r)=>n+r.count,0)>200)
      return notice(tr('请填写有效的整数，整卷不超过 200 题。','Use whole numbers, up to 200 questions.'));
    const {items,missing}=m.pick(candidates(),s.quotas,{
      priority:({q})=>s.weak===false?0:(wrong(q)?3:0)+(flag('know',q.key)?0:1)
    });
    if(missing.length) return notice(tr('可选题不足，还缺 ','Not enough questions. Missing ')+missing.map(x=>type(x.type)+' '+count(x.count)).join(' · '));
    if(!items.length) return notice(tr('至少选一题。','Select at least one question.'));
    replaceCart(items.map(i=>({...i,section:type(i.section)})),title(s.course));
  }
  function swap(items,i){
    const row=s.rows.get(items[i].key);
    const used=new Set(items.map(x=>s.rows.get(x.key)).filter(Boolean).map(m.identity));
    const candidates=s.base.filter(x=>m.kind(x)===m.kind(row)&&!used.has(m.identity(x)));
    const related=candidates.filter(x=>x.topics.some(t=>row.topics.includes(t)));
    const from=related.length?related:candidates;
    if(!from.length) return notice(tr('没有其他同题型题目。','No replacement of that type.'));
    const other=from[Math.floor(Math.random()*from.length)];
    items[i]={...items[i],key:other.q.key,section:other.section};
    put(items); draw(true);
  }
  function replaceCart(items,name){
    if(cart(s.course).items.length&&!confirm(tr('替换当前组卷篮？已存题单会保留。','Replace the basket? Saved lists are kept.'))) return;
    put(items,name);
    s.build=false;s.archive=false;
    go('cart');
  }
  function missing(items){
    if(items?.length&&items.every(i=>s.rows.has(i.key))) return false;
    notice(tr('无可用题目或原题库缺失，请先恢复题库。','No questions or missing bank. Restore the source first.'));
    return true;
  }
  function save(archive){
    const doc={...cart(s.course)};
    if(missing(doc.items)) return;
    if(archive){
      doc.year=Number($('#exam-year').value);
      doc.source=$('#exam-source').value.trim();
      if(!doc.source||!$('#exam-year').checkValidity()) return notice(tr('请填写年份与出处。','Enter a year and a source.'));
    }
    write('set:'+crypto.randomUUID(),doc);
    s.archive=false;s.source='';s.archiveYear=0;
    go(archive?'papers':'lists');
  }
  function practice(items){
    if(missing(items)) return;
    const keys=items.map(x=>x.key);
    const courses=unique(items.map(x=>s.rows.get(x.key).q.bank));
    dialog.close();
    Q.app.startRound({keys,courses,scope:'all',order:'seq',limit:0});
  }
  async function importBank(){
    const session=s;
    const bank=await Q.catalog.load($('#exam-import').value);
    if(s!==session) return;
    if(!bank||!bank.questions.length||bank.questions.length>200)
      return notice(tr('请选择 1–200 题的题库。较大的题库请在课程列表中分卷选择。','Select a bank with 1–200 questions or open a larger bank as a course.'));
    if(!directory()[s.course].banks.includes(bank.id)) register(bank);
    replaceCart(bank.questions.map(q=>m.choice(s.rows.get(q.key))),bank.title.slice(0,100));
  }
  function onInput({target:el}){
    if(el.id==='exam-search'){
      s.filters.search=el.value;
      s.page=s.index=0;
      $('#exam-results').innerHTML=results();
    }
    if(el.hasAttribute('data-quota')){
      s.quotas[el.dataset.quota][el.dataset.field]=Number(el.value);
      $('#exam-expected').textContent=expected();
    }
  }
  function onChange({target:el}){
    if(!s || !dialog.open) return;
    try{
      const d=el.dataset;
      if(el.hasAttribute('data-course')) return open(el.value,s.tab==='topics'?s.board:'');
      if(d.filter==='year'){s.archiveYear=Number(el.value);return draw();}
      if(d.filter==='buildTopic'||d.filter==='buildDifficulty'||el.id==='exam-filtered'){
        if(el.id==='exam-filtered') s.filtered=el.checked;
        else s[d.filter]=el.value;
        s.build=true; s.quotas=null;
        return draw(true);
      }
      if(d.filter){s.filters[d.filter]=el.value; s.page=s.index=0; return draw();}
      if(el.id==='exam-weak') s.weak=el.checked;
      if(el.id==='exam-year') s.year=el.value;
      if(el.id==='exam-source') s.source=el.value;
      if(el.id==='exam-title'||d.score!==undefined||d.section!==undefined){
        const doc=cart(s.course), items=doc.items.slice();
        if(!el.checkValidity()||!el.value.trim()){
          draw(true,tr('请填写名称和 1–1000 的整数分值。','Enter a name and whole points from 1 to 1000.'));
          return;
        }
        if(d.score!==undefined) items[d.score]={...items[d.score],points:Number(el.value)};
        if(d.section!==undefined) items[d.section]={...items[d.section],section:el.value.trim()};
        put(items,el.id==='exam-title'?el.value.trim():doc.title);
        $('.exam-bar h2').textContent=summary(items);
      }
    }catch(err){ draw(true,err.message); }
  }
  function mark(action,key,id){
    if(action==='add'){
      const items=cart(id).items.slice(),at=items.findIndex(x=>x.key===key);
      if(at>=0) items.splice(at,1);
      else {
        const rows=s&&dialog.open?pool():m.describe(id,Q.catalog.banks,directory()[id],type).base;
        const row=rows.find(x=>x.q.key===key);
        items.push(m.choice(row));
      }
      write('cart:'+id,{...cart(id),items});
    }else write(action+':'+key,flag(action,key)?null:true);
    if(s && dialog.open) draw(true);
    else refreshEntry();
  }
  async function action(button){
    const {exam:act,x}=button.dataset;
    if(act==='open') return open(x);
    if(act==='boards'){
      const [board,id]=x.split(':');
      return open(id,board);
    }
    if(act==='hard-detail') return open(button.closest('.exam-entry').dataset.bank,'',x);
    if(act==='close') return dialog.close();
    if(['fav','know','add'].includes(act)) {
      const id=button.closest('.exam-entry')?.dataset.bank || s.course;
      if(!s && act==='add') await Q.catalog.loadMany(directory()[id].banks);
      return mark(act,x,id);
    }
    const doc=cart(s.course),items=doc.items.slice(),i=Number(x);
    switch(act){
      case 'tab': return go(x);
      case 'board':
        s.board=x;
        return go('topics');
      case 'rank-signin':
        if(s.course==='pde') Q.community.rememberDifficultyChart();
        dialog.close();location.hash='#account';return;
      case 'rank-refresh': return loadHard();
      case 'rank-read': return focusKey(x);
      case 'rank-add': return appendRanked(x);
      case 'rank-all': return appendRanked();
      case 'hard': return loadHard(x);
      case 'topic': return explore({topic:x},s.savedKey&&s.tab==='browse'?s.savedKey:'');
      case 'extra': return explore({paper:'extra'});
      case 'all': return explore();
      case 'status': return explore({status:x});
      case 'read': if(!missing(documentFor(x).items)) explore(s.papers[x]?{paper:x}:{},s.papers[x]?'':x); return;
      case 'use': return replaceCart(documentFor(x).items,documentFor(x).title);
      case 'practice': return practice(x==='filtered'?filtered().map(m.choice):documentFor(x).items);
      case 'import': return importBank();
      case 'move': return move(i);
      case 'focus': s.index=i; s.focus=true; return draw();
      case 'toggle':
        if(s.focus) s.page=Math.floor(s.index/batch); else s.index=s.page*batch;
        s.focus=!s.focus;return draw();
      case 'answer':
        if(s.solutions.has(x)) s.solutions.delete(x); else s.solutions.add(x);
        return draw(true);
      case 'all-add': merge(filtered()); return go('cart');
      case 'save': return save(false);
      case 'archive':
        s.archive=s.tab!=='cart'||!s.archive;
        return go('cart',!items.length?tr('请先从个人题库或浏览页选题。','Add questions first.'):'');
      case 'record': return save(true);
      case 'delete':
        if(confirm(tr('删除这份记录？原题库不受影响。','Delete this list? The bank will be kept.'))){
          write(x,null); s.archiveYear=0; if(s.savedKey===x) s.savedKey=''; draw(true);
        }
        return;
      case 'generate': return generate();
      case 'preview':
        if(missing(items)) return;
        if(items.some(i=>{const q=s.rows.get(i.key).q;return q.figure&&!Q.catalog.figureSrc(q);}))
          return notice(tr('插图未载入，请重新打开课程后再导出。','Missing diagram. Reopen the course before printing.'));
        s.answers=false;return go('preview');
      case 'mode': s.answers=x==='answers'; return draw();
      case 'print': return media.print($('.exam-pages'));
      case 'swap': return swap(items,i);
      case 'up': case 'down':{
        const next=i+(act==='up'?-1:1);
        [items[i],items[next]]=[items[next],items[i]];
        break;
      }
      case 'remove':items.splice(i,1);break;
      case 'clear':
        if(!confirm(tr('清空当前组卷篮？','Clear this basket?'))) return;
        items.length=0;break;
      default:return;
    }
    put(items);draw(true);
  }
  document.addEventListener('change',e=>{
    if(!e.target.matches('.exam-entry [data-exam-course]')||!e.target.value) return;
    const id=e.target.value;
    e.target.value='';
    open(id);
  });
  document.addEventListener('click',e=>{
    const b=e.target.closest('.exam-entry [data-exam],.exam-desk [data-exam]');
    if(!b||b.disabled) return;
    if(s && $('.exam-builder')) s.build=$('.exam-builder').open;
    action(b).catch(err=>dialog?.open?notice(err.message):alert(err.message));
  });
  function close(){
    // Invalidate pending bank loads and blur handlers before the close event runs.
    s=null;
    dialog?.close();
    dialog?.replaceChildren();
  }
  function beforeRestore(next){
    // Basket controls refer to row indices. Never apply them to a replacement
    // basket, or interrupt an editor for an unrelated cloud note or answer.
    if(dialog?.open && JSON.stringify(desk())!==JSON.stringify(next)) close();
  }
  Q.exams={entry,openLinkedBoard,close,beforeRestore,activeBank:()=>s?.tab==='browse'?filtered()[s.focus?s.index:s.page*batch]?.q.bank:null};
})(window.QL);
