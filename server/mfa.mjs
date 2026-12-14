import { createHmac,randomBytes } from 'node:crypto';
import { digest,equal } from './secrets.mjs';

const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(bytes) {
  let out='',bits=0,n=0;
  for (const b of bytes) {
    n=(n<<8)|b;
    bits+=8;
    while (bits>=5) {bits-=5;out+=alphabet[(n>>>bits)&31];}
  }
  return out;
}
export function totp(key,step) {
  const time=Buffer.alloc(8);
  time.writeBigUInt64BE(BigInt(step));
  const h=createHmac('sha1',key).update(time).digest();
  return String((h.readUInt32BE(h[19]&15)&0x7fffffff)%1000000).padStart(6,'0');
}

export function ownerMfa({sql,transaction,box,reject,throttle,reauth}) {
  const row=()=>sql('SELECT * FROM owner_mfa WHERE uid=1').get();
  const active=()=>!!row()?.enabled;
  const invalid=()=>reject(403,'请输入有效且未用过的动态码或备用码');
  function verify(input,setup=false) {
    const item=row();
    if (setup && (!item||item.enabled||item.expires<Date.now())) reject(409,'绑定已过期或已完成');
    if (!setup && !item?.enabled) return;
    throttle('mfa:attempts',12);
    const code=typeof input==='string'?input.trim():'';
    if (!setup && /^[a-f0-9]{24}$/i.test(code)) {
      if (!sql('DELETE FROM recovery_codes WHERE digest=?').run(digest(code.toLowerCase())).changes) invalid();
      return;
    }
    if (!/^\d{6}$/.test(code)) invalid();
    const key=Buffer.from(box.open('mfa:1',item.secret),'base64');
    const now=Math.floor(Date.now()/30000);
    for (const step of [now,now-1,now+1]) {
      if (step>item.last_step && equal(code,totp(key,step)) &&
          sql('UPDATE owner_mfa SET last_step=? WHERE last_step<?').run(step,step).changes) return;
    }
    invalid();
  }

  async function manage(action,user,body,session) {
    if (user.uid!==1) reject(403,'仅限站长');
    if (action==='begin') {
      await reauth(user,body,session);
      if (active()) reject(409,'已启用动态码');
      const key=randomBytes(20);
      sql('INSERT OR REPLACE INTO owner_mfa VALUES(1,?,0,?,-1)').run(
        box.seal('mfa:1',key.toString('base64')),Date.now()+600000);
      return {secret:base32(key)};
    }
    if (action==='enable') return transaction(()=>{
      verify(body.otp,true);
      sql('UPDATE owner_mfa SET enabled=1,expires=NULL').run();
      sql('DELETE FROM recovery_codes').run();
      const codes=Array.from({length:8},()=>randomBytes(12).toString('hex'));
      for (const code of codes) sql('INSERT INTO recovery_codes VALUES(?)').run(digest(code));
      sql('DELETE FROM sessions WHERE uid=1 AND digest<>?').run(session);
      return {codes};
    });
    await reauth(user,body,session);
    return transaction(()=>{
      if (!active()) reject(409,'尚未开启双重验证');
      verify(body.otp);
      sql('DELETE FROM recovery_codes').run();
      sql('DELETE FROM owner_mfa').run();
      sql('DELETE FROM sessions WHERE uid=1 AND digest<>?').run(session);
      return {ok:true};
    });
  }
  return {active,verify,manage};
}
