import { randomBytes, createHash } from 'node:crypto';

// Task 05: one budget for every verification and reset mail. Counters live in
// the database so a restart does not reset them. Limits can be tuned with
// QL_MAIL (JSON) and sending can be paused with MAIL_PAUSED=1 or the
// metadata flag mail_paused='1'; practice and sign-in keep working either way.
export const MAIL_DEFAULTS = {cooldownMs: 60000, perRecipient: 5, perAccount: 10, perAddress: 20, daily: 300};
export function mailLimits(raw) {
  const out = {...MAIL_DEFAULTS};
  if (!raw) return out;
  const value = JSON.parse(raw);
  for (const [k, v] of Object.entries(value)) if (k in out && Number.isSafeInteger(v) && v >= 0) out[k] = v;
  return out;
}
import { digest, verifier } from './secrets.mjs';

export function mailer(env, secure, deliver = fetch) {
  if (env.MAIL_PREVIEW === '1' && !secure) {
    return async ({subject, text}) => console.log('[仅本机预览] '+subject+'\n'+text);
  }
  const {SENDGRID_API_KEY,RESEND_API_KEY,MAIL_FROM}=env;
  if (!SENDGRID_API_KEY && !RESEND_API_KEY && !MAIL_FROM) return null;
  if (!MAIL_FROM || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(MAIL_FROM) ||
      !!SENDGRID_API_KEY===!!RESEND_API_KEY) throw Error('Configure MAIL_FROM and exactly one email provider');
  const url=SENDGRID_API_KEY ? 'https://api.sendgrid.com/v3/mail/send' : 'https://api.resend.com/emails';
  return async message => {
    const data=SENDGRID_API_KEY ? {
      from:{email:MAIL_FROM}, personalizations:[{to:message.to.map(email=>({email}))}],
      subject:message.subject,content:[{type:'text/plain',value:message.text}],
      tracking_settings:{click_tracking:{enable:false,enable_text:false},open_tracking:{enable:false}}
    } : {...message,from:MAIL_FROM};
    const response = await deliver(url,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{Authorization:'Bearer '+(SENDGRID_API_KEY || RESEND_API_KEY),'Content-Type':'application/json'},
      body:JSON.stringify(data)
    });
    if (!response.ok) throw Error('Mail delivery failed');
  };
}

export function mailService({config,sql,box,readProfile,updateProfile,requireNewPassword,throttle,reject,transaction,reauth,mfa}) {
  const limits = {...MAIL_DEFAULTS, ...(config.mailLimits || {})};
  const now = () => config.clock?.() ?? Date.now();
  const recipient = email => 'to:' + createHash('sha256').update('quiz-ledger/mail/v1\0' + email.trim().toLowerCase()).digest('hex').slice(0, 32);
  function paused() {
    return !!config.mailPaused || sql("SELECT value FROM metadata WHERE key='mail_paused'").get()?.value === '1';
  }
  // Returns '' when a mail may go out, otherwise the reason it may not.
  function budget(uid, email, address) {
    if (paused()) return 'paused';
    const at = now(), day = new Date(at).toISOString().slice(0, 10);
    const row = key => sql('SELECT count,last FROM mail_budget WHERE day=? AND key=?').get(day, key) || {count: 0, last: 0};
    const keys = [[recipient(email), limits.perRecipient], ['uid:' + uid, limits.perAccount], ['all', limits.daily]];
    if (address) keys.push(['ip:' + createHash('sha256').update(String(address)).digest('hex').slice(0, 24), limits.perAddress]);
    const to = row(keys[0][0]);
    if (at - to.last < limits.cooldownMs) return 'cooldown';
    for (const [key, max] of keys) if (row(key).count >= max) return key === 'all' ? 'daily' : 'limit';
    const bump = sql('INSERT INTO mail_budget VALUES(?,?,1,?) ON CONFLICT(day,key) DO UPDATE SET count=count+1,last=excluded.last');
    for (const [key] of keys) bump.run(day, key, at);
    sql('DELETE FROM mail_budget WHERE day<?').run(new Date(at - 3 * 86400e3).toISOString().slice(0, 10));
    return '';
  }
  function send(row, purpose, email, address = '', origin = config.origin) {
    if (!config.sendMail || !email) return 'unconfigured';
    const blocked = budget(row.uid, email, address);
    if (blocked) return blocked;
    const code = randomBytes(18).toString('base64url');
    const hash = digest(code), expires = Date.now() + 15*60000;
    sql('DELETE FROM challenges WHERE expires<=?').run(Date.now());
    sql('INSERT OR REPLACE INTO challenges VALUES(?,?,?,?,?)')
      .run(row.uid,purpose,hash,expires,box.seal('challenge:'+hash,email));
    const subject = 'Quiz Ledger · '+ (purpose==='reset'?'重置密码':'验证邮箱');
    const site = origin===config.omniOrigin ? config.omniOrigin+'/omni' : config.origin;
    const text = subject+'\n请在 '+site+'/#account 的对应表单输入以下一次性验证码，15 分钟内有效。\n'+code+'\n请勿转发。若非本人操作，可忽略本邮件。';
    // Do not wait on delivery in the public endpoint or expose the address in logs.
    Promise.resolve().then(()=>config.sendMail({to:[email],subject,text})).catch(()=>{
      try {sql('DELETE FROM challenges WHERE digest=?').run(hash);} catch {}
      console.error('Mail delivery failed');
    });
    return '';
  }
  function consume(code,purpose,uid) {
    const hash = digest(typeof code === 'string' ? code.trim() : '');
    const item = sql('DELETE FROM challenges WHERE digest=? AND purpose=? AND expires>? AND (? IS NULL OR uid=?) RETURNING *')
      .get(hash,purpose,Date.now(),uid,uid);
    if (!item) reject(400,'验证码无效或已过期');
    return {uid:item.uid,email:box.open('challenge:'+hash,item.payload)};
  }
  async function reset(action,body,address,origin) {
    if (!config.sendMail) reject(503,'邮件服务尚未配置');
    throttle('reset:'+address,15);
    if (action==='request') {
      const login=box.login(String(body.username || '').trim().normalize('NFKC'));
      throttle('forgot:'+login,4);
      const row=sql('SELECT * FROM users WHERE login=?').get(login);
      const user=row && readProfile(row);
      // Same reply whether or not the account, the address or the budget matched.
      if (user?.emailVerified && user.email.toLowerCase()===String(body.email || '').trim().toLowerCase()) {
        send(row,'reset',user.email,address,origin);
      }
      return {ok:true};
    }
    const password=body.password;
    requireNewPassword(password);
    const salt=randomBytes(16), hash=await verifier(password,salt);
    if (!hash) reject(429,'请稍后重试');
    transaction(()=>{
      const {uid,email}=consume(body.code,'reset',null);
      const row=sql('SELECT * FROM users WHERE uid=?').get(uid);
      if (readProfile(row).email!==email) reject(400,'邮箱已更改');
      sql('UPDATE users SET salt=?,verifier=? WHERE uid=?').run(salt,hash,uid);
      sql('DELETE FROM challenges WHERE uid=?').run(uid);
      sql('DELETE FROM sessions WHERE uid=?').run(uid);
    });
    return {ok:true};
  }
  async function verify(action,body,user,session,origin) {
    throttle('mail:'+user.uid,10);
    if (action==='request') {
      const email=typeof body.email==='string'?body.email.trim():'';
      if (email.length>254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) reject(400,'请填写有效邮箱');
      if (!config.sendMail) reject(503,'邮件服务尚未配置');
      await reauth(user,body,session);
      if(user.uid===1) mfa.verify(body.otp);
      throttle('verify:'+user.uid,4);
      const blocked=send(user,'verify',email,'',origin);
      if (blocked==='paused') reject(503,'验证邮件暂停发送，练习和登录不受影响，请稍后再试');
      if (blocked==='cooldown') reject(429,'验证码刚刚发出，请查收邮件，1 分钟后可再次发送',{'Retry-After':'60'},{retryAfter:60});
      if (blocked) reject(429,'今日验证邮件已达上限，请明天再试');
      return {ok:true};
    }
    return transaction(()=>{
      const {email}=consume(body.code,'verify',user.uid);
      updateProfile(user.uid,{email,emailVerified:true});
      sql("DELETE FROM challenges WHERE uid=? AND purpose='reset'").run(user.uid);
      return {email,emailVerified:true};
    });
  }
  return {send,verify,reset,paused};
}
