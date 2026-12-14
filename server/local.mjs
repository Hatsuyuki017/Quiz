// A private local test installation. Production uses main.mjs and a platform secret store.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { token, digest } from './secrets.mjs';

// Local mode must never inherit host credentials, even when started from a deployment shell.
if (process.env.RENDER) throw Error('Use server/main.mjs on Render');
for (const name of ['RENDER_DATA_SECRET','OWNER_ACTIVATION_CODE','PUBLIC_API_ORIGIN',
  'SENDGRID_API_KEY','RESEND_API_KEY','MAIL_FROM','RENDER_EXTERNAL_HOSTNAME','RENDER_GIT_COMMIT']) delete process.env[name];
process.umask(0o077);
const home = join(homedir(),'.quiz-ledger-local');
const key = join(home,'local.key');
const file = join(home,'db','ledger.sqlite');
mkdirSync(home,{recursive:true, mode:0o700});
chmodSync(home,0o700);
if (!existsSync(key)) {
  if (existsSync(file)) throw Error('Missing local.key. Restore the original before starting.');
  writeFileSync(key,token(),{flag:'wx',mode:0o600});
}
let needsOwner = true;
if (existsSync(file)) {
  const db = new DatabaseSync(file,{readOnly:true});
  needsOwner = !db.prepare('SELECT login FROM users WHERE uid=1').get()?.login;
  db.close();
}
const code = token();
Object.assign(process.env,{
  DATA_DIR:join(home,'db'),DATA_KEY:readFileSync(key,'utf8').trim(),
  APP_ORIGIN:'http://127.0.0.1:8787',PORT:'8787',TRUST_PROXY:'0',MAIL_PREVIEW:'1',
  OWNER_SETUP_HASH:needsOwner ? digest(code) : ''
});
try {
  await import('./main.mjs');
} catch (error) {
  if (error.code !== 'EADDRINUSE') throw error;
  console.error('本机端口 8787 已占用。如已启动本项目，请使用原窗口中的地址。');
  process.exit(1);
}
if (needsOwner) {
  console.log('首次使用，请在本机打开 http://127.0.0.1:8787/#activate');
  console.log('仅用于本地测试的站长激活码（请勿分享，重启后更换）\n' + code);
}
console.log('邮件验证码仅在此窗口预览。关闭窗口或按 Ctrl+C 可停止服务。');
if (process.platform === 'darwin' && process.argv.includes('--open')) {
  const url = process.env.APP_ORIGIN + '/';
  execFile('/usr/bin/open',[url],error=>{
    if (error) console.log('请在浏览器中打开 ' + url);
  });
}
