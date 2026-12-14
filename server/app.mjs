import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { token, digest, equal, verifier, vault } from './secrets.mjs';
import { studyDirectory } from './directory.mjs';
import { mailService } from './mail.mjs';
import { ticketService } from './tickets.mjs';
import { practiceService, templateService } from './practice.mjs';
import { storageService } from './storage.mjs';
import { omniService, omniAsset } from './omni/service.mjs';
import { ownerMfa } from './mfa.mjs';
import { versionsService } from './versions.mjs';
import { rankingsService } from './rankings.mjs';
import { migrate } from './migrations.mjs';
import { limiter, parseOverrides } from './limits.mjs';
import { observer } from './observe.mjs';
import { researchService } from './research/service.mjs';
import { policyFor } from './policy.mjs';
import validation from '../js/validation.js';

const lifetime = 12 * 3600;
const root = new URL('../', import.meta.url);
const safePath = /^\/(?:index\.html|(?:js|css)\/[\w.-]+\.(?:js|css)|css\/icons\/(?:gnr|aladdin-sane|unknown-pleasures|cyberpunk-edgerunners|kanagawa|attack-on-titan|ghost-of-tsushima|slam-dunk)\.png|vendor\/typography\/(?:[\w-]+\.woff2|LICENSE-[\w-]+\.txt)|vendor\/katex\/(?:fonts\/[\w.-]+\.(?:woff2?|ttf)|katex\.min\.(?:js|css))|banks\/(?:bundle\.js|(?:[\w-]+\/)*[\w.-]+\.json)|templates\/(?:bank\.template|quickstart\.zh|all-types\.zh)\.json)$/;
const publicFiles = new Set(['/banks/catalog.json','/banks/bundle.js','/banks/summary.json']);
const builtins = JSON.parse(readFileSync(new URL('banks/catalog.json',root))).semesters.flatMap(s=>s.courses);
for (const {bank} of builtins) {
  publicFiles.add('/banks/'+bank);
  publicFiles.add('/banks/'+bank.slice(0,-5)+'.figures.json');
}
const mime = {'.js':'text/javascript', '.css':'text/css', '.html':'text/html', '.json':'application/json', '.png':'image/png',
  '.txt':'text/plain; charset=utf-8', '.woff2':'font/woff2', '.woff':'font/woff', '.ttf':'font/ttf'};
const headers = {
  'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer', 'X-Frame-Options':'DENY',
  'Content-Security-Policy':"default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:",
  'Cache-Control':'no-store'
};
function respond(body, code = 200, extra = {}) {
  return new Response(body, {status:code, headers:{...headers,'Content-Type':'application/json; charset=utf-8',...extra}});
}
const json = (value, code, extra) => respond(JSON.stringify(value),code,extra);
function reject(code, message, extra = {}, more = {}) { throw json({error:message,...more},code,extra); }
const missing = () => reject(404,'未找到该资源');
function asset(path, config, accountOrigin) {
  if (path === '/') path = '/index.html';
  if (!safePath.test(path) || (path.startsWith('/banks/') && !publicFiles.has(path))) missing();
  const h = {'Content-Type':mime[extname(path)]};
  if (path.startsWith('/vendor/typography/')) h['Cache-Control'] = 'public, max-age=86400';
  if (path === '/js/config.js') {
    const settings = {accountOrigin, pages:config.pages, accountHost:true};
    return respond('window.QL_CONFIG = ' + JSON.stringify(settings) + ';', 200,h);
  }
  try { return respond(readFileSync(new URL('.' + path, root)),200,h); }
  catch { missing(); }
}
async function readBody(req, max) {
  if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') reject(415,'请上传 JSON');
  const tooBig = () => reject(413,'文件或请求过大');
  if (+req.headers.get('content-length') > max) tooBig();
  const chunks = [];
  let size = 0;
  if (req.body) for await (const chunk of req.body) {
    size += chunk.length;
    if (size > max) tooBig();
    chunks.push(chunk);
  }
  try {
    const obj = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
  } catch {}
  reject(400,'需要有效的 UTF-8 JSON 对象');
}
function requireNewPassword(value) {
  if (!validation.validNewPassword(value)) reject(400,'新密码须为 15–128 个字符，可用空格和任意字符，不能是常见或过于简单的组合');
}
const avatarBodyLimit = 32 * 1024; // Enough for the full collection and registration fields.
const initialAvatars = () => ({avatar:validation.defaultAvatar,avatarFavorites:[],avatarRevision:0});
function checkedAvatars({avatar,avatarFavorites,avatarColor}) {
  if (avatarColor!==undefined || !validation.validAvatar(avatar)) reject(400,'请选择有效的头像组合');
  if (avatarFavorites===undefined) return {avatar};
  if (!validation.validAvatarFavorites(avatarFavorites)) reject(400,'头像收藏列表无效、重复或已超出上限');
  return {avatar,avatarFavorites};
}
function profileFields(body, username, validStudy) {
  const {email = ''} = body;
  // Item 10: a self-study account may register with a username and password only.
  // Study details are optional, but when any is given all four must come from the directory.
  const minimal = ['school','department','major','grade'].every(k => body[k] === undefined || body[k] === '');
  if (!minimal && !validStudy(body)) reject(400,'请从目录中选择学校、学院、专业和年级');
  const [school,department,major,grade] = minimal ? ['','','',''] : [body.school,body.department,body.major,body.grade];
  if (typeof email !== 'string' || /[,;<>]/.test(email) || email.length > 254 || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) reject(400,'邮箱格式错误');
  const avatars=checkedAvatars({...initialAvatars(),...body});
  return {username,school,department,major,grade,email,...avatars,avatarRevision:0};
}
function describe(bank) {
  const {title,code,term,institution,scope,year}=bank.course;
  if (scope==='general') return {title,code,count:bank.questions.length,scope,...(year ? {year} : {})};
  return {title,code,count:bank.questions.length,...(term?{term}:{}),...(institution?{school:institution}:{})};
}
const uidText = n => String(n).padStart(9,'0');
// A coarse, non-identifying device label for the session list. The raw user agent is not stored.
function deviceLabel(agent = '') {
  agent = String(agent || '');
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : '';
  const system = /iPhone|iPad/.test(agent) ? 'iOS' : /Android/.test(agent) ? 'Android' : /Windows/.test(agent) ? 'Windows' : /Mac OS X/.test(agent) ? 'macOS' : /Linux/.test(agent) ? 'Linux' : '';
  return [browser, system].filter(Boolean).join(' · ');
}

export function createApp(file, config) {
  const box = vault(config.key);
  const db = new DatabaseSync(file);
  migrate(db);
  const sql = statement => db.prepare(statement);
  sql("INSERT OR IGNORE INTO metadata VALUES('key',?)").run(box.fingerprint);
  if (sql("SELECT value FROM metadata WHERE key='key'").get().value !== box.fingerprint) {
    db.close();
    throw Error('DATA_KEY does not match the database');
  }
  const cookie = config.secure ? '__Host-ql' : 'ql-dev';
  const idleLimit = config.idleMs || 4 * 3600 * 1000;
  const setCookie = (value, seconds) => ({'Set-Cookie':cookie + '=' + value + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + seconds + (config.secure ? '; Secure' : '')});
  const readProfile = row => ({...box.open('user:'+row.login,row.profile),
    uid:uidText(row.uid),owner:row.uid === 1,mfa:row.uid===1 && mfa.active()});
  // Called inside a transaction. Merge only validated fields into the latest
  // profile, since other requests may have finished while we read the body.
  function updateProfile(uid, changes, expectedAvatarRevision) {
    const row=sql('SELECT login,profile FROM users WHERE uid=?').get(uid);
    const key='user:'+row.login;
    const profile=box.open(key,row.profile);
    if (expectedAvatarRevision!==undefined && profile.avatarRevision!==expectedAvatarRevision)
      reject(409,'头像或收藏已在其他页面更新，请刷新后重试');
    Object.assign(profile,changes);
    sql('UPDATE users SET profile=? WHERE uid=?').run(box.seal(key,profile),uid);
    return profile;
  }
  const budgets = limiter({now:config.clock || Date.now, overrides:config.limits || parseOverrides(process.env.QL_LIMITS)});
  function throttle(key, max) {
    const wait = budgets.hit(key, max);
    if (wait) throw json({error:'请求过多，请 '+(wait>=120?Math.ceil(wait/60)+' 分钟':wait+' 秒')+'后重试',retryAfter:wait},429,{'Retry-After':String(wait)});
  }
  const watch = observer({file, log:config.accessLog || null, alert:config.alert || null, thresholds:config.thresholds});
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result=fn(); db.exec('COMMIT'); return result; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  // Reset every active profile exactly once. The marker and all re-encrypted
  // profiles commit together, after verifying DATA_KEY and before serving traffic.
  try {
    transaction(()=>{
      const marker='avatar-collection-v1';
      if (sql('SELECT 1 FROM metadata WHERE key=?').get(marker)) return;
      const batch=sql('SELECT uid,login,profile FROM users WHERE uid>? AND profile IS NOT NULL ORDER BY uid LIMIT 256');
      const save=sql('UPDATE users SET profile=? WHERE uid=?');
      let last=0, count=0;
      for (;;) {
        const rows=batch.all(last);
        if (!rows.length) break;
        for (const row of rows) {
          const key='user:'+row.login;
          const profile=box.open(key,row.profile);
          if (!profile || typeof profile!=='object' || Array.isArray(profile)) throw Error('Invalid user profile');
          delete profile.avatarColor;
          save.run(box.seal(key,{...profile,...initialAvatars()}),row.uid);
          last=row.uid;
          count++;
        }
      }
      sql('INSERT INTO metadata VALUES(?,?)').run(marker,String(count));
    });
  } catch (err) { db.close(); throw err; }
  function checkSession(uid,session) {
    if (!sql('SELECT 1 FROM sessions WHERE uid=? AND digest=? AND expires>?').get(uid,session,Date.now())) reject(401,'会话已失效');
  }
  async function reauth(user,body,session) {
    throttle('reauth:'+user.uid,10);
    if (typeof body.password!=='string' || body.password.length>128) reject(403,'请确认当前密码');
    const hash=await verifier(body.password,user.salt);
    if (!hash || !equal(hash,user.verifier)) reject(403,'请确认当前密码');
    checkSession(user.uid,session);
  }
  const schools=studyDirectory(sql);
  function classify(course) {
    let info;
    try { info=validation.offering(course); } catch (err) { reject(400,err.message); }
    if (info.scope!=='general' && !schools.has(info.school)) reject(400,'请从学校目录选择开课学校');
    return info;
  }
  const context={schools,config,db,sql,box,readProfile,updateProfile,requireNewPassword,throttle,reject,transaction,reauth,missing,classify};
  const mfa=ownerMfa(context);
  context.mfa=mfa;
  const storage=storageService({sql,reject,config,space:config.space || (()=>watch.space())});
  context.storage=storage;
  const templates=templateService(context);
  const practice=practiceService(context,templates);
  practice.checkLegacy();
  context.practice=practice;
  const omni=omniService(context);
  const research=researchService(config);
  // Retry pending file deletions after an interruption. Account IDs are never reused.
  let closing=false;
  const clearing=new Map();
  async function clearLibrary(uid) {
    if (clearing.has(uid)) return clearing.get(uid);
    const done=research.purge(uid).then(ok=>{
      if (ok && !closing) sql('DELETE FROM metadata WHERE key=?').run('research-retire:'+uid);
      if (!ok) console.error('Research library cleanup pending');
    }).catch(()=>console.error('Research library cleanup pending')).finally(()=>clearing.delete(uid));
    clearing.set(uid,done);
    return done;
  }
  function retryLibraries() {
    for (const row of sql("SELECT value FROM metadata WHERE key GLOB 'research-retire:*' LIMIT 8").all())
      if (/^[0-9]{9}$/.test(row.value)) void clearLibrary(row.value);
  }
  let cleanup;
  if (config.researchDir) {
    retryLibraries();
    cleanup=setInterval(retryLibraries,60000);
    cleanup.unref();
  }
  const mail=mailService(context);
  const tickets=ticketService(context);
  const rankings=rankingsService(context,builtins);
  context.rankings=rankings;
  const loginHeld = () => sql("SELECT value FROM metadata WHERE key='login_hold'").get()?.value === '1';
  async function authenticate(action, body, address, oldDigest, label, accountOrigin) {
    const loginOnly = action === 'login', activate = action === 'activate';
    // A classroom behind one campus address must not exhaust the site; each account keeps its own small budget.
    throttle('address:'+address, 300);
    if (!loginOnly) throttle('signup:'+address, 30);
    const username = typeof body.username === 'string' ? body.username.normalize('NFKC').trim() : '';
    if (!/^[\p{L}\p{N}_-]{2,32}$/u.test(username)) reject(400,'用户名限 2–32 个字，可用文字、数字、下划线和连字符');
    const login = box.login(username);
    throttle('login:'+login, 12);
    const password = body.password;
    if (loginOnly) {
      // Existing accounts can still use their original password, up to 128 characters.
      if (typeof password !== 'string' || !password || password.length > 128) reject(401,'用户名或密码不正确');
    } else requireNewPassword(password);
    if (activate && (!config.ownerHash || typeof body.activation !== 'string' ||
        !equal(digest(body.activation),config.ownerHash) || sql('SELECT login FROM users WHERE uid=1').get().login)) {
      reject(403,'激活码无效或已使用');
    }
    const profile = loginOnly ? null : profileFields(body, username,schools.valid);
    let row = sql('SELECT * FROM users WHERE login=?').get(login);
    const salt = loginOnly && row ? row.salt : randomBytes(16);
    const hash = await verifier(password,salt);
    if (!hash) reject(429,'服务繁忙，请稍后重试');
    if (loginOnly) {
      row=sql('SELECT * FROM users WHERE login=?').get(login);
      if (!row || !equal(hash,row.verifier)) reject(401,'用户名或密码不正确');
      // A restore whose privacy replay is unproven may still hold accounts deleted after the
      // backup point. Only the owner signs in until tools/backup.mjs verify has passed.
      if (row.uid!==1 && loginHeld()) reject(503,'账号服务正在核验恢复的数据，请稍后再试');
      if (row.uid===1) {
        // Only challenge after verifying the password. Do not issue a session yet.
        if (!body.otp && mfa.active()) {
          return json({mfaRequired:true,error:'请输入动态码或备用码'},403);
        }
        mfa.verify(body.otp);
      }
    } else {
      if (!activate && loginHeld()) reject(503,'账号服务正在核验恢复的数据，请稍后再试');
      // No await between uniqueness check, UID assignment and insert. SQLite serializes writers.
      if (row || sql('SELECT uid FROM users WHERE login=?').get(login)) reject(409,'此用户名不可用');
      const args = [login,salt,hash,box.seal('user:'+login,profile), Date.now()];
      const result = activate
        ? sql('UPDATE users SET login=?,salt=?,verifier=?,profile=?,created=? WHERE uid=1 AND login IS NULL').run(...args)
        : sql('INSERT INTO users(login,salt,verifier,profile,created) VALUES(?,?,?,?,?)').run(...args);
      if (!result.changes) reject(409,'该账户已激活');
      row = sql('SELECT * FROM users WHERE login=?').get(login);
    }
    if (!loginOnly && profile.email) mail.send(row,'verify',profile.email,'',accountOrigin);
    const session = token(), expires = Date.now()+lifetime*1000;
    sql('DELETE FROM sessions WHERE expires<=? OR digest=?').run(Date.now(),oldDigest);
    sql('INSERT INTO sessions VALUES(?,?,?)').run(digest(session), row.uid, expires);
    sql('INSERT INTO session_meta VALUES(?,?,?,?,?)').run(digest(session), randomUUID(), Date.now(), Date.now(), label);
    return json({user:readProfile(row),expires},200,setCookie(session,lifetime));
  }

  const versions=versionsService(context,describe,original);
  function detail(row) {
    const context = row.uid + ':' + row.id;
    const link=sql('SELECT l.public_id AS id,t.reason FROM publication_links l LEFT JOIN takedowns t ON t.public_id=l.public_id WHERE l.bank=?').get(row.id);
    return {id:row.id,author:versions.byline(row),school:versions.tag(row),...versions.current(row.id),...box.open('summary:'+context,row.summary),status:row.status,created:row.created,
      ...(link ? {publicId:link.id,...(link.reason!==null ? {takedown:link.reason} : {})} : {}),
      feedback:row.feedback ? box.open('feedback:'+context,row.feedback) : ''};
  }
  function original(row) { return box.open('bank:'+row.uid+':'+row.id,row.payload); }
  function audit(actor, action, target, detail = '') {
    sql('INSERT INTO audit_log(actor,action,target,detail,created) VALUES(?,?,?,?,?)').run(actor,action,target,detail,Date.now());
  }
  context.audit = audit;
  function review(id,body) {
    const {decision,feedback = ''} = body;
    if (!['approved','rejected'].includes(decision) || typeof feedback !== 'string' || feedback.length > 300) reject(400,'审核结果或评语无效');
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = sql("SELECT * FROM banks WHERE id=? AND status='pending'").get(id);
      if (!row) reject(409,'该投稿已处理或已撤回');
      // Item 11: the reviewer's preview is bound to one submission and one version.
      if (!Number.isSafeInteger(body.submitted) || !Number.isSafeInteger(body.version)) reject(400,'请重新打开预览后再审核');
      if (body.submitted!==row.submitted || body.version!==versions.current(id).version) reject(409,'稿件已变化，请重新查看');
      if (decision === 'approved') versions.publish(row);
      sql('UPDATE banks SET status=?,feedback=? WHERE id=?').run(decision,box.seal('feedback:'+row.uid+':'+id,feedback),id);
      audit(1,'review.'+decision,id);
      db.exec('COMMIT');
      return json({status:decision});
    } catch (err) { db.exec('ROLLBACK'); throw err; }
  }

  async function route(req,address,policy) {
    const {pathname:path, origin:accountOrigin} = new URL(req.url);
    if (accountOrigin !== config.origin && accountOrigin !== config.renderOrigin && accountOrigin !== config.omniOrigin) missing();
    const get = req.method === 'GET';
    if (!get && req.method !== 'POST' && !policy?.name.startsWith('research.')) reject(405,'不支持的请求方式');
    // Default deny: an undeclared route is unreachable, whatever the handlers below contain.
    if (!policy) missing();
    if (+req.headers.get('content-length') > policy.body && !get) reject(413,'文件或请求过大');
    if (config.writesPaused && !get) reject(503,'站点只读维护中，暂不接受任何修改，请稍后再试',{'Retry-After':'120'});
    if (get && path === '/api/ready') {
      const state=watch.readiness(db);
      return json(state,state.ready?200:503);
    }
    if (get) {
      const file=research.asset(accountOrigin,path);
      if (file) return file;
    }
    // Keep legacy Quiz home pages and deep links on the original hosts.
    if (get && accountOrigin===config.omniOrigin && (path==='/' || path==='/index.html'))
      return respond(null,302,{Location:'/omni/'+new URL(req.url).search});
    if (get && (path==='/omni' || path.startsWith('/omni/')))
      return omniAsset(path,respond,item=>asset(item,config,accountOrigin),missing);
    const entry=get && accountOrigin===config.renderOrigin && (path==='/open/omni' || path==='/open/quiz');
    if (get && !entry && !path.startsWith('/api/')) return asset(path,config,accountOrigin);
    // Item 18: public, credential-free responses carry an ETag and a short shared
    // cache. A publish, takedown or credit removal changes the body and so the tag.
    const shared = (body, extra = {}) => {
      const tag = 'W/"' + createHash('sha256').update(body).digest('base64url').slice(0, 22) + '"';
      const head = {...extra, ETag: tag, 'Cache-Control': 'public, max-age=60, stale-while-revalidate=300', Vary: 'Accept-Encoding'};
      if ((req.headers.get('if-none-match') || '').split(/\s*,\s*/).includes(tag)) return new Response(null, {status: 304, headers: {...headers, ...head}});
      return respond(body, 200, head);
    };
    if (get && path === '/api/directory') return shared(schools.get());
    if (get && path === '/api/health') {
      const meta=config.revision ? {'X-Quiz-Revision':config.revision} : {};
      // Only the public health response can be read by the account launcher.
      if (config.renderOrigin && accountOrigin===config.origin)
        meta['Access-Control-Allow-Origin']=config.renderOrigin;
      return json({ok:true},200,meta);
    }
    const archive=path.match(/^\/api\/public\/(public-[a-f0-9-]{36})\/versions(?:\/(\d+))?$/);
    if (get && archive && sql('SELECT 1 FROM takedowns WHERE public_id=?').get(archive[1])) missing();
    if (get && archive) return shared(JSON.stringify(versions.publicHistory(archive[1],Number(archive[2]))),{'Access-Control-Allow-Origin':'*'});
    const publicMatch = path.match(/^\/api\/public(?:\/(public-[a-f0-9-]{36}))?$/);
    if (get && publicMatch) {
      const cors = {'Access-Control-Allow-Origin':'*'};
      const row = r => ({id:r.id,author:r.name || null,...JSON.parse(r.summary)});
      if (!publicMatch[1]) {
        const query = new URL(req.url).searchParams;
        if (!query.has('limit')) {
          // Old clients: the whole list as an array.
          const list = sql('SELECT p.id,p.summary,c.name FROM published p LEFT JOIN credits c ON p.id=c.public_id WHERE p.id NOT IN (SELECT public_id FROM takedowns) ORDER BY p.created DESC, p.id').all();
          return shared(JSON.stringify(list.map(row)),cors);
        }
        // Pages ordered by (created DESC, id); the cursor is the last row's "created.id".
        const limit = Math.min(100, Math.max(1, Number.parseInt(query.get('limit'),10) || 50));
        const cursor = (query.get('cursor') || '').match(/^(\d{1,16})\.(public-[a-f0-9-]{36})$/);
        if (query.get('cursor') && !cursor) reject(400,'分页参数无效');
        const rows = sql(`SELECT p.id,p.summary,p.created,c.name FROM published p LEFT JOIN credits c ON p.id=c.public_id
          WHERE p.id NOT IN (SELECT public_id FROM takedowns) AND (? IS NULL OR p.created<? OR (p.created=? AND p.id>?))
          ORDER BY p.created DESC, p.id LIMIT ?`).all(cursor ? 1 : null, cursor ? Number(cursor[1]) : 0, cursor ? Number(cursor[1]) : 0, cursor ? cursor[2] : '', limit + 1);
        const more = rows.length > limit, page = rows.slice(0, limit), last = page.at(-1);
        return shared(JSON.stringify({items:page.map(row),next:more ? last.created + '.' + last.id : null}),cors);
      }
      const item = sql('SELECT payload FROM published WHERE id=? AND id NOT IN (SELECT public_id FROM takedowns)').get(publicMatch[1]);
      if (!item) missing();
      return shared(item.payload,cors);
    }
    if (path.startsWith('/api/public/')) missing();
    const origin = req.headers.get('origin');
    if ((!get || origin) && origin !== accountOrigin) reject(403,'来源不匹配');
    if (policy.name==='omni.agent') {
      if (!omni.agent) missing();
      throttle('agent-address:'+address,6000);
      return json(await omni.agent(req.headers.get('authorization'),()=>readBody(req,policy.body)));
    }
    const key = req.headers.get('cookie')?.split(/;\s*/).find(s=>s.startsWith(cookie+'='))?.slice(cookie.length+1);
    const sessionDigest = digest(key || '');
    const passwordReset=path.match(/^\/api\/reset\/(request|confirm)$/);
    if (!get && passwordReset) return json(await mail.reset(passwordReset[1],await readBody(req,4096),address,accountOrigin));
    const auth = path.match(/^\/api\/(register|login|activate)$/);
    if (!get && auth) return authenticate(auth[1],await readBody(req,auth[1]==='login' ? 8192 : avatarBodyLimit),address,sessionDigest,deviceLabel(req.headers.get('user-agent')),accountOrigin);
    let user = sql(`SELECT users.*,sessions.expires,m.seen,m.handle FROM sessions JOIN users USING(uid)
      LEFT JOIN session_meta m USING(digest) WHERE digest=? AND expires>?`).get(sessionDigest, Date.now());
    if (user?.seen) {
      // Server-side idle timeout in addition to the absolute lifetime. Sessions from before
      // migration 3 have no metadata and keep only the absolute limit.
      const now=Date.now();
      if (now-user.seen > idleLimit) { sql('DELETE FROM sessions WHERE digest=?').run(sessionDigest); user=undefined; }
      else if (now-user.seen > 60000) sql('UPDATE session_meta SET seen=? WHERE digest=?').run(now,sessionDigest);
    }
    if (entry) {
      const omni=path==='/open/omni';
      const issue=new URL(req.url).searchParams.get('issue');
      const report=!omni && issue && /^[a-z0-9-]+:[\w.-]+$/.test(issue) ? '?issue='+encodeURIComponent(issue) : '';
      const dest=(omni?'/omni/':'/')+report+'#account';
      // Keep the current host if it already has a session. Never forward a
      // cookie or accept a caller-specified destination when choosing a host.
      if (user) return respond(null,303,{Location:dest});
      const title=omni?'Omni':'Quiz Ledger';
      return respond(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
        <title>${title}</title><body>
        <a href="${dest}" data-primary="${config.origin}">${title} · 进入账户 / Open account</a>
        <script src="/js/entry.js"></script></body></html>`,200,{
        'Content-Type':'text/html; charset=utf-8',
        'Content-Security-Policy':"default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; script-src 'self'; connect-src "+config.origin
      });
    }
    if (get && path==='/api/omni/outlook/callback') {
      const result=await omni.outlook.callback(user?.uid,sessionDigest,new URL(req.url));
      return respond(null,303,{Location:'/omni/?outlook='+result+'#account'});
    }
    if (get && path==='/api/omni/outlook/certificate.cer') {
      // Only the public certificate is exported. Provider and account hosts
      // share a persistent signing key, never a user's session cookie.
      return respond(omni.outlook.certificate(),200,{
        'Content-Type':'application/pkix-cert',
        'Content-Disposition':'attachment; filename="Omni-Outlook.cer"'
      });
    }
    const expected=req.headers.get('x-quiz-uid');
    if (expected && (!user || uidText(user.uid)!==expected)) reject(401,'账号已切换');
    if ((policy.access==='session' || policy.access==='owner') && !user) reject(401,'请先登录');
    if (policy.access==='owner' && user.uid!==1) reject(403,'无审核权限');
    if (!get && path === '/api/logout') {
      sql('DELETE FROM sessions WHERE digest=?').run(sessionDigest);
      return json({ok:true},200,setCookie('',0));
    }
    if (get && path === '/api/me') return json(user ? {user:readProfile(user),remaining:user.expires-Date.now()} : {user:null});
    if (!get && path==='/api/directory/request') {
      throttle('missing:'+address,6);
      const data=await readBody(req,4096);
      if (user) checkSession(user.uid,sessionDigest);
      return json(tickets.create(user?.uid || null,{...data,category:'directory'}),201);
    }
    if (!user) reject(401,'请先登录');
    const uid = user.uid;
    async function input(max=8192) {
      const body=await readBody(req,max);
      checkSession(uid,sessionDigest);
      return body;
    }
    if (!get && path==='/api/account/avatar') {
      const body=await input(avatarBodyLimit), changes=checkedAvatars(body);
      const revision=body.avatarRevision;
      if (!Number.isSafeInteger(revision) || revision<0 || revision===Number.MAX_SAFE_INTEGER)
        reject(400,'头像版本号无效');
      const {avatar,avatarFavorites,avatarRevision}=transaction(()=>{
        checkSession(uid,sessionDigest);
        return updateProfile(uid,{...changes,avatarRevision:revision+1},revision);
      });
      return json({avatar,avatarFavorites,avatarRevision});
    }
    const verify=path.match(/^\/api\/email\/(request|confirm)$/);
    if (!get && verify) return json(await mail.verify(verify[1],await input(),user,sessionDigest,accountOrigin));
    const security=path.match(/^\/api\/owner\/mfa\/(begin|enable|disable)$/);
    if (!get && security) return json(await mfa.manage(security[1],user,await input(),sessionDigest));
    if (get && path==='/api/account/sessions') {
      return json(sql(`SELECT m.handle,m.created,m.seen,m.label,s.expires,s.digest=? AS current FROM sessions s
        JOIN session_meta m USING(digest) WHERE s.uid=? AND s.expires>? ORDER BY m.seen DESC`).all(sessionDigest,uid,Date.now())
        .map(r=>({...r,current:r.current===1})));
    }
    if (!get && path==='/api/account/sessions/revoke') {
      const body=await input(1024);
      if (body.scope==='others') sql('DELETE FROM sessions WHERE uid=? AND digest<>?').run(uid,sessionDigest);
      else if (body.scope==='all') { sql('DELETE FROM sessions WHERE uid=?').run(uid); return json({ok:true},200,setCookie('',0)); }
      else if (typeof body.handle==='string') {
        const row=sql('SELECT digest FROM session_meta m JOIN sessions s USING(digest) WHERE m.handle=? AND s.uid=?').get(body.handle,uid);
        if (!row) missing();
        sql('DELETE FROM sessions WHERE digest=?').run(row.digest);
        if (row.digest===sessionDigest) return json({ok:true},200,setCookie('',0));
      } else reject(400,'请选择要退出的设备');
      return json({ok:true});
    }
    if (!get && path==='/api/account/password') {
      const body=await input();
      requireNewPassword(body.next);
      await reauth(user,body,sessionDigest);
      if (uid===1) mfa.verify(body.otp);
      const salt=randomBytes(16), hash=await verifier(body.next,salt);
      if (!hash) reject(429,'服务繁忙，请稍后重试');
      transaction(()=>{
        checkSession(uid,sessionDigest);
        sql('UPDATE users SET salt=?,verifier=? WHERE uid=?').run(salt,hash,uid);
        sql("DELETE FROM challenges WHERE uid=? AND purpose='reset'").run(uid);
        sql('DELETE FROM sessions WHERE uid=? AND digest<>?').run(uid,sessionDigest);
      });
      return json({ok:true});
    }
    if (get && path==='/api/account/storage') return json(storage.usage(uid));
    if (get && path==='/api/account/export') {
      throttle('export:'+uid,10);
      const profile=readProfile(user);
      delete profile.owner; delete profile.mfa;
      const banks=sql('SELECT * FROM banks WHERE uid=? ORDER BY created').all(uid).map(row=>({...detail(row),
        original:original(row),versions:versions.history(row.id,uid).map(v=>({number:v.number,note:v.note,created:v.created}))}));
      const credits=sql('SELECT public_id,name FROM credits WHERE uid=?').all(uid);
      const data={profile,banks,published:credits,practice:practice.read(uid),questionTemplates:templates.read(uid),tickets:tickets.list(uid).own,
        rankings:{settings:rankings.settings(uid),totals:sql('SELECT bank_id,attempts,correct FROM ranking_totals WHERE uid=?').all(uid)},
        sessions:sql('SELECT count(*) AS n FROM sessions WHERE uid=? AND expires>?').get(uid,Date.now()).n};
      const body=JSON.stringify(data);
      return json({app:'quiz-ledger-account-export',version:1,exportedAt:new Date().toISOString(),
        sha256:digest(body),data},200,{'Content-Disposition':'attachment; filename="quiz-ledger-account.json"'});
    }
    if (!get && path==='/api/account/delete') {
      if (uid===1) reject(403,'站长账号不能自助注销');
      const body=await input();
      if (body.confirm!=='DELETE') reject(400,'请填写 DELETE 确认');
      await reauth(user,body,sessionDigest);
      transaction(()=>{
        checkSession(uid,sessionDigest);
        sql('DELETE FROM banks WHERE uid=?').run(uid);
        if (config.researchDir) sql('INSERT OR REPLACE INTO metadata(key,value) VALUES(?,?)')
          .run('research-retire:'+uidText(uid),uidText(uid));
        sql('DELETE FROM users WHERE uid=?').run(uid);
        rankings.forget(uid);
      });
      omni.outlook.cancel(uid);
      if (config.researchDir) await clearLibrary(uidText(uid));
      return json({ok:true},200,setCookie('',0));
    }
    if (policy.name.startsWith('research.')) {
      throttle('research:'+uid,1500);
      if (path.endsWith('/metadata') || path.endsWith('/fetch-pdf')) throttle('research-public:'+uid,40);
      if (path.endsWith('/import') || path.endsWith('/export')) throttle('research-archive:'+uid,30);
      return research.handle(req,uidText(uid),()=>checkSession(uid,sessionDigest));
    }
    if (path.startsWith('/api/rankings/')) {
      const name=path.slice('/api/rankings/'.length), query=new URL(req.url).searchParams;
      if (name==='settings') return json(get ? rankings.settings(uid) : rankings.updateSettings(uid,await input(1024)));
      if (get && name==='accuracy') { throttle('rank-read:'+uid,600); return json(rankings.accuracy(uid,query)); }
      if (get && name==='volume') { throttle('rank-read:'+uid,600); return json(rankings.volume(uid,query)); }
      if (get && name==='banks') return json(rankings.boards());
      if (!get && name==='rounds') { throttle('rank-round:'+uid,300); return json(rankings.registerRound(uid,await input(512*1024))); }
      if (!get && name==='answers') { throttle('rank-answer:'+uid,3000); return json(rankings.answer(uid,await input(8192))); }
      const close=name.match(/^rounds\/(rr-[a-f0-9-]{36})\/finish$/);
      if (!get && close) { await input(1024); return json(rankings.finish(uid,close[1])); }
      missing();
    }
    if (path==='/api/practice/ops' && !get) { throttle('practice-ops:'+uid,1200); return json(practice.ops(uid,await input(1024*1024))); }
    if (path==='/api/practice') return json(get ? practice.read(uid) : practice.write(uid,await input(8*1024*1024)));
    if (path==='/api/question-templates')
      return json(get ? templates.read(uid) : templates.write(uid,await input(validation.templateLimit+1024)));
    if (path.startsWith('/api/omni/')) return json(await omni(path.slice('/api/omni/'.length),uid,get,input,expected,{origin:accountOrigin,session:sessionDigest}));
    if (path==='/api/tickets') return get ? json(tickets.list(uid)) : json(tickets.create(uid,await input()),201);
    if (path==='/api/owner/tickets' && !get) return json(tickets.decide(uid,await input()));
    if (path === '/api/banks') {
      if (get) return json(sql('SELECT id,uid,summary,status,created,feedback FROM banks WHERE uid=? ORDER BY created DESC').all(uid).map(detail));
      throttle('upload:'+uid, 30);
      const raw = validation.withCatalogTerm(await input(validation.limit),builtins);
      const info=classify(raw?.course);
      let clean;
      try { clean = validation.publishable(raw,info.school); } catch (err) { reject(400,err.message); }
      if (sql('SELECT count(*) AS n FROM banks WHERE uid=?').get(uid).n >= 50) reject(409,'私有题库已达 50 份上限');
      const id = 'private-' + randomUUID(), ctx = uid+':'+id;
      const sealedSummary=box.seal('summary:'+ctx,describe(clean)), sealed=box.seal('bank:'+ctx,raw);
      storage.require(uid,'bank',Buffer.byteLength(sealed)+Buffer.byteLength(sealedSummary));
      sql('INSERT INTO banks(id,uid,summary,payload,created) VALUES(?,?,?,?,?)').run(id,uid,sealedSummary,sealed,Date.now());
      return json({id,status:'private'},201);
    }
    const revision=path.match(/^\/api\/banks\/(private-[a-f0-9-]{36})\/versions(?:\/(\d+))?$/);
    if (revision) {
      if (get) return json(versions.history(revision[1],uid,Number(revision[2])));
      if (revision[2]) missing();
      throttle('upload:'+uid,30);
      const body=await input(validation.limit+4096);
      return json(versions.revise(revision[1],uid,{...body,bank:validation.withCatalogTerm(body.bank,builtins)}),201);
    }
    const match = path.match(/^\/api\/banks\/(private-[a-f0-9-]{36})(?:\/(submit|withdraw|remove|preview|grant))?$/);
    if (match) {
      const [,id,op] = match;
      const row = sql('SELECT * FROM banks WHERE id=? AND (uid=? OR ?=1)').get(id,uid,uid);
      // The owner sees another user's bank only through the allow-listed preview of a pending submission.
      if (!row || (!get && row.uid !== uid)) missing();
      if (row.uid !== uid && (op !== 'preview' || row.status !== 'pending')) missing();
      if (get && !op) return json(original(row));
      if (!get && op === 'grant') {
        const body=await input(1024), days=body.days;
        if (days===0) { sql('DELETE FROM access_grants WHERE bank=?').run(id); audit(uid,'grant.revoke',id); return json({ok:true}); }
        if (![1,3,7].includes(days)) reject(400,'授权期限只能是 1、3 或 7 天');
        const expires=Date.now()+days*86400000;
        sql('INSERT OR REPLACE INTO access_grants VALUES(?,?)').run(id,expires);
        audit(uid,'grant.create',id,String(days));
        return json({expires});
      }
      if (get && op === 'preview') {
        const summary=detail(row);
        return json(validation.publishable(original(row),summary.school));
      }
      if (!get && op === 'remove') {
        sql('DELETE FROM banks WHERE id=? AND uid=?').run(id,uid);
        return json({ok:true});
      }
      if (!get && op === 'withdraw') sql('DELETE FROM access_grants WHERE bank=?').run(id);
      if (!get && (op === 'submit' || op === 'withdraw')) {
        const submit = op === 'submit';
        const options=submit?await input():{};
        if (options.signed!==undefined && typeof options.signed!=='boolean') reject(400,'请确认署名设置');
        const school=options.school ?? '';
        if (submit) {
          const info=classify(original(row).course);
          if (school!==info.school) reject(400,info.scope==='general' ? '通用题库不能指定学校' : '请在投稿前确认公开该课程的开课学校');
        }
        transaction(()=>{
          if (submit && !Number.isSafeInteger(options.version)) reject(400,'请先预览当前版本再投稿');
          if (submit && options.version!==versions.current(id).version) reject(409,'题库已更新，请刷新预览');
          sql('DELETE FROM school_tags WHERE bank=?').run(id);
          if (school) sql('INSERT INTO school_tags VALUES(?,?)').run(id,box.seal('tag:'+id,school));
          const result = sql('UPDATE banks SET status=?,submitted=? WHERE id=? AND uid=? AND status=?')
            .run(submit?'pending':'private',submit?Date.now():null,id,uid,submit?'private':'pending');
          if (!result.changes) reject(409,'题库状态已变化，请刷新');
          sql('INSERT OR REPLACE INTO submission_options(bank,signed) VALUES(?,?)').run(id,options.signed===true?1:0);
        });
        return json({ok:true});
      }
    }
    if (path.startsWith('/api/owner/')) {
      if (uid !== 1) reject(403,'无审核权限');
      if (get && path === '/api/owner/queue') {
        return json(sql("SELECT id,uid,summary,status,created,submitted FROM banks WHERE status='pending' ORDER BY submitted").all()
          .map(r => ({...detail(r),submitted:r.submitted})));
      }
      const reviewMatch = path.match(/^\/api\/owner\/review\/(private-[a-f0-9-]{36})$/);
      if (!get && reviewMatch) return review(reviewMatch[1],await input());
      const takedown = path.match(/^\/api\/owner\/public\/(public-[a-f0-9-]{36})\/(takedown|restore)$/);
      if (!get && takedown) {
        const body=await input(4096), restore=takedown[2]==='restore';
        if (!restore && (typeof body.reason!=='string' || !body.reason.trim() || body.reason.length>300)) reject(400,'请填写 1–300 字的下架原因');
        rankings.takedown(takedown[1],restore?'':body.reason.trim(),restore);
        audit(uid,restore?'public.restore':'public.takedown',takedown[1],restore?'':body.reason.trim());
        return json({ok:true,status:restore?'restored':'taken_down'});
      }
      if (get && path==='/api/owner/metrics') return json(watch.snapshot(db,{limits:budgets.stats(),storage:storage.site(),migrations:sql('SELECT version,name,applied FROM schema_migrations ORDER BY version').all(),
        // Latest privacy-journal number and highest issued account number: record off-site so an offline restore stays anchored.
        privacySeq:Number(sql("SELECT value FROM metadata WHERE key='privacy_seq'").get()?.value||0),
        issuedUid:Math.max(Number(sql("SELECT seq FROM sqlite_sequence WHERE name='users'").get()?.seq||0),Number(sql('SELECT coalesce(max(uid),0) AS m FROM users').get()?.m||0))}));
      if (get && path==='/api/owner/rankings/verify') return json(rankings.verify());
      if (!get && path==='/api/owner/rankings/rebuild') { await input(1024); return json({rows:rankings.rebuild(),...rankings.verify()}); }
      const originalMatch = path.match(/^\/api\/owner\/original\/(private-[a-f0-9-]{36})$/);
      if (get && originalMatch) {
        // Only with the author's time-limited grant, a fresh owner session check and an audit record.
        const row=sql('SELECT b.* FROM banks b JOIN access_grants g ON g.bank=b.id WHERE b.id=? AND g.expires>?').get(originalMatch[1],Date.now());
        if (!row) reject(403,'作者未授权查看原件或授权已过期');
        if (mfa.active() && Date.now()-(user.seen || 0) > 15*60000) reject(403,'请重新登录后再查看原件');
        audit(uid,'original.read',row.id);
        return json(original(row));
      }
      if (get && path === '/api/owner/audit') {
        return json(sql('SELECT actor,action,target,detail,created FROM audit_log ORDER BY id DESC LIMIT 200').all());
      }
      const lookup = path.match(/^\/api\/owner\/users\/(\d{9})$/);
      if (get && lookup) {
        const other = sql('SELECT * FROM users WHERE uid=? AND login IS NOT NULL').get(Number(lookup[1]));
        if (!other) missing();
        const list = sql('SELECT id,uid,summary,status,created,feedback FROM banks WHERE uid=?').all(other.uid);
        // Study and contact details and the avatar collection stay hidden by default.
        const {username,uid:shown,avatar}=readProfile(other);
        audit(uid,'user.lookup',shown);
        return json({user:{username,uid:shown,avatar},banks:list.map(detail)});
      }
    }
    missing();
  }
  return {
    async fetch(req,address='local') {
      const started=performance.now(), id=randomUUID().slice(0,8);
      let path='/';
      try { path=new URL(req.url).pathname; } catch {}
      const policy=policyFor(req.method,path);
      let response;
      try { response = await route(req,address,policy); }
      catch (e) {
        if (e instanceof Response) response = e;
        else {
          console.error('Request failed', id, e.code || e.name);
          response = json({error:'服务暂不可用',requestId:id},500);
        }
      }
      const body=Buffer.from(await response.arrayBuffer());
      const headers=new Headers(response.headers);
      headers.set('X-Request-Id',id);
      watch.record({id,method:req.method,route:policy?.name || 'unmatched',status:response.status,ms:performance.now()-started,bytes:body.length});
      return new Response(response.status===204||response.status===304?null:body,{status:response.status,headers});
    },
    metrics:()=>watch.snapshot(db),
    close() { closing=true; clearInterval(cleanup); omni.outlook.close(); watch.close(); db.close(); }
  };
}
