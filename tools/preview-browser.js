// Standalone demo only. No network, database, credentials or shared browser storage.
(function (root) {
  'use strict';
  const {directory,template,logic}=root.demoAssets;
  const accounts={
    student:{uid:'000000002',username:'林同学',owner:false,school:'中国海洋大学',department:'海德学院',major:'计算机科学与技术',grade:'2025级',email:''},
    owner:{uid:'000000001',username:'Hatsuyuki017',owner:true,school:'北京大学',department:'法学院',major:'法学',grade:'2024级',email:''}
  };
  const banks=new Map(), tickets=[], records={};
  const copy=x=>JSON.parse(JSON.stringify(x));
  let sequence=0;
  const gen=kind=>kind+'-00000000-0000-4000-8000-'+String(++sequence).padStart(12,'0');
  function add(role,bank,status='private') {
    const id=gen('private');
    const item={id,role,created:Date.now(),status,versions:[{bank,note:'',created:Date.now()}],published:[]};
    banks.set(id,item);
    return item;
  }
  const math=copy(template);
  math.course={title:'高等数学 · 期末复习',code:'高数',institution:'清华大学',term:'2026-autumn'};
  math.units[0].title='数列与极限';
  math.units[1].title='集合与积分';
  math.questions[0].question='每个有界实数列都存在收敛子列。';
  math.questions[1].question='计算定积分 $\\int_{-1}^{1}x^2\\,dx$ 的值。';
  delete math.questions[1].figure;
  math.questions[2].question='下列集合中哪些是可数集？';
  add('student',math);
  const pending=add('student',logic,'pending');
  Object.assign(pending,{submitted:Date.now(),author:'林同学',school:logic.course.institution});
  const stats={id:'probability',schema:logic.schema,course:{title:'概率论与数理统计',code:'概率论',institution:'北京大学',term:'2026-spring'},
    units:[{id:'u1',title:'随机事件'}],questions:[
      {id:'p1',unit:'u1',type:'true_false',question:'如果两个事件相互独立，它们就一定互斥。',answer:false,explanation:'两个独立且概率均大于零的事件可以同时发生。'},
      {id:'p2',unit:'u1',type:'single_choice',question:'独立抛掷一枚均匀硬币两次，恰好一次正面朝上的概率是多少？',options:[{label:'A',text:'1/4'},{label:'B',text:'1/2'},{label:'C',text:'3/4'}],answer:'B',explanation:'四种等可能的结果中，有两种恰好出现一次正面。'},
      {id:'p3',unit:'u1',type:'fill_blank',question:'一枚均匀六面骰子的点数期望是 ____ 。',answer:['3.5'],explanation:'六个点数之和是 21，除以 6 得 3.5。'}
    ]};
  const sample=add('owner',stats,'pending');
  sample.school='北京大学';
  function latest(row) {return row.versions.at(-1);}
  function publish(row) {
    const bank=root.QL.validation.publishable(latest(row).bank,latest(row).bank.course.institution);
    bank.id=row.publicId ||= gen('public');
    row.published.push({bank,created:Date.now(),note:latest(row).note});
    row.publicAuthor=row.author || null; row.publicSchool=row.school || '';
    row.status='approved';
  }
  function describe(row,isPublic=false) {
    const versions=isPublic?row.published:row.versions;
    const {bank,note}=versions.at(-1);
    return {id:isPublic?row.publicId:row.id,code:bank.course.code,title:bank.course.title,count:bank.questions.length,
      author:isPublic?row.publicAuthor:row.author,school:isPublic?row.publicSchool:bank.course.institution,term:bank.course.term,
      scope:bank.course.scope,year:bank.course.year,
      submitted:row.submitted,feedback:row.feedback,version:versions.length,change:note,status:row.status};
  }
  function look({avatar,avatarFavorites=[],avatarColor},avatarRevision=0) {
    const {validAvatar,validAvatarFavorites}=root.QL.validation;
    if (avatarColor!==undefined || !validAvatar(avatar) || !validAvatarFavorites(avatarFavorites)) throw Error('头像或收藏无效');
    return copy({avatar,avatarFavorites,avatarRevision});
  }
  function dispatch(path,data) {
    const role=preview.role, me=accounts[role];
    const list=[...banks.values()];
    if (path==='me') return {user:me || null};
    if (path==='register' && role==='guest') {
      Object.assign(accounts.student,look({avatar:root.QL.validation.defaultAvatar,...data}));
      return {};
    }
    if (path==='account/avatar' && me) {
      const revision=data?.avatarRevision;
      if (!Number.isSafeInteger(revision) || revision<0 || revision===Number.MAX_SAFE_INTEGER) throw Error('头像版本号无效');
      const changes=look({avatarFavorites:me.avatarFavorites,...data},revision+1);
      if (revision!==me.avatarRevision) throw Object.assign(Error('头像或收藏已在其他页面更新，请刷新后重试'),{status:409});
      Object.assign(me,changes);
      return changes;
    }
    if (path.split('?')[0]==='public') return list.filter(r=>r.published.length).map(r=>describe(r,true));
    if (path==='directory') return directory;
    if (path==='banks') {
      if (!data) return list.filter(r=>r.role===role).map(r=>describe(r));
      const bank=JSON.parse(data);
      root.QL.validation.offering(bank.course);
      root.QL.validation.publishable(bank);
      return {id:add(role,bank).id};
    }
    if (path==='owner/queue') return list.filter(r=>r.status==='pending').map(r=>describe(r));
    if (path==='tickets' && !data) return {own:tickets.filter(t=>t.role===role),open:me?.owner?tickets.filter(t=>t.state==='pending'):[]};
    if (path==='tickets'||path==='directory/request') {
      const item={...data,id:gen('ticket'),role,state:'pending'};
      if (path==='directory/request') Object.assign(item,{category:'directory',title:data.school,question:data.department||'—'});
      else {
        const q=root.QL.catalog.question(data.bank+':'+data.question);
        Object.assign(item,{title:root.QL.catalog.courses[data.bank].title,stem:q.question,answer:q.answer});
      }
      tickets.unshift(item);
      return {id:item.id};
    }
    if (path==='owner/tickets') {
      const t=tickets.find(t=>t.id===data.id);
      Object.assign(t,data);
      if (t.category==='directory' && t.state==='resolved' && !Object.hasOwn(Object.prototype,t.title)) {
        if (!directory.schools.includes(t.title)) directory.schools.push(t.title);
        if (t.department) (directory.departments[t.title] ||= []).push(t.department);
      }
      return {};
    }
    const [space,id,op,num]=path.split('/');
    if (space==='owner' && id==='review') {
      const row=banks.get(op);
      row.feedback=data.feedback;
      if (data.decision==='approved') publish(row);
      else row.status='rejected';
      return {};
    }
    if (space!=='banks' && space!=='public') throw Error('请启动完整版体验此功能');
    const pub=space==='public', row=pub?list.find(r=>r.publicId===id):banks.get(id);
    const versions=pub?row.published:row.versions;
    if (!op) return versions.at(-1).bank;
    if (op==='preview') return root.QL.validation.publishable(latest(row).bank,latest(row).bank.course.institution);
    if (op==='versions') {
      if (data) {
        const offering=root.QL.validation.offering(data.bank.course);
        if (!root.QL.validation.sameOffering(describe(row),offering)) throw Error('请保留原题库范围、名称、学校和日期');
        root.QL.validation.publishable(data.bank);
        if (data.bank.id!==latest(row).bank.id) throw Error('请保留原题库 ID');
        versions.push({bank:data.bank,note:data.note,created:Date.now()});
        row.status='private'; row.feedback='';
        return {version:versions.length};
      }
      return num?versions[Number(num)-1].bank:versions.map((v,i)=>({number:i+1,created:v.created,note:v.note})).reverse();
    }
    if (op==='submit') Object.assign(row,{status:'pending',author:data.signed?me.username:'',school:data.school,submitted:Date.now()});
    if (op==='withdraw') row.status='private';
    if (op==='remove') {
      row.role=null; row.status='removed';
      if (!row.published.length) banks.delete(id);
    }
    return {};
  }
  const preview=root.preview={
    role:'student',accounts,records,
    start(){
      for (const account of Object.values(accounts)) Object.assign(account,look({avatar:root.QL.validation.defaultAvatar}));
      publish(sample);
    },
    request:async (path,data)=>copy(dispatch(path,data)),
    mark(){
      for (const button of document.querySelectorAll('[data-demo-role]')) {
        button.setAttribute('aria-pressed',String(button.dataset.demoRole===preview.role));
      }
      const form=document.getElementById('accountForm');
      if (form) {
        for (const input of form.querySelectorAll('[name="username"],[name="password"],[name="activation"],[name="email"]')) {
          input.disabled=true; input.placeholder='预览中无需填写';
        }
        document.getElementById('accountSubmit').textContent='以体验账号进入';
        form.noValidate=true;
      }
    }
  };
  document.addEventListener('click',e=>{
    const button=e.target.closest('[data-demo-role]');
    if (button && root.QL.app.isReady()) preview.change(button.dataset.demoRole);
  });
})(window);
