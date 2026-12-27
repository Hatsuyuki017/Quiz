// Shared by the two cloud workspaces. Challenges and registration proofs live
// only in this page. The session itself is an HttpOnly cookie set by the server.
(function (root) {
  'use strict';
  const QL = root.QL, h = QL.esc;
  const $ = id => document.getElementById(id);
  const tr = (zh,en) => QL.lang === 'zh' ? zh : en;
  const mailEnabled = true; // Replaced only when building the invitation-only test site.
  const usernameSignup = mailEnabled && root.QL_CONFIG?.usernameSignup===true;
  const mailNotice = () => '<p class="account-note">'+tr('暂用用户名注册和登录。邮件验证码、密码找回和校园邮箱认证尚未开放，请妥善保管密码。','Use a username and password. Email codes, password recovery and university email verification are not available yet. Keep your password safe.')+'</p>';
  const link = (action,title,arg='') => `<button type="button" class="identity-link" data-act="${action}" data-arg="${arg}">${title}</button>`;
  const input = (form,name) => form.elements.namedItem(name);
  const address = form => {
    const value = input(form,'email').value.trim();
    const suffix = form.querySelector('[data-domain]')?.value;
    return !value.includes('@') && suffix ? value + '@' + suffix : value;
  };
  const campusNote = () => tr('仅验证校园邮箱的使用权，不代表在读或在职身份。','This badge confirms access to a university email address only. It does not verify enrolment or employment.');
  const mailError = error => error.name==='TypeError' || error.name==='AbortError' ?
    tr('暂时无法连接，请检查网络后重试。','Unable to connect. Check your network and try again.') : error.message;

  QL.identityUI = function ({request,getUser,field,form,sheet,btn,newPasswordField,passwordField,
    otpField,passwordHint,markRequired,actions,on,tasks,toast,changedSession}) {
    let page='login', remember=!!root.__omniMac, flow={}, dialog={}, schools;
    // Keep a challenge when the user briefly switches tabs to check another
    // sign-in method. Never cache typed passwords, MFA answers or one-time codes.
    const deferred = new Map();
    const cooldowns = new Map();
    function nextSend(email,purpose) {
      const deadline=cooldowns.get(purpose+':'+email.toLowerCase()) || 0;
      return Math.max(0,Math.ceil((deadline-Date.now())/1000));
    }
    function countdown(button,{email,purpose}) {
      if (!button?.isConnected) return;
      const wait=nextSend(email,purpose);
      button.disabled=wait>0;
      button.textContent=wait ? tr(wait+' 秒后重发','Resend in '+wait+'s') : tr('重新发送','Resend code');
      if (wait) setTimeout(()=>countdown(button,{email,purpose}),1000);
    }
    // A single native input preserves OS-level one-time-code suggestions and paste.
    function codeFields(state) {
      const {purpose,email}=state;
      const hint=purpose==='login'||purpose==='reset'
        ? tr('若此邮箱已验证，请查收 6 位验证码，10 分钟内有效。','If your address is verified, look for a six-digit code. It expires in 10 minutes.')
        : tr('请查收 6 位验证码，10 分钟内有效。','Check your inbox for a six-digit code. It expires in 10 minutes.');
      return `<div class="identity-destination"><div><strong dir="auto">${h(email)}</strong>
        ${link('edit-email',tr('修改邮箱','Edit email'))}</div><p class="account-note" role="status">${hint}</p></div>
        ${field('code',tr('邮件验证码','Email code'),'text','required inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" placeholder="······" maxlength="6" dir="ltr" enterkeyhint="done"')}
        <div class="identity-retry">${link('resend-code',tr('重新发送','Resend code'))}</div>`;
    }
    function emailField(email,onlyCampus=false) {
      const title=onlyCampus ? tr('校园邮箱','University email') : tr('邮箱地址','Email address');
      return `<div class="identity-address">
        <div class="account-field"><label for="identityEmail">${title}</label>
        <div class="identity-mailbox"><input required type="email" name="email" id="identityEmail"
          value="${h(email||'')}" placeholder="name@example.com" maxlength="254" autocomplete="email" inputmode="email"
          autocapitalize="none" spellcheck="false" aria-describedby="identitySchoolHint" dir="ltr">
          <select data-domain hidden aria-label="${tr('邮箱后缀','Email domain')}"></select></div></div>
        <div class="identity-campus" hidden>
          <select data-campus aria-label="${tr('选择学校以补全邮箱后缀','Choose a university to complete your address')}"></select>
        </div>
        <p id="identitySchoolHint" class="account-note" role="status"></p></div>`;
    }
    // A full address always wins over a previously selected suffix. The server
    // independently checks the exact domain when issuing a verified badge.
    async function mountCampus(target) {
      const box=target.querySelector('.identity-address');
      if (!box) return;
      const email=input(target,'email'), school=box.querySelector('[data-campus]');
      const suffix=box.querySelector('[data-domain]'), note=box.querySelector('[role="status"]');
      try {
        schools ||= (await request('campus')).schools;
        if (!box.isConnected || !schools.length) return;
        school.innerHTML=`<option value="">${tr('校园邮箱 · 选择学校自动补全','University email · choose school')}</option>`+
          schools.map(item=>`<option value="${h(item.id)}">${h(tr(item.zh,item.en))}</option>`).join('');
        school.parentElement.hidden=false;
        function reflect() {
          const full=email.value.includes('@');
          const domain=address(target).toLowerCase().split('@')[1];
          const found=schools.find(item=>item.domains.includes(domain));
          note.textContent=full && found ? tr('已识别 · ','Recognised · ')+tr(found.zh,found.en) : '';
          if (full && !suffix.hidden) {
            suffix.innerHTML='';
            school.value='';
            suffix.hidden=true;
            email.type='email';
            email.placeholder='name@example.com';
          }
        }
        school.addEventListener('change',()=>{
          const item=schools.find(s=>s.id===school.value);
          if (item && email.value.includes('@')) email.value=email.value.split('@')[0];
          suffix.innerHTML=(item?.domains || []).map(domain=>`<option value="${h(domain)}">@${h(domain)}</option>`).join('');
          suffix.hidden=!item;
          email.type=item?'text':'email';
          email.placeholder=item?tr('邮箱前缀','Local part'):'name@example.com';
          reflect();
          email.focus();
        });
        suffix.addEventListener('change',reflect);
        email.addEventListener('input',reflect);
        reflect();
      } catch {
        // Users can still enter a full address while the directory is unavailable.
        if (box.isConnected) note.textContent=tr('请直接输入完整邮箱。','Enter your full email address.');
      }
    }
    function rememberField(forgot=false) {
      return `<div class="identity-options"><div>
        <label><input type="checkbox" name="remember" value="${root.__omniMac?'mac':'web'}" ${remember?'checked':''}
          aria-describedby="rememberHint">${tr('保持登录状态','Keep me signed in')}</label>
        ${forgot && mailEnabled && !usernameSignup ? link('forgot',tr('忘记密码？','Forgot password?')):''}</div>
        <p class="account-note" id="rememberHint">${tr('每次续期 365 天。公共设备请取消勾选。','Renews for 365 days. Uncheck on shared devices.')}</p></div>`;
    }
    function steps() {
      const step=flow.registration?2:flow.challenge?1:0;
      return `<ol class="identity-steps" aria-label="${tr('注册步骤','Registration steps')}">${
        [tr('填写邮箱','Email'),tr('验证邮箱','Verify'),tr('设置账户','Account')].map((label,i)=>
        `<li ${step===i?'aria-current="step"':''} class="${i<=step?'is-reached':''}"><span>${i<step?'✓':i+1}</span>${label}</li>`).join('')
      }</ol>`;
    }
    function card(activate) {
      const register=page==='register';
      const option=(key,title)=>`<button type="button" data-act="auth-page" data-arg="${key}" aria-pressed="${page===key}">${title}</button>`;
      const tabs = !mailEnabled||activate ? '' : `<div role="group" class="identity-tabs" aria-label="${tr('选择登录或注册方式','Sign-in or registration method')}">
        ${option('login',tr('密码登录','Password'))}${usernameSignup
          ? option('register',tr('用户名注册','Register'))
          : option('code',tr('验证码登录','Email code'))+option('register',tr('邮箱注册','Register'))}</div>`;
      let fields, label, options='', extra='', endpoint;
      if (activate || (register && (flow.registration || usernameSignup))) {
        endpoint=activate?'activate':'register';
        label=activate?tr('激活项目拥有者账户','Activate owner'):tr('注册并登录','Create account and sign in');
        fields=(activate||usernameSignup?'':`<div class="identity-destination"><div><strong role="status">✓ ${tr('已验证','Verified')} · ${h(flow.email)}</strong>
            ${link('edit-email',tr('修改邮箱','Edit email'))}</div></div>`)+
          field('username',tr('用户名','Username'),'text','required autocomplete="username" autocapitalize="none" spellcheck="false" minlength="2" maxlength="32" placeholder="'+tr('2–32 个字，可用字母、数字、下划线和连字符','2–32 letters, digits, underscores or hyphens')+'"')+
          newPasswordField(tr('密码','Password'))+
          (activate?field('activation',tr('一次性激活码','One-time activation code'),'password','required autocomplete="off"'):'');
        options=rememberField();
      } else if (page==='login') {
        endpoint='login';
        label=tr('登录','Sign in');
        fields=field('username',mailEnabled && !usernameSignup?tr('用户名或已验证邮箱','Username or verified email'):tr('用户名','Username'),
          'text','required autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="254" enterkeyhint="next" value="'+h(flow.email||'')+'"')+
          field('password',tr('密码','Password'),'password','required autocomplete="current-password" enterkeyhint="go"');
        options=rememberField(true);
      } else {
        endpoint=(register?'register':'login')+(flow.challenge?'/confirm':'/request');
        fields=flow.challenge?codeFields(flow):emailField(flow.email);
        label=flow.challenge?(register?tr('验证并继续','Verify and continue'):tr('验证并登录','Verify and sign in')):tr('发送验证码','Send code');
        if (!register) {
          options=rememberField();
          extra=`<p class="identity-guide">${tr('还没有账户？','New here? ')}${link('new-account',tr('使用此邮箱注册','Register with this email'))}</p>`;
        }
      }
      const heading=activate?'UID · 001':register?tr('创建账户','Create an account'):tr('欢迎回来','Welcome back');
      return `<section class="panel identity-card" aria-labelledby="identityTitle">
        <header><h3 id="identityTitle">${heading}</h3><span aria-hidden="true">${QL.icon(QL.currentPalette())}</span></header>
        ${tabs}
        <form id="accountForm" method="post" class="identity-form" data-endpoint="${endpoint}">
          ${!activate&&usernameSignup?mailNotice():!activate&&register?steps():''}
          <div class="account-fields">${fields}</div>${options}
          <p class="account-error" id="authError" role="alert"></p>
          <button class="btn btn--solid" type="submit" id="accountSubmit">${label}</button>
          ${extra}
        </form>
        ${!activate&&page==='login'?'<div id="identityExchange"></div>':''}
      </section>
      <a class="identity-guest" href="${QL.omni?'#overview':'#home'}">${tr('以访客身份继续','Continue as guest')} →</a>`;
    }
    function mounted() {
      const target=$('accountForm');
      if (!target) { flow={}; page='login'; deferred.clear(); return; }
      mountCampus(target);
      countdown(target.querySelector('[data-act="resend-code"]'),flow);
    }
    function refreshCard(focus='input:not([type="checkbox"])') {
      QL.render(true);
      $('accountForm')?.querySelector(focus)?.focus();
    }
    actions['auth-page']=next=>{
      if (!mailEnabled || next===page) return;
      const value=$('accountForm'), current=input(value,'email')?address(value):input(value,'username')?.value;
      const email=current?.includes('@')?current:flow.email;
      if (flow.challenge || flow.registration) deferred.set(page,flow);
      page=next;
      flow=deferred.get(page) || {email};
      deferred.delete(page);
      refreshCard();
    };
    actions['new-account']=()=>{
      const target=$('accountForm');
      const email=input(target,'email')?address(target):flow.email;
      if (email && deferred.get('register')?.email!==email) deferred.delete('register');
      actions['auth-page']('register');
    };
    document.addEventListener('keydown',event=>{
      const tabs=event.target.closest?.('.identity-tabs');
      if (!tabs || !['ArrowRight','ArrowLeft','Home','End'].includes(event.key)) return;
      event.preventDefault();
      const keys=[...tabs.querySelectorAll('button')].map(button=>button.dataset.arg);
      const count=keys.length;
      const index=event.key==='Home'?0:event.key==='End'?count-1:
        (keys.indexOf(page)+(event.key==='ArrowRight'?1:-1)+count)%count;
      actions['auth-page'](keys[index]);
      document.querySelector('.identity-tabs [aria-pressed="true"]')?.focus();
    });
    function addMfa(target) {
      const group=document.createElement('div');
      group.id='loginMfa';
      group.className='stack';
      group.innerHTML='<strong>'+tr('站长双重验证','Owner two-factor authentication')+'</strong>'+otpField();
      target.querySelector('.account-fields').after(group);
      markRequired(group);
      $('accountSubmit').textContent=tr('验证并登录','Verify and sign in');
      group.querySelector('input').focus();
    }
    async function send(purpose,email,extra={}) {
      const left=nextSend(email,purpose);
      if (left) throw Error(tr('请在 '+left+' 秒后重新发送。','Please wait '+left+'s before requesting another code.'));
      const {challenge}=await request(purpose+'/request',{...extra,email,lang:QL.lang});
      if (!challenge) throw Error(tr('验证码请求失败，请重试。','Code request failed. Please try again.'));
      cooldowns.set(purpose+':'+email.toLowerCase(),Date.now()+60000);
      return {email,challenge,purpose};
    }
    async function submit(target) {
      const button=$('accountSubmit'),error=$('authError');
      if (button.disabled) return;
      const endpoint=target.dataset.endpoint;
      const data=Object.fromEntries(new FormData(target));
      const original=button.textContent;
      const finish=endpoint==='register'||endpoint==='activate';
      button.disabled=true;
      target.setAttribute('aria-busy','true');
      button.textContent=tr('处理中…','Working…');
      error.textContent='';
      try {
        if (finish && !QL.validation.validNewPassword(data.password)) throw Error(passwordHint());
        if (endpoint.endsWith('/request')) {
          const email=address(target);
          const purpose=endpoint.split('/')[0];
          // Allow correction and return to the original address during its cooldown.
          const prior=deferred.get(page);
          const result=prior?.email.toLowerCase()===email.toLowerCase() && nextSend(email,purpose)
            ? prior : await send(purpose,email);
          if (!target.isConnected) return;
          deferred.delete(page);
          flow=result;
          refreshCard('[name="code"]');
          return;
        }
        if (endpoint.endsWith('/confirm')) Object.assign(data,{challenge:flow.challenge,email:flow.email});
        if (endpoint==='register' && !usernameSignup) Object.assign(data,{registration:flow.registration,email:flow.email});
        const result=await request(endpoint,{...data,lang:QL.lang});
        if (endpoint==='register/confirm') {
          if (!target.isConnected) return;
          if (!result.registration) throw Error(tr('请先完成邮箱验证','Verify your email first'));
          flow={email:flow.email,registration:result.registration};
          refreshCard('[name="username"]');
          return;
        }
        button.textContent=tr('已登录','Signed in');
        changedSession();
      } catch (e) {
        if (!target.isConnected) return;
        button.disabled=false;
        target.removeAttribute('aria-busy');
        button.textContent=original;
        // Ignore a late challenge if the user has edited the submitted factor.
        if (['login','login/confirm'].includes(endpoint)) {
          if (['username','password','code'].some(name=>input(target,name)?.value!==data[name])) return;
          const otp=input(target,'otp');
          if (e.mfaRequired && !otp) { addMfa(target); return; }
          if (otp) { otp.value=''; otp.focus(); }
        }
        error.textContent=mailError(e);
        if (!input(target,'otp')) input(target,'code')?.select?.();
      }
    }

    function openMail(state) {
      dialog=state;
      const {purpose,email,challenge}=state;
      const reset=purpose==='reset', campus=purpose==='campus';
      const title=reset?tr('找回密码','Reset password'):campus?tr('校园邮箱认证','Verify university email'):tr('验证登录邮箱','Verify sign-in email');
      const body=challenge ? codeFields(state)+(reset?newPasswordField(tr('新密码','New password')):'') :
        (campus?`<p class="account-note">${campusNote()} ${tr('登录邮箱保持不变。','Your sign-in email stays the same.')}</p>`:'')+
        emailField(email,campus)+(reset?'':passwordField()+(getUser().mfa?otpField():''));
      const label=challenge?(reset?tr('重置密码','Reset password'):tr('验证并绑定','Verify and link')):tr('发送验证码','Send code');
      sheet(title,form(purpose+(challenge?'-confirm':'-request'),body,label));
      const target=$('sheetBody').querySelector('form');
      target.classList.add('identity-form');
      mountCampus(target);
      countdown(target.querySelector('[data-act="resend-code"]'),state);
      input(target,challenge?'code':'email').focus();
    }
    on('forgot',()=>{
      const username=input($('accountForm'),'username').value;
      openMail({purpose:'reset',email:username.includes('@')?username:''});
    });
    on('email',()=>openMail({purpose:'email',email:getUser().email}));
    on('campus',()=>openMail({purpose:'campus',email:getUser().campus?.email}));
    $('sheet').addEventListener('close',()=>{ if (!$('sheet').open) dialog={}; });
    for (const purpose of ['email','campus','reset']) {
      tasks[purpose+'-request']=async(data,target)=>{
        const result=await send(purpose,address(target),data);
        if (target.isConnected && $('sheet').open) openMail(result);
      };
      tasks[purpose+'-confirm']=async(data,target)=>{
        if (purpose==='reset' && !QL.validation.validNewPassword(data.password)) throw Error(passwordHint());
        const {email,challenge}=dialog;
        const result=await request(purpose+'/confirm',{...data,email,challenge});
        if (target.isConnected) $('sheet').close();
        if (purpose==='reset') {
          toast(tr('密码已重置，请重新登录','Password reset. Sign in again.'));
        } else {
          Object.assign(getUser(),result);
          QL.render(true);
          toast(tr('邮箱已验证','Email verified'));
        }
      };
    }
    function changeAddress() {
      if ($('sheet').open) openMail({purpose:dialog.purpose,email:dialog.email});
      else {
        if (flow.challenge) deferred.set(page,flow);
        flow={email:flow.email};
        refreshCard('[name="email"]');
      }
    }
    actions['edit-email']=changeAddress;
    actions['resend-code']=async(_,button)=>{
      const target=button.closest('form'), inDialog=$('sheet').open;
      const {purpose,email}=inDialog?dialog:flow;
      // A binding request requires fresh reauthentication. Passwords and MFA
      // codes from the previous step must never be retained for a resend.
      if (purpose==='email'||purpose==='campus') { changeAddress(); return; }
      const submit=target.querySelector('[type="submit"]'),error=target.querySelector('[role="alert"]');
      if (submit.disabled || button.disabled) return;
      button.disabled=submit.disabled=true;
      error.textContent='';
      button.textContent=tr('发送中…','Sending…');
      try {
        const result=await send(purpose,email);
        if (!target.isConnected) return;
        if (inDialog) openMail(result);
        else { flow=result; refreshCard('[name="code"]'); }
      } catch (e) {
        error.textContent=mailError(e);
        submit.disabled=false;
        countdown(button,{email,purpose});
      }
    };
    document.addEventListener('change',e=>{
      if (e.target.matches('#accountForm [name="remember"]')) remember=e.target.checked;
    });
    document.addEventListener('paste',event=>{
      if (!event.target.matches('.identity-form [name="code"]')) return;
      const value=event.clipboardData?.getData('text')?.replace(/[\s-]/g,'');
      if (!/^\d{6}$/.test(value)) return;
      event.preventDefault();
      event.target.value=value;
      event.target.dispatchEvent(new Event('input',{bubbles:true}));
    });
    document.addEventListener('input',e=>{
      const target=e.target.closest('.identity-form');
      if (!target) return;
      const name=e.target.name;
      if (target.id==='accountForm' && ['username','password','code'].includes(name) && target.querySelector('#loginMfa')) {
        $('loginMfa').remove();
        $('authError').textContent='';
        $('accountSubmit').textContent=tr('登录','Sign in');
      }
      if (name!=='code' || e.isComposing) return;
      const code=e.target;
      code.value=code.value.replace(/[^0-9]/g,'');
      if (code.value.length!==6) return;
      if (target.dataset.task==='reset-confirm' && !input(target,'password').value) {
        input(target,'password').focus();
        return;
      }
      target.requestSubmit?.();
    });
    function profile({campus}) {
      if (!mailEnabled || !campus) return '';
      return `<div class="campus-badge">
        <strong>✓ ${h(tr(campus.zh,campus.en))} · ${tr('校园邮箱已验证','University email verified')}</strong>
        <span>${h(campus.email)}</span><p class="account-note">${campusNote()}</p></div>`;
    }
    function tools(user) {
      const {emailVerified,emailConflict,campus}=user;
      let body=usernameSignup?mailNotice():'';
      if (mailEnabled && !usernameSignup) {
        const link=btn('email',emailVerified?tr('更换登录邮箱','Change sign-in email'):tr('验证登录邮箱','Verify sign-in email'));
        const change=btn('campus',campus?tr('更换校园邮箱','Change university email'):tr('认证校园邮箱','Verify university email'));
        const unlink=campus ? btn('campus-unlink',tr('解绑校园邮箱','Unlink university email'),'','btn--ghost'):'';
        const notice=emailConflict?tr('此邮箱关联了多个账户。请用用户名登录并换绑其他邮箱。','This address is linked to multiple accounts. Sign in with your username and link a different address.') :
          !emailVerified?tr('验证邮箱后可用邮箱登录或找回密码。','Verify your email to sign in by email or recover your password.'): '';
        body=`${notice?'<p class="account-note">'+notice+'</p>':''}<div class="row">${link+change+unlink}</div>
          ${campus?'':'<p class="account-note">'+campusNote()+'</p>'}`;
      }
      return `<div class="identity-security">${body}<div class="row">${btn('password',tr('修改密码','Change password'))}
        ${btn('sessions',tr('登录设备','Signed-in devices'))}</div></div>`;
    }
    const reauthFields=()=>passwordField()+(getUser().mfa?otpField():'');
    on('campus-unlink',()=>sheet(tr('解绑校园邮箱','Unlink university email'),
      form('campus-unlink',`<p class="account-note">${h(getUser().campus.email)} · ${tr('仅移除校园邮箱认证，登录邮箱保持不变。','This removes the university badge and keeps your sign-in address.')}</p>`+
        reauthFields(),tr('确认解绑','Confirm unlink'),'btn--danger')));
    tasks['campus-unlink']=async data=>{
      Object.assign(getUser(),await request('campus/unlink',data));
      $('sheet').close();
      QL.render(true);
      toast(tr('已解绑校园邮箱','University email unlinked'));
    };
    on('password',()=>sheet(tr('修改密码','Change password'),form('password',
      `<p class="account-note">${tr('修改后会退出其他设备。','Changing your password signs you out on other devices.')}</p>`+
      reauthFields()+newPasswordField(tr('新密码','New password'),'next'),tr('保存新密码','Save new password'))));
    tasks.password=async data=>{
      if (!QL.validation.validNewPassword(data.next)) throw Error(passwordHint());
      await request('account/password',data);
      $('sheet').close();
      toast(tr('密码已更新','Password updated'));
    };
    async function deviceList() {
      const rows=await request('account/sessions');
      const date=at=>new Date(at).toLocaleString(QL.lang==='zh'?'zh-CN':'en');
      const others=rows.filter(r=>!r.current);
      const list=rows.map(row=>`<div class="account-bank"><div class="row"><strong>${h(row.label)}</strong>
        ${row.current?tr('当前设备','This device'):btn('revoke',tr('退出此设备','Sign out device'),row.handle,'btn--sm btn--danger')}</div>
        <p class="account-note">${tr('最近使用 ','Last active ')}${h(date(row.seen))} · ${tr('到期 ','Expires ')}${h(date(row.expires))}</p></div>`).join('');
      sheet(tr('登录设备','Signed-in devices'),list+(others.length?btn('revoke',tr('退出其他所有设备','Sign out all other devices'),'others'):''));
    }
    on('sessions',deviceList);
    on('revoke',async handle=>{
      await request('account/sessions/revoke',handle==='others'?{scope:'others'}:{handle});
      if ($('sheet').open) await deviceList();
    });
    return {card,mounted,submit,tools,profile};
  };
})(window);
