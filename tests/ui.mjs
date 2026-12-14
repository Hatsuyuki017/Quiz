// Optional DOM integration smoke test. node tests/ui.mjs after installing linkedom.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInContext, createContext } from 'node:vm';
import { setTimeout as wait } from 'node:timers/promises';
import { totp } from '../server/mfa.mjs';
import { createApp } from '../server/app.mjs';
import { token, digest } from '../server/secrets.mjs';
import { readConfig } from '../server/config.mjs';
const {parseHTML} = await import(process.env.QL_TEST_DOM || 'linkedom/worker');
const activation = token(), origin = 'https://tests.invalid';
const config = readConfig({DATA_KEY:token(),OWNER_SETUP_HASH:digest(activation),APP_ORIGIN:origin});
const outbox=[];
config.sendMail=async message=>outbox.push(message);
// Item 05's 60-second per-recipient cooldown is covered in tests/budgets.test.mjs;
// this smoke flow requests codes back to back, so the cooldown is off here.
config.mailLimits={cooldownMs:0};
const mailboxItem={id:'test',subject:'Test <b>subject</b>',from:{emailAddress:{name:'Test'}},
  bodyPreview:'请在明天前确认会议时间。',importance:'high',isRead:false,
  receivedDateTime:new Date().toISOString(),webLink:'https://outlook.live.com/owa/?ItemID=test'};
const delta='https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta';
config.outlook={async fetchImpl(url) {
  if (String(url)==='https://login.microsoftonline.com/common/oauth2/v2.0/token')
    return Response.json({scope:'Mail.Read',access_token:token(),refresh_token:token(),token_type:'Bearer',expires_in:3600});
  if (String(url).startsWith(delta+'?')) return Response.json({value:[mailboxItem],'@odata.deltaLink':delta+'?$deltatoken=next'});
  throw Error('Unexpected Microsoft endpoint');
}};
const app = createApp(':memory:',config);
const html = readFileSync('index.html','utf8');
const template = JSON.parse(readFileSync('templates/bank.template.json'));
const {window:dom} = parseHTML(html);
// Browser form and dialog APIs absent in linkedom.
Object.defineProperty(dom.HTMLElement.prototype,'elements',{get(){
  return {namedItem:name=>this.querySelector('[name="'+name+'"]')};
}});
const event = type=>new dom.Event(type,{bubbles:true,cancelable:true});
const change = el=>el.dispatchEvent(event('change'));
function inputValue(view,id,value) {
  const el=view.$(id);
  el.value=value;
  el.dispatchEvent(event('input'));
}
const options=(view,id)=>[...view.$(id).querySelectorAll('option')].map(o=>o.value);
function checkTermFilter(view,...terms) {
  assert.equal(view.$('termFilter').hidden,!terms.length);
  assert.equal(view.$('termSearch').disabled,!terms.length);
  assert.deepEqual(options(view,'termSearch'),['',...terms]);
}
const select = (el,value)=>{
  const option = [...el.querySelectorAll('option')].find(o=>o.value===value);
  assert(option,'Missing option '+value);
  option.selected=true;
  change(el);
};
async function until(predicate,attempts=200) {
  for(let i=0;i<attempts;i++) { if (predicate()) return; await wait(10); }
  assert.fail('Timed out waiting for '+predicate.toString());
}

async function page(hash, cookie='', mode='host', unavailable=new Set(), values=new Map(), browser={}) {
  const base=mode==='omni'?origin+'/omni/':origin+'/';
  const {document} = parseHTML(mode==='omni'?await (await app.fetch(new Request(base))).text():html);
  Object.defineProperty(document,"compatMode",{value:"CSS1Compat"});
  const calls = [];
  const $=id=>document.getElementById(id);
  const view = {cookie,unavailable};
  const location={protocol:mode==='disk'?'file:':'https:',origin,replace(h){this.hash=h;},reload(){view.reload=true;},assign(url){view.assigned=url;}};
  const navigate=url=>{
    const {href,hash,search}=new URL(url,base);
    Object.assign(location,{href,hash,search});
  };
  navigate(hash);
  const window = {
    document,location, console, AbortController, TextDecoder, URL, crypto,
    history:{replaceState:(_,__,url)=>navigate(url)},
    addEventListener(){}, removeEventListener(){}, scrollTo(){}, scrollY:0, clearTimeout,
    setTimeout:(fn,ms)=>setTimeout(fn,ms).unref(),
    FormData:class {
      constructor(form) {
        return [...form.querySelectorAll('[name]')].filter(e=>!e.disabled && (e.type!=='radio'||e.hasAttribute('checked'))).map(e=>[e.name,e.value || '']);
      }
    },
    localStorage:{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)},
    async fetch(url,opts={}) {
      const path = new URL(url,base).pathname;
      calls.push(path);
      if (unavailable.has(path)) throw new Error('测试断网');
      const headers = {...opts.headers,origin};
      if (opts.credentials!=='omit') headers.cookie=view.cookie;
      const res=await app.fetch(new Request(origin+path,{...opts,headers}));
      if (res.headers.has('set-cookie')) view.cookie=res.headers.get('set-cookie').split(';')[0];
      return res;
    }
  };
  Object.assign(window,browser);
  window.window = window;
  const ctx = createContext(window);
  for(const dia of document.querySelectorAll('dialog')) {
    dia.showModal=()=>{dia.open=true;};
    dia.close=()=>{dia.open=false;dia.dispatchEvent(event('close'));};
  }
  // js/offline.js writes the banks/bundle.js tag on file:// pages; run it in place like a parser would.
  document.write=html=>{const m=/src="([^"]+)"/.exec(html); if(m) runInContext(readFileSync(m[1],'utf8'),ctx,{filename:m[1]});};
  for(const script of document.querySelectorAll('script[src]')) {
    const src=script.getAttribute('src');
    const source=mode==='host'||mode==='omni' ? await (await window.fetch(src)).text() : readFileSync(src,'utf8');
    runInContext(source,ctx,{filename:src});
  }
  const QL=window.QL;
  await until(()=>QL.app.isReady());
  return Object.assign(view,{$,QL,values,calls,document,location});
}

async function submitFeature(p,task,values={}) {
  const form=p.document.querySelector('[data-task="'+task+'"]');
  assert(form,'Missing form '+task);
  for (const [field,value] of Object.entries(values)) {
    const el=form.elements.namedItem(field);
    if (el.tagName==='SELECT') select(el,value);
    else el.value=value;
  }
  form.dispatchEvent(event('submit'));
  await until(()=>!form.isConnected || !form.querySelector('button[type="submit"]').disabled);
  const message=form.querySelector('[role="alert"]');
  assert(!message.classList.contains('account-error')||!message.textContent,message.textContent);
}

function checkMeter(view,done,rate) {
  const meter=view.$('meter');
  assert.deepEqual([...meter.querySelectorAll('.meter__v')].map(el=>el.textContent),[done,rate]);
  const [attempted,total]=done.split(' / ').map(Number);
  assert.equal(meter.querySelector('.meter__bar i').style.width,(total?attempted/total*100:0).toFixed(1)+'%');
}
// Starting a round, selecting courses and writing notes do not count as practice.
const progress=await page('#home','','disk');
const journal=progress.QL.store;
const [one,two]=progress.QL.catalog.banks.mao.questions;
const another=progress.QL.catalog.banks.xi.questions[0];
const attempt=(q,right)=>{ journal.record(q,'A','A',right,[]); progress.QL.render(); };
checkMeter(progress,'0 / 0','—');
progress.QL.actions['toggle-course']('xi');
journal.setNote(one.key,'复习');
progress.QL.quiz.start({courses:['mao','xi']});
progress.QL.render();
checkMeter(progress,'0 / 0','—');
progress.QL.quiz.finish();
attempt(one,false);
checkMeter(progress,'1 / 245','0%');
attempt(one,true);
attempt(one,true);
checkMeter(progress,'1 / 245','0.4%');
attempt(two,false);
checkMeter(progress,'2 / 245','0.4%');
attempt(another,true);
checkMeter(progress,'3 / 387','0.5%');
assert.match(progress.$('meter').querySelectorAll('.meter__row')[1].title,/2.*387/);
inputValue(progress,'schoolSearch','阿德莱德大学');
progress.QL.actions['clear-hidden']();
journal.clearHistory();
progress.QL.render();
checkMeter(progress,'3 / 387','0.5%');
assert.equal(progress.QL.agg(['mao','xi']).attempts,5);
assert.equal(progress.QL.agg(['mao','xi']).correct,3);
const persisted=await page('#stats','','disk',new Set(),progress.values);
checkMeter(persisted,'3 / 387','0.5%');
journal.clearAll();
progress.QL.render();
checkMeter(progress,'0 / 0','—');

const offline=await page('#home','','disk');
assert.equal(offline.QL.agg(['mao','xi']).total,387);
assert.equal(offline.document.querySelectorAll('.course').length,5);
const au=['statx303-2026s2','ao-2026s2','stat3006-2026s2'];
// The published baseline may grow when Quizzz adds new questions.
assert(offline.QL.agg(au).total>=532);
for (const [i,id] of au.entries()) {
  const bank=offline.QL.catalog.banks[id];
  assert.equal(bank.course.institution,'Adelaide University');
  assert.equal(bank.course.term,'2026-s2');
  assert.equal(bank.issues.length,0);
  assert(bank.questions.length>=[232,150,150][i]);
  const round=offline.QL.quiz.start({courses:[id]});
  assert.equal(round.items.length,bank.questions.length);
  for (const key of round.items) {
    const q=offline.QL.catalog.question(key);
    assert.equal(q.bank,id);
    assert.equal(offline.QL.quiz.grade(q,q.answer).ok,true,key);
  }
  offline.QL.quiz.finish();
  const diagrams=bank.questions.filter(q=>q.figure);
  assert(diagrams.length>=[20,11,18][i]);
  assert(diagrams.every(q=>offline.QL.catalog.figureSrc(q).startsWith('data:image/svg+xml')));
  const card=offline.document.querySelector('[data-act="toggle-course"][data-arg="'+id+'"]');
  assert.match(card.textContent,/阿德莱德大学26S2/);
}
assert.equal(offline.$('courseSearch').getAttribute('list'),'courseNames');
assert.equal(options(offline,'courseNames').length,5);
checkTermFilter(offline);
inputValue(offline,'schoolSearch','阿德莱德');
checkTermFilter(offline);
inputValue(offline,'schoolSearch','阿德莱德大学');
checkTermFilter(offline,'2026-s2');
assert.deepEqual(options(offline,'courseNames').sort(),au.map(id=>offline.QL.catalog.courses[id].title).sort());
inputValue(offline,'courseSearch','Advanced Optimisation');
assert.equal(offline.$('matchCount').textContent,'1 / 5');
inputValue(offline,'schoolSearch','中国海洋大学');
checkTermFilter(offline,'2026-spring');
assert.equal(offline.$('courseSearch').value,'');
assert.equal(offline.$('matchCount').textContent,'2 / 5');
select(offline.$('termSearch'),'2026-spring');
inputValue(offline,'schoolSearch','');
checkTermFilter(offline);
assert.equal(offline.$('matchCount').textContent,'5 / 5');
inputValue(offline,'schoolSearch','Adelaide University');
select(offline.$('termSearch'),'2026-s2');
assert.equal(offline.$('matchCount').textContent,'3 / 5');
assert.match(offline.$('matchMessage').textContent,/毛概/);
offline.QL.actions['toggle-course'](au[0]);
assert.deepEqual(Array.from(offline.QL.setupOpts().courses),[au[0]]);
assert.equal(offline.QL.quiz.pool(offline.QL.setupOpts()).length,offline.QL.catalog.banks[au[0]].questions.length);
assert(offline.$('matchHint').hidden);
// Changing filters should keep selections the learner made explicitly.
inputValue(offline,'schoolSearch','中国海洋大学');
select(offline.$('termSearch'),'2026-spring');
offline.QL.actions['toggle-course']('mao');
assert.deepEqual(Array.from(offline.QL.setupOpts().courses),['mao',au[0]]);
inputValue(offline,'schoolSearch','阿德莱德大学');
select(offline.$('termSearch'),'2026-s2');
assert(!offline.$('clearHidden').hidden);
offline.QL.actions['clear-hidden']();
assert.deepEqual(Array.from(offline.QL.setupOpts().courses),[au[0]]);
assert(offline.$('matchHint').hidden);
for (const school of ['阿德莱德大学','Adelaide University']) {
  offline.$('schoolSearch').value=school;
  offline.$('schoolSearch').dispatchEvent(event('input'));
  assert.equal(offline.$('matchCount').textContent,'3 / 5');
}
offline.$('courseSearch').value='stat3006';
offline.$('courseSearch').dispatchEvent(event('input'));
assert.equal(offline.$('matchCount').textContent,'1 / 5');
assert(!offline.document.querySelector('[data-arg="stat3006-2026s2"]').hidden);
await offline.QL.actions['clear-search']();
checkTermFilter(offline);
offline.$('courseSearch').value='习 概';
offline.$('courseSearch').dispatchEvent(event('input'));
assert.equal(offline.$('matchCount').textContent,'1 / 5');
await offline.QL.actions['clear-search']();
assert.equal(offline.$('matchCount').textContent,'5 / 5');

await offline.QL.actions.space('private');
offline.QL.render();
assert(!offline.$('accountForm'));
assert.equal(offline.calls.length,0);

const publicOnly=await page('#contribute','','disk');
assert(!publicOnly.$('view').querySelector('a[href="#account"]'));
assert(publicOnly.$('view').querySelector('a[href$="/docs/CONTRIBUTING.md"]'));
assert.match(publicOnly.$('view').textContent,/不会上传/);
const beforeFileCheck=publicOnly.calls.slice();
publicOnly.$('bankFile').files=[{name:'bank.template.json',size:JSON.stringify(template).length,arrayBuffer:async()=>Buffer.from(JSON.stringify(template))}];
change(publicOnly.$('bankFile'));
await until(()=>publicOnly.$('bankResult').textContent.includes('校验通过'));
assert.deepEqual(publicOnly.calls,beforeFileCheck);
let copiedPrompt;
const clipboard={async writeText(text){copiedPrompt=text;}};
const submission=await page('#contribute','','host',undefined,undefined,{navigator:{clipboard}});
assert(submission.$('view').querySelector('a[href="#account"]'));
const templateLink=submission.$('viewRight').querySelector('a[download]');
assert.equal(templateLink.getAttribute('download'),'bank.template.json');
assert.equal(templateLink.getAttribute('href'),'templates/bank.template.json');
assert.match(templateLink.textContent,/下载 JSON 题库模板/);
const copyPrompt=()=>submission.document.querySelector('[data-act="copy"][data-arg="bankPrompt"]').click();
for (const [lang,message] of [['en','Copied'],['zh','复制成功']]) {
  submission.QL.actions.lang(lang);
  const box=submission.$('bankPrompt'), prompt=box.textContent;
  const links=['https://study.hatsuyuki.app/#contribute','https://study.hatsuyuki.app/templates/bank.template.json'];
  assert.deepEqual([...box.querySelectorAll('a')].map(a=>a.getAttribute('href')),links);
  for (const type of ['true_false','single_choice','multiple_choice','fill_blank']) assert(prompt.includes(type));
  const sample=JSON.parse(prompt.split('\n').find(line=>line.startsWith('{')));
  submission.QL.validation.publishable(sample);
  submission.QL.validation.offering(sample.course);
  copyPrompt();
  await until(()=>submission.$('copyFeedback').textContent.trim()===message);
  assert(submission.$('copyFeedback').querySelector('svg'));
  assert.equal(copiedPrompt,prompt);
  for (const url of links) assert(copiedPrompt.includes(url));
  assert.match(copiedPrompt,lang==='zh' ? /完整读取.*标准 JSON 模板[\s\S]+读完模板后，再将.*Word/ : /read the entire standard JSON template[\s\S]+after reading the template, convert.*Word/);
}
clipboard.writeText=async()=>{throw Error('Clipboard unavailable');};
copyPrompt();
await until(()=>submission.$('toast').textContent.includes('复制失败'));
assert.equal(submission.$('copyFeedback').textContent.trim(),'');
clipboard.writeText=async text=>{copiedPrompt=text;};
copyPrompt();
await until(()=>submission.$('copyFeedback').textContent.trim()==='复制成功');
assert(!submission.$('toast').classList.contains('is-on'));
// Fake the responsive breakpoint, idle timer and window events without sleeping.
{
  const mobile=new EventTarget(), events=new EventTarget(), timers=new Set();
  const hover={matches:true}, reduced={matches:true};
  mobile.matches=true;
  const view=await page('#palette','','disk',undefined,undefined,{
    innerWidth:1280,innerHeight:800,
    matchMedia:query=>query.includes('max-width')?mobile:query.includes('reduced-motion')?reduced:
      query.includes('any-hover')?hover:{matches:!hover.matches},
    addEventListener:events.addEventListener.bind(events),
    setTimeout(fn,ms){
      if(ms!==3000) return setTimeout(fn,ms).unref();
      timers.add(fn);
      return fn;
    },
    clearTimeout(fn){if(!timers.delete(fn)) clearTimeout(fn);}
  });
  const nav=view.$('nav'), idle=()=>nav.classList.contains('is-idle');
  const expire=()=>{assert.equal(timers.size,1);const [fn]=timers;timers.clear();fn();assert(idle());};
  assert(!idle());
  expire();
  for (const type of ['scroll','touchmove','scroll','hashchange']) {
    events.dispatchEvent(new Event(type));
    assert(!idle());
    events.dispatchEvent(new Event(type));
    expire();
  }
  nav.dispatchEvent(event('scroll'));
  assert(!idle());
  expire();
  view.$('showNav').click();
  assert(!idle());
  expire();
  mobile.matches=false;
  mobile.dispatchEvent(new Event('change'));
  events.dispatchEvent(new Event('scroll'));
  assert(!idle());
  assert.equal(timers.size,0);

  const board='markov-blackboard';
  const checkSummary=(id,ctx=view)=>{
    const panel=ctx.$('palNow'), p=ctx.QL.palette(id), zh=ctx.QL.lang==='zh';
    assert.equal(ctx.QL.currentPalette().id,id);
    assert.equal(ctx.document.documentElement.dataset.palette,id);
    assert.equal(panel.querySelector('.eyebrow').textContent,ctx.QL.t('pal.current'));
    assert.equal(panel.querySelector('.pal-now__name').textContent,zh?p.z:p.n);
    assert.equal(panel.querySelector('.pal-now__bio').textContent,zh?p.bio:p.be);
    assert.equal(!!panel.querySelector('.deluxe-tag'),ctx.QL.isDeluxe(p));
    assert(!panel.querySelector('[data-act="pal-apply"],[data-act="pal-cancel"]'));
    assert.deepEqual([...panel.querySelectorAll('.tag')].map(el=>el.textContent),
      ['pal.g.'+p.g,'pal.h.'+p.h,'pal.s.'+p.s,p.dark?'pal.dark':'pal.light'].map(key=>ctx.QL.t(key)));
    assert.deepEqual([...panel.querySelectorAll('.pal-now__sw i')].map(i=>i.style.background),[p.bg,...p.cats]);
  };
  checkSummary(board);
  assert.equal(view.QL.store.pref('palette'),undefined);
  assert.equal(view.document.querySelector('.pcard[aria-pressed="true"]').dataset.arg,board);
  assert.equal(view.document.documentElement.style.getPropertyValue('--p-bg'),'#103536');
  const rule=view.$('paletteRule');
  assert.equal(rule.getAttribute('aria-hidden'),'true');
  const initialRule=rule.innerHTML;
  for(const p of view.QL.PALETTES){
    const art=view.QL.paletteRule(p);
    if(p.id==='guns-n-roses') assert.equal(art,''); // The rose is drawn in CSS.
    else assert(art.includes('<svg')&&!art.includes('undefined'),p.id);
  }
  const crests=['attack-on-titan','ghost-of-tsushima','slam-dunk'];
  const deluxe=[board,'zima-blue',...crests,'guns-n-roses','unknown-pleasures','cyberpunk-edgerunners','kanagawa','aladdin-sane','dark-side-of-the-moon'];
  const listed=()=>[...view.$('palList').querySelectorAll('.pcard')].map(el=>el.dataset.preview);
  const filter=(key,id)=>view.document.querySelector('[data-act="pal-filter"][data-key="'+key+'"][data-arg="'+id+'"]').click();
  const all=listed();
  assert.equal(all.length,view.QL.PALETTES.length);
  assert.equal(new Set(all).size,all.length);
  assert.deepEqual(all.slice(0,deluxe.length),deluxe);
  assert.equal(view.$('palList').querySelectorAll('.pcard .deluxe-tag').length,deluxe.length);
  filter('g','deluxe');
  assert.deepEqual(listed(),deluxe);
  for(const id of crests){
    const card=view.document.querySelector('.pcard[data-preview="'+id+'"]');
    assert(card.querySelector('.pcard__plate .ico--'+id));
    assert(card.querySelector('.pcard__art .crest-rule .ico--'+id));
  }
  filter('h','blue');
  assert(listed().includes('attack-on-titan'));
  assert.equal(view.QL.palette('attack-on-titan').cats[0],'#12395E');
  filter('h','all');
  filter('d','dark');
  assert.deepEqual(listed(),[board,'guns-n-roses','unknown-pleasures','dark-side-of-the-moon']);
  filter('h','cyan');
  assert(listed().includes(board));
  filter('h','all');
  inputValue(view,'palSearch','gnr');
  assert.deepEqual(listed(),['guns-n-roses']);
  view.document.querySelector('[data-act="pal-reset"]').click();
  filter('g','film');
  assert.equal(listed()[0],'zima-blue');
  assert.equal(listed().length,view.QL.PALETTES.filter(p=>p.g==='film').length);
  filter('g','all');
  assert.deepEqual(listed(),all);
  const card=id=>view.$('palList').querySelector('[data-preview="'+id+'"]');
  const peek=view.$('peek'), visible=()=>peek.classList.contains('is-on');
  const pointer=(id,type='pointerover',pointerType='mouse')=>
    card(id).querySelector('.pcard__name').dispatchEvent(Object.assign(event(type),{pointerType}));
  const selectPalette=(id,pointerType='mouse',detail=1)=>{
    card(id).dispatchEvent(Object.assign(event('click'),{pointerType,detail,clientX:90,clientY:210}));
    assert(!visible());
    checkSummary(id);
    assert.equal(card(id).getAttribute('aria-pressed'),'true');
    assert.equal(view.$('palList').querySelectorAll('.pcard.is-on').length,1);
  };

  // Hover affects only the floating sample. Leaving, Escape or scrolling dismisses it.
  pointer('zima-blue');
  assert(visible());
  assert.equal(peek.dataset.palette,'zima-blue');
  checkSummary(board);
  assert.equal(rule.innerHTML,initialRule);
  pointer('zima-blue','pointerout');
  assert(!visible());
  pointer('attack-on-titan');
  assert(visible());
  assert(peek.querySelector('.peek__mark .ico--attack-on-titan'));
  view.document.dispatchEvent(Object.assign(event('keydown'),{key:'Escape'}));
  assert(!visible());
  pointer('slam-dunk');
  assert(visible());
  view.$('view').dispatchEvent(event('scroll'));
  assert(!visible());
  checkSummary(board);
  assert.equal(view.QL.store.pref('palette'),undefined);

  selectPalette('warm');
  assert.equal(view.QL.store.pref('palette'),'warm');
  selectPalette(board);
  assert.equal(view.QL.store.pref('palette'),board);
  assert.equal(view.$('palNow').querySelector('.pal-now__name').textContent,'马尔可夫的黑板');
  assert.equal(view.document.documentElement.getAttribute('data-tex'),'grid');
  assert.equal(view.document.documentElement.getAttribute('data-paper'),'dark');
  assert.deepEqual([...rule.querySelectorAll('.markov-chain text')].map(el=>el.textContent),['1','2','0.5','0.5','0.2','0.8']);
  assert(card(board).querySelector('.pcard__art .markov-chain'));
  filter('g','ledger');
  inputValue(view,'palSearch','马尔可夫链');
  assert.deepEqual(listed(),[board]);
  view.document.querySelector('[data-act="pal-reset"]').click();
  selectPalette('warm');

  pointer('zima-blue');
  selectPalette('zima-blue');
  assert.notEqual(rule.innerHTML,initialRule);
  assert.equal(rule.querySelectorAll('svg').length,1);
  assert(!rule.querySelector('.ico'));
  const zimaIcon=card('zima-blue').querySelector('.pcard__plate svg').innerHTML;
  assert.equal(rule.querySelector('.zima-portrait').innerHTML,zimaIcon);
  assert.equal(card('zima-blue').querySelector('.pcard__art .zima-portrait').innerHTML,zimaIcon);
  assert.equal(view.document.querySelector('.pal-now .deluxe-tag').textContent,'Deluxe');
  selectPalette('zima-blue');

  // Keyboard activation and a single touch click both persist, even at detail 0.
  const cyber='cyberpunk-edgerunners';
  selectPalette(cyber,'',0);
  pointer('slam-dunk','pointerover','touch');
  assert(!visible());
  hover.matches=false;
  pointer('slam-dunk'); // compatibility mouse event on a touch-only device
  assert(!visible());
  hover.matches=true;
  checkSummary(cyber);
  selectPalette('slam-dunk','touch',0);
  assert(view.$('palNow').querySelector('.ico--slam-dunk'));
  selectPalette('warm');
  pointer('attack-on-titan');
  assert(visible());
  inputValue(view,'palSearch','kanagawa');
  assert(!visible());
  checkSummary('warm');
  selectPalette('kanagawa','touch');
  view.QL.actions.lang('en');
  inputValue(view,'palSearch','');
  checkSummary('kanagawa');
  pointer('warm');
  assert(visible());
  view.location.hash='#fonts';
  view.QL.render();
  assert(!visible());
  assert.equal(view.document.documentElement.dataset.palette,'kanagawa');
  view.location.hash='#palette';
  view.QL.render();
  checkSummary('kanagawa');
  const reloaded=await page('#palette','','disk',undefined,view.values);
  checkSummary('kanagawa',reloaded);
  assert.equal(reloaded.document.querySelector('.pcard[aria-pressed="true"]').dataset.arg,'kanagawa');
  assert.equal(reloaded.QL.palette('unavailable-palette').id,board);

  // A second tap may arrive before the browser captures the first transition.
  reduced.matches=false;
  const snapshots=[], html=view.document.documentElement;
  view.document.startViewTransition=commit=>{
    let finish;
    const finished=new Promise(resolve=>{finish=resolve;});
    snapshots.push({commit,finish});
    return {ready:Promise.resolve(),finished,skipTransition:finish};
  };
  const tap=(id,x,y)=>card(id).dispatchEvent(Object.assign(event('click'),{pointerType:'touch',detail:0,clientX:x,clientY:y}));
  tap('slam-dunk',90,210);
  assert.equal(view.QL.store.pref('palette'),'slam-dunk');
  assert.equal(html.style.getPropertyValue('--wipe-from'),'circle(0px at 90px 210px)');
  assert.equal(html.style.getPropertyValue('--wipe-to'),'circle('+Math.ceil(Math.hypot(1190,590))+'px at 90px 210px)');
  tap(cyber,700,320);
  snapshots[1].commit();
  snapshots[0].commit();
  checkSummary(cyber);
  snapshots[1].finish();
  await Promise.resolve();
  assert(!html.classList.contains('is-wiping'));
}
const appearance=await page('#fonts','','disk');
assert(appearance.document.querySelector('[data-view="palette"] + [data-view="fonts"]'));
assert.equal(appearance.document.querySelectorAll('.fplan').length,4);
appearance.QL.actions.font('kai');
assert.equal(appearance.document.querySelector('[data-font-name]').textContent,'楷体');
appearance.QL.actions.lang('en');
appearance.QL.actions.font('didone');
appearance.QL.actions.lang('zh');
assert.equal(appearance.QL.fonts.current('zh').id,'kai');
assert.equal(appearance.QL.fonts.current('en').id,'didone');
appearance.QL.actions['open-settings']();
assert.equal(appearance.$('sheetBody').querySelectorAll('.fplan').length,4);
appearance.QL.actions.font('brush');
assert.equal(appearance.$('view').querySelector('.fplan.is-on').dataset.arg,'brush');
assert.equal(appearance.$('sheetBody').querySelector('.fplan.is-on').dataset.arg,'brush');
assert.match(appearance.document.documentElement.style.getPropertyValue('--display'),/Ma Shan Zheng/);
assert.match(appearance.document.documentElement.style.getPropertyValue('--body'),/^'Ma Shan Zheng'/);
for (const palette of appearance.QL.PALETTES) {
  appearance.QL.app.applyPalette(palette.id);
  assert(palette.cats.includes(appearance.document.documentElement.style.getPropertyValue('--required-color')));
  assert.equal(appearance.document.documentElement.style.getPropertyValue('--body'),appearance.QL.fonts.current('zh').body);
}

// Inspect the app's declared rules on real quiz markup. linkedom has no
// layout engine, so check inheritance paths rather than pixel dimensions.
const practice=await page('#home','','disk');
const css=practice.document.createElement('style');
css.textContent=readFileSync('css/app.css','utf8');
const families=[...css.sheet.cssRules].filter(rule=>rule.style?.getPropertyValue('font-family')&&!rule.selectorText.includes('::'));
function checkFontPaths(selectors,role='body'){
  for(const selector of selectors){
    let el=practice.document.querySelector(selector);
    assert(el,'Missing '+selector);
    for(;el;el=el.parentElement){
      assert(!el.style.getPropertyValue('font-family'),'Unexpected fixed family on '+selector);
      const rules=families.filter(rule=>el.matches(rule.selectorText));
      const faces=rules.map(rule=>rule.style.getPropertyValue('font-family')).filter(f=>f!=='inherit');
      if(!faces.length)continue;
      assert(faces.every(f=>f==='var(--'+role+')'),selector+' uses '+faces);
      break;
    }
    assert(el,'No plan for '+selector);
  }
}
practice.QL.actions.start(); await wait(0); practice.QL.render();
checkFontPaths(['.spine__sub','.nav__idx','.nav__label','.nav__badge','.meter__k','.meter__note','#btnSettings','#btnHelp',
  '.quiz .qtext.rich','.opt .rich','.opt__label','.tab__num','.qhead__count','.card button','.hint','.qnav .btn']);
checkFontPaths(['.spine__title','.meter__v','.topbar__title'],'display');
const quizStem=practice.document.querySelector('.quiz .qtext');
practice.QL.actions['open-settings']();
checkFontPaths(['.sheet__body .btn','.fplan__note']);
for(const plan of practice.QL.fonts.plansFor('zh')){
  practice.QL.actions.font(plan.id);
  assert.equal(practice.document.querySelector('.quiz .qtext'),quizStem);
  for(const role of ['display','body','mono']){
    assert.equal(practice.document.documentElement.style.getPropertyValue('--'+role),plan[role]);
  }
}
practice.QL.actions['close-sheet']();
for(const nav of practice.document.querySelectorAll('.nav__item')){
  practice.location.hash=nav.getAttribute('href'); practice.QL.render();
  assert.equal(practice.document.documentElement.style.getPropertyValue('--body'),practice.QL.fonts.plan('zh','brush').body);
}
practice.QL.store.privateSession(null);
assert(practice.QL.store.importAll({app:'quiz-ledger',data:{prefs:{fonts:{zh:'song'}}}}));
assert.equal(practice.QL.fonts.current('zh').id,'brush');

function noLoginMfa(view) {
  assert(!view.$('accountForm').querySelector('[name="otp"]'));
  assert.doesNotMatch(view.$('view').textContent,/站长双重验证|Owner two-factor authentication/);
}
function togglePassword(form,visible=true) {
  const input=form.elements.namedItem('password'), value=input.value;
  const button=form.querySelector('button.password-toggle');
  assert.equal(button.getAttribute('type'),'button');
  assert.equal(button.getAttribute('aria-controls'),input.id);
  assert.equal(input.type,visible?'password':'text');
  button.click();
  assert.equal(input.type,visible?'text':'password');
  assert.equal(input.value,value);
  assert.equal(button.getAttribute('aria-label'),visible?'隐藏密码':'显示密码');
}
const folio = (view,selector) => {
  const node = view.$('sheetBody').querySelector('.folio '+selector);
  assert(node,selector);
  return node;
};
const part = (view,key,index,count) => {
  folio(view,'[data-key="'+key+'"]').click();
  assert.equal(view.$('sheetBody').querySelectorAll('.piece').length,count);
  folio(view,'[data-item="'+index+'"]').click();
  assert.equal(folio(view,'[data-item="'+index+'"]').getAttribute('aria-pressed'),'true');
};
const currentLook = view => JSON.parse(view.$('profileAvatar').dataset.look);
const signup=await page('#account');
const art=signup.QL.avatars;
assert.equal(new Set(art.displayOrder).size,90);
assert.equal(art.catalogue.length,90);
assert.equal(new Set(art.catalogue.map((item,id)=>{
  const look={id,bg:item.bg,rim:0,tone:item.tone};
  assert(signup.QL.validation.validAvatar(look));
  const svg=art.portrait(look);
  assert.doesNotMatch(svg,/undefined|NaN/);
  return svg;
})).size,90);
assert.equal(signup.$('profileLink').getAttribute('href'),'#account');
assert.equal(signup.$('profileAvatar').dataset.avatar,'guest');
assert(!signup.$('accountForm').querySelector('[data-act="choose-avatar"]'));
assert.equal(signup.$('accountForm').elements.namedItem('password').getAttribute('maxlength'),'128');
noLoginMfa(signup);
await signup.QL.actions['auth-page']('register');
noLoginMfa(signup);
await until(()=>!signup.$('accountSubmit').disabled);
assert.equal(signup.$('accountForm').querySelectorAll('.required-star').length,6);
assert(!signup.$('accountForm').elements.namedItem('email').closest('label').querySelector('.required-star'));
assert(!signup.$('gradeChoice').textContent.includes('大一'));
assert(signup.$('gradeChoice').textContent.includes('2025级'));
await signup.QL.actions['missing-school']();
const requestedSchool=signup.document.querySelector('[data-task="missing-school"] [name="school"]');
const requestMarks=()=>signup.$('sheetBody').querySelectorAll('.required-star').length;
assert.equal(requestMarks(),2);
requestedSchool.value='中国海洋大学'; requestedSchool.dispatchEvent(event('input'));
assert.equal(requestMarks(),3);
requestedSchool.value='测试大学'; requestedSchool.dispatchEvent(event('input'));
assert.equal(requestMarks(),2);
await submitFeature(signup,'missing-school',{school:'测试大学',department:'外语学院',message:'https://example.edu/schools'});
const school=signup.document.querySelector('[data-filter="school"]');
school.value='中国海洋'; school.dispatchEvent(event('input'));
select(signup.$('schoolChoice'),'中国海洋大学');
const dept=signup.document.querySelector('[data-filter="department"]');
dept.value='海德'; dept.dispatchEvent(event('input'));
select(signup.$('departmentChoice'),'海德学院');
school.value='清华'; school.dispatchEvent(event('input'));
assert(signup.$('schoolChoice').querySelectorAll('option').length<10);
select(signup.$('schoolChoice'),'清华大学');
select(signup.$('departmentChoice'),'计算机科学与技术系');
select(signup.$('majorChoice'),'计算机科学与技术');
select(signup.$('gradeChoice'),'2026级');
const form=signup.$('accountForm');
form.elements.namedItem('username').value='练习者';
assert.match(form.querySelector('.registration-look').textContent,/赤狐学者/);
await signup.QL.actions['choose-avatar']();
assert.equal(signup.$('sheetBody').querySelectorAll('.piece').length,90);
for (const group of [0,1,2]) {
  folio(signup,'[data-filter="'+group+'"]').click();
  assert.equal(signup.$('sheetBody').querySelectorAll('.piece').length,30);
}
const newer=folio(signup,'[data-folio="newOnly"]');
newer.checked=true;
change(newer);
assert.equal(signup.$('sheetBody').querySelectorAll('.piece').length,24);
folio(signup,'[data-item="89"]').click();
part(signup,'bg',15,18);
part(signup,'rim',11,12);
part(signup,'tone',9,12);
folio(signup,'[data-folio="fave"]').click();
await submitFeature(signup,'avatar');
assert.match(form.querySelector('.registration-look').textContent,/深空回声.*收藏 1/);
assert.equal(form.elements.namedItem('username').value,'练习者');
assert(!signup.calls.includes('/api/account/avatar'));
const rule=new RegExp('^'+form.elements.namedItem('password').getAttribute('pattern')+'$','u');
// Item 09 changed the rule from 8–20 characters with a letter and a digit to NIST-style
// length-only passphrases of 15–128 characters; spaces are allowed, short ones are refused.
assert(rule.test('correct horse battery') && rule.test('一二三四五六七八九十甲乙丙丁戊') && rule.test('x'.repeat(128)));
assert(!rule.test('abc12345') && !rule.test('Ab12345') && !rule.test('a'.repeat(14)) && !rule.test('x'.repeat(129)));
assert(!signup.QL.validation.validNewPassword('aaaaaaaaaaaaaaaaaa') && !signup.QL.validation.validNewPassword('123456789012345'));
form.elements.namedItem('password').value='badpass';
togglePassword(form);
assert.equal(form.elements.namedItem('password').getAttribute('pattern'),signup.QL.validation.passwordPattern);
form.dispatchEvent(event('submit'));
assert.match(signup.$('authError').textContent,/15–128/);
assert(!signup.calls.includes('/api/register'));
const password='Q7'+token().slice(0,16);
form.elements.namedItem('password').value=password;
form.elements.namedItem('email').value='student@example.test';
form.dispatchEvent(event('submit'));
await until(()=>signup.reload || signup.$('authError')?.textContent);
assert(signup.cookie,signup.$('authError')?.textContent);

const visitor=await page('#overview','','omni');
await until(()=>visitor.document.querySelectorAll('.om-day').length===7);
assert(!visitor.calls.some(path=>path.startsWith('/api/omni/')));
assert(!visitor.$('omniMail'));
const gate=await page('#account','','omni');
assert(gate.$('accountForm'));
noLoginMfa(gate);
await gate.QL.actions['auth-page']('register');
await until(()=>gate.$('schoolChoice')?.querySelectorAll('option').length>1);
assert.match(gate.$('accountForm').querySelector('.registration-look').textContent,/赤狐学者/);
const omniProfile=await page('#account',signup.cookie,'omni');
const originalLook={id:89,bg:15,rim:11,tone:9};
assert.deepEqual(currentLook(omniProfile),originalLook);
const stale=await page('#account',signup.cookie);
await stale.QL.actions['choose-avatar']();
await omniProfile.QL.actions['choose-avatar']();
folio(omniProfile,'[data-folio="saved"]').click();
assert.match(folio(omniProfile,'.piece').textContent,/深空回声/);
part(omniProfile,'tone',2,12);
assert.deepEqual(currentLook(omniProfile),originalLook);
await submitFeature(omniProfile,'avatar');
assert.equal(currentLook(omniProfile).tone,2);
await omniProfile.QL.actions['choose-avatar']();
part(omniProfile,'id',3,90);
folio(omniProfile,'[data-folio="fave"]').click();
await submitFeature(omniProfile,'avatar');
const updatedLook={id:3,bg:15,rim:11,tone:2};
assert.deepEqual(currentLook(omniProfile),updatedLook);
assert.equal(omniProfile.$('profileAvatar').innerHTML,omniProfile.$('accountAvatar').innerHTML);
// Returning to an old tab refreshes its badges, without replacing the editor draft.
stale.document.dispatchEvent(event('visibilitychange'));
await until(()=>currentLook(stale).id===3);
assert.equal(folio(stale,'.piece[aria-pressed="true"]').dataset.item,'89');
const outdated=stale.$('sheetBody').querySelector('form');
outdated.dispatchEvent(event('submit'));
await until(()=>outdated.querySelector('[role="alert"]').textContent);
assert.match(outdated.querySelector('[role="alert"]').textContent,/重新打开/);
stale.$('sheet').close();
const cloud=await page('#overview',signup.cookie,'omni');
assert.deepEqual(currentLook(cloud),updatedLook);
await until(()=>cloud.document.querySelectorAll('.om-day').length===7);
assert.match(cloud.$('viewRight').textContent,/已同步/);
assert.deepEqual([...cloud.$('nav').querySelectorAll('a')].map(a=>a.dataset.view),
  ['overview','calendar','learning','research','practice','customize','account']);
for (const [section,page] of [['practice','home'],['customize','palette']]) {
  cloud.location.hash='#'+section;
  cloud.QL.render();
  assert.equal(cloud.$('nav').querySelector('[aria-current="page"]').dataset.view,section);
  assert.equal(cloud.document.querySelector('.om-sections [aria-current="page"]').dataset.page,page);
}
cloud.location.hash='#learning/blog/new';
cloud.QL.render();
await until(()=>cloud.$('omniEditor')?.querySelector('textarea'));
const editor=cloud.$('omniEditor').querySelector('form');
const note=editor.querySelector('textarea');
note.setCustomValidity=()=>{};
note.value='Private Omni draft';
editor.oninput({target:note});
assert(await cloud.QL.omni.flush());
const nextDevice=await page('#learning/blog/new',signup.cookie,'omni');
await until(()=>nextDevice.$('omniEditor')?.querySelector('textarea'));
assert.equal(nextDevice.$('omniEditor').querySelector('textarea').value,note.value);
assert.equal(nextDevice.values.size,0);
cloud.location.hash='#calendar';
cloud.QL.render();
await until(()=>cloud.$('omniContent')?.querySelector('iframe'));
assert(!cloud.$('omniContent').querySelector('iframe').getAttribute('sandbox').includes('allow-same-origin'));
cloud.location.hash='#account';
cloud.QL.render();
assert.match(cloud.$('view').textContent,/UID · 002/);
assert.match(cloud.$('view').textContent,/Omni 与 Quiz Ledger/);

await until(()=>cloud.$('omniMail').textContent.includes('管理员尚未启用'));
assert(!cloud.$('omniMailConfigure') && !cloud.$('omniMailConnect'));

const p=await page('#account',signup.cookie);
for (const view of [p,omniProfile]) {
  assert.equal(view.$('profileLabel').textContent,'练习者');
  assert.equal(view.$('profileUid').textContent,'UID · 002');
  assert(!view.$('profileUid').hidden);
}
assert.deepEqual(currentLook(p),updatedLook);
await p.QL.actions['choose-avatar']();
folio(p,'[data-folio="saved"]').click();
assert.equal(p.$('sheetBody').querySelectorAll('.piece').length,2);
folio(p,'[data-item="1"]').click();
p.$('sheet').close();
assert.deepEqual(currentLook(p),updatedLook);
assert.equal(p.$('profileLink').getAttribute('aria-current'),'page');
assert(p.$('accountAvatar').querySelector('svg'));
const {$,QL}=p;
assert.match($('view').textContent,/UID · 002/);
assert(!$('view').textContent.includes('000000002'));
await QL.actions.email();
await submitFeature(p,'email-confirm',{code:outbox.at(-1).text.split('\n')[2]});
assert.match($('view').textContent,/邮箱已验证/);
await QL.actions.uid();
assert.match($('view').textContent,/000000002/);
assert.equal($('profileUid').textContent,'UID · 002');
template.course.title='<img src=x onerror=alert(1)>';
const file = new File([JSON.stringify(template)],'practice.json');
$('bankFile').files=[file];
change($('bankFile'));
await until(()=>!$('saveBank').disabled);
assert.equal($('offeringSchool').value,'清华大学');
assert.equal($('offeringYear').value,'2027');
assert.equal($('offeringPeriod').value,'spring');
assert.equal($('offeringTitle').getAttribute('list'),'offeringTitles');
assert(!$('offeringTerm').hidden);
$('offeringSchool').value='Adelaide';
$('offeringSchool').dispatchEvent(event('input'));
assert.match($('offeringSchools').textContent,/Adelaide University/);
assert($('offeringTerm').hidden && $('offeringYear').disabled && $('offeringPeriod').disabled);
inputValue(p,'offeringSchool','Adelaide University');
assert(!$('offeringTerm').hidden && !$('offeringYear').disabled && !$('offeringPeriod').disabled);
assert.equal($('offeringYear').value,'');
assert.equal(options(p,'offeringTitles').length,3);
assert.equal($('offeringTitle').value,template.course.title);
inputValue(p,'offeringSchool','清华大学');
select($('offeringPeriod'),'spring');
await QL.actions['save-bank']();
assert.equal(p.document.querySelectorAll('.account-bank').length,0);
$('offeringYear').value='2027';
await QL.actions['save-bank']();
assert.equal(p.document.querySelectorAll('.account-bank').length,1);
assert.equal(p.document.querySelectorAll('.account-bank img').length,0);
const id=p.document.querySelector('[data-act="practise"]').dataset.arg;
await QL.actions.preview(id);
assert($('sheet').open);
assert.equal($('sheetBody').querySelector('a[download]').getAttribute('href'),'templates/bank.template.json');
assert(!$('sheetBody').textContent.includes('Your Name'));
assert(!$('signSubmission').checked);
assert(!$('confirmOffering').checked);
assert.match($('sheetBody').textContent,/清华大学.*2027 春季学期/);
await QL.actions['submit-bank'](id);
assert($('sheet').open);
$('confirmOffering').checked=true;
await QL.actions['submit-bank'](id);
assert.match($('view').textContent,/待审核/);
await QL.actions.practise(id);
QL.render();
assert.equal(QL.ui.semester,'private');
assert.equal($('matchCount').textContent,'1 / 1');
checkTermFilter(p);
assert.deepEqual(options(p,'courseNames'),[template.course.title]);
assert.equal($('courseNames').querySelectorAll('img').length,0);
inputValue(p,'schoolSearch','清华大学');
select($('termSearch'),'2027-spring');
$('schoolSearch').value='中国海洋大学';
$('schoolSearch').dispatchEvent(event('input'));
assert.equal($('matchCount').textContent,'0 / 1');
await QL.actions['clear-search']();
assert.equal($('matchCount').textContent,'1 / 1');
assert.equal(QL.setupOpts().courses[0],id);
assert.equal(QL.quiz.pool(QL.setupOpts()).length,4);
QL.actions.start(); await wait(0); QL.render();
checkMeter(p,'0 / 0','—');
QL.actions.pick('T'); QL.actions.submit();
assert.equal(QL.quiz.answeredCount(),1);
checkMeter(p,'1 / 4','25%');
assert.equal(p.values.size,0);
QL.store.setNote(id+':TF01','继续复习');
await QL.actions['sync-now']();
const resumed=await page('#quiz',signup.cookie);
assert.equal(resumed.document.documentElement.dataset.palette,'markov-blackboard');
assert.equal(resumed.QL.store.pref('palette'),undefined);
assert.equal(resumed.QL.quiz.answeredCount(),1);
assert.equal(resumed.QL.ui.semester,'private');
checkMeter(resumed,'1 / 4','25%');
assert.equal(resumed.QL.store.note(id+':TF01'),'继续复习');
assert.equal(resumed.values.size,0);
resumed.QL.actions.font('kai');
assert.equal(resumed.values.size,1);
assert.deepEqual(JSON.parse(resumed.values.get('quiz-ledger.prefs.v1')),{fonts:{zh:'kai'}});
// A saved choice of the previous default must survive both private-session restores.
const warmPrefs=JSON.stringify({palette:'warm',fonts:{zh:'kai'}});
const savedWarm=await page('#palette',signup.cookie,'host',new Set(),new Map([['quiz-ledger.prefs.v1',warmPrefs]]));
assert.equal(savedWarm.document.documentElement.dataset.palette,'warm');
assert.equal(savedWarm.document.documentElement.hasAttribute('data-paper'),false);
assert.equal(savedWarm.$('palNow').querySelector('.pal-now__name').textContent,'暖纸');
assert.equal(savedWarm.document.querySelector('.pcard[aria-pressed="true"]').dataset.arg,'warm');
assert.equal(savedWarm.values.get('quiz-ledger.prefs.v1'),warmPrefs);
const reloaded=await page('#fonts',signup.cookie,'host',new Set(),resumed.values);
assert.equal(reloaded.document.documentElement.dataset.palette,'markov-blackboard');
assert.equal(reloaded.document.querySelector('.fplan.is-on').dataset.arg,'kai');
assert.equal(reloaded.QL.quiz.answeredCount(),1);
await reloaded.QL.actions.space('public');
reloaded.QL.render();
checkMeter(reloaded,'0 / 0','—');
assert.equal(reloaded.QL.catalog.banks.mao.questions.length,245);
await reloaded.QL.actions.space('private');
reloaded.QL.render();
checkMeter(reloaded,'1 / 4','25%');
// A failed list request must leave the resumable snapshot intact.
const unavailable=await page('#account',signup.cookie,'host',new Set(['/api/banks']));
assert.equal(unavailable.QL.store.round().courses[0],id);
assert.equal(unavailable.calls.filter(path=>path==='/api/practice').length,1);
// Contract change (item 14/15): practice now syncs as small operations on
// /api/practice/ops. A network failure is retried automatically and shows
// "待同步" instead of an immediate error toast; the change is never shown as
// synced until the server confirms it.
const saved=async ()=>(await page('#account',signup.cookie)).QL.store.note(id+':TF01');
const before=await saved();
p.unavailable.add('/api/practice/ops');
QL.store.setNote(id+':TF01','断线时的笔记');
await until(()=>p.calls.includes('/api/practice/ops'));
await until(()=>/待同步/.test(QL.community.syncStatus()));
assert.equal(await saved(),before,'not saved while offline');
p.unavailable.clear();
await QL.actions['sync-now']();
assert.equal(await saved(),'断线时的笔记');
assert.equal(QL.community.syncStatus(),'已同步');
// Another device edits the same note from an older copy. Old contract: 409 and
// an overwrite prompt. New contract: both texts are kept and that page adopts
// the merged copy, so neither edit is silently lost.
resumed.QL.store.setNote(id+':TF01','另一个设备的笔记');
await until(()=>resumed.$('toast').textContent.includes('已合并其他设备的更新'));
const merged='断线时的笔记\n\n— 另一设备的笔记 / Note from another device —\n另一个设备的笔记';
assert.equal(await saved(),merged);
assert.equal(resumed.QL.store.note(id+':TF01'),merged);
// A whole-backup import is still a full write guarded by the revision: a newer
// cloud copy asks before overwriting. Cancel first, then explicitly accept.
QL.store.setNote(id+':TF02','这一页的新笔记');
await until(()=>QL.community.syncStatus()==='已同步');
const backup=resumed.QL.store.exportAll();
backup.data.notes={[id+':TF01']:'导入的笔记'};
resumed.QL.store.importAll(backup);
await until(()=>resumed.$('toast').textContent.includes('其他设备已更新'));
for(const choice of ['confirmNo','confirmYes']) {
  const retry=resumed.QL.actions['sync-now']();
  await until(()=>resumed.$('confirmSheet').open);
  assert.match(resumed.$('confirmText').textContent,/覆盖云端/);
  resumed.$(choice).onclick();
  await retry;
  assert.equal(await saved(),choice==='confirmNo'?merged:'导入的笔记');
}
await QL.actions['report-question']('mao:single-mao-15');
await submitFeature(p,'report',{category:'correction',message:'请核对答案'});
await QL.actions['missing-school']();
await submitFeature(p,'missing-school',{school:'院系测试大学',department:'文学院',message:'https://example.edu/'});
const ownerPassword='Q7'+token().slice(0,16);
const owner=await app.fetch(new Request(origin+'/api/activate',{
  method:'POST',headers:{origin,'Content-Type':'application/json'},
  body:JSON.stringify({activation,username:'站长',password:ownerPassword,school:'北京大学',department:'法学院',major:'法学',grade:'2024级'})
}));
assert.equal(owner.status,200);
const admin=await page('#account',owner.headers.get('set-cookie').split(';')[0]);
assert.match(admin.$('view').textContent,/投稿审核 · 1/);
assert.equal(admin.document.querySelectorAll('[data-act="review-ticket"]').length,3);
const ticketId=admin.document.querySelector('[data-act="review-ticket"]').dataset.arg;
await admin.QL.actions['review-ticket'](ticketId);
await submitFeature(admin,'decide-ticket',{state:'resolved',reply:'已核对'});
await admin.QL.actions.review(id);
assert.match(admin.$('sheetBody').textContent,/匿名/);
await admin.QL.actions.approve(id);
assert.match(admin.$('view').textContent,/投稿审核 · 0/);
await admin.QL.actions.mfa();
await submitFeature(admin,'mfa-begin',{password:ownerPassword});
const secret=admin.document.querySelector('code.secret').textContent;
const bits=[...secret].map(c=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('');
const otp=totp(Buffer.from(bits.match(/.{8}/g).map(b=>parseInt(b,2))),Math.floor(Date.now()/30000));
await submitFeature(admin,'mfa-enable',{otp});
const codes=admin.document.querySelector('pre.secret').textContent.split('\n');
assert.equal(codes.length,8);
admin.$('sheet').close();

// The owner enables the service once. Each user grants consent separately.
const setup=await page('#account',admin.cookie,'omni');
await until(()=>setup.$('omniMailConfigure'));
const certificate=setup.$('omniMail').querySelector('a[download]').getAttribute('href');
assert.equal(certificate,'/api/omni/outlook/certificate.cer');
assert.equal((await app.fetch(new Request(origin+certificate))).status,200);
const configure=setup.$('omniMailConfigure'), clientId=crypto.randomUUID();
const details=configure.closest('details');
details.open=true;
details.dispatchEvent(event('toggle'));
const field=name=>configure.elements.namedItem(name);
field('clientId').value=clientId;
field('password').value=ownerPassword;
togglePassword(configure);
togglePassword(configure,false);
field('otp').value=codes[7];
await setup.$('omniMail').onsubmit({target:configure,preventDefault(){}});
assert.equal(field('password').value,'');
assert.equal(field('otp').value,'');
assert(setup.$('omniMailConnect'),setup.$('omniMail').textContent);
assert(setup.$('omniMailConfigure'));
cloud.QL.render();
await until(()=>cloud.$('omniMail').textContent.includes('管理员尚未启用'));
assert(!cloud.$('omniMailConfigure') && !cloud.$('omniMailConnect'));
async function connectOutlook(view) {
  await view.$('omniMail').onclick({target:view.$('omniMailConnect')});
  const url=new URL(view.assigned);
  assert.equal(url.origin+url.pathname,'https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
  assert.equal(url.searchParams.get('client_id'),clientId);
  const callback=new URL(url.searchParams.get('redirect_uri'));
  callback.searchParams.set('state',url.searchParams.get('state'));
  callback.searchParams.set('code','auth-code');
  const reply=await app.fetch(new Request(callback,{headers:{cookie:view.cookie}}));
  assert.equal(reply.status,303);
  assert.equal(reply.headers.get('location'),'/omni/?outlook=connected#account');
  const returned=await page(reply.headers.get('location'),view.cookie,'omni');
  assert.equal(returned.location.search,'');
  assert.equal(returned.location.hash,'#account');
  await until(()=>returned.$('omniMailDisconnect'));
  assert(!returned.$('omniMailConfigure'));
  return returned;
}
await connectOutlook(setup);
cloud.location.hash='#overview';
cloud.QL.render();
await until(()=>cloud.$('omniMailConnect'));
assert(!cloud.document.querySelector('.om-mail-entry'));
const outlook=await connectOutlook(cloud);
outlook.location.hash='#overview';
outlook.QL.render();
await until(()=>outlook.document.querySelector('.om-mail-entry h4 a'));
const mailTitle=outlook.document.querySelector('.om-mail-entry h4 a');
assert.equal(mailTitle.textContent,mailboxItem.subject+' ↗');
assert(!mailTitle.querySelector('b'));
assert.equal(mailTitle.getAttribute('href'),mailboxItem.webLink);
assert.equal(mailTitle.getAttribute('target'),'_blank');
assert.equal(mailTitle.getAttribute('rel'),'noopener noreferrer');
assert.match(outlook.$('omniMail').textContent,/明天前确认/);
assert(outlook.$('omniMailSync'));
assert.equal(outlook.values.size,0);
mailboxItem.bodyPreview='请在后天前回复研究计划。';
await outlook.$('omniMail').onclick({target:outlook.$('omniMailSync')});
assert.match(outlook.$('omniMail').textContent,/正在同步/);
await until(()=>outlook.$('omniMail').textContent.includes('后天前回复'),400);
const disconnect=outlook.$('omniMail').onclick({target:outlook.$('omniMailDisconnect')});
await until(()=>outlook.$('confirmSheet').open);
assert.match(outlook.$('confirmText').textContent,/邮件摘要/);
outlook.$('confirmYes').onclick();
await disconnect;
assert(outlook.$('omniMailConnect'));
assert(!outlook.document.querySelector('.om-mail-entry'));
const denied=await page('?outlook=denied#account',signup.cookie,'omni');
assert.match(denied.$('view').textContent,/未授予 Outlook/);
assert.equal(denied.location.search,'');
// Only the owner who has supplied a valid password can reach the second step.
for (const [i,mode] of ['host','omni'].entries()) {
  const guest=await page('#account','',mode);
  const form=guest.$('accountForm');
  const input=name=>form.elements.namedItem(name);
  const submit=async()=>{
    form.dispatchEvent(event('submit'));
    await until(()=>guest.reload || !guest.$('accountSubmit')?.disabled);
  };
  noLoginMfa(guest);
  input('username').value='站长';
  input('password').value='BadPass9';
  togglePassword(form);
  await submit();
  assert(guest.$('authError').textContent);
  assert.equal(input('password').type,'password');
  assert.equal(form.querySelector('.password-toggle').getAttribute('aria-label'),'显示密码');
  noLoginMfa(guest);
  input('password').value=ownerPassword;
  await submit();
  assert(!guest.cookie && !guest.reload);
  assert.equal(guest.$('authError').textContent,'');
  assert(input('otp').hasAttribute('required'));
  assert.match(guest.$('loginMfa').textContent,/站长双重验证/);
  input('otp').value='123456';
  togglePassword(form);
  togglePassword(form,false);
  assert.equal(input('otp').value,'123456');
  const changed=i===0?'username':'password';
  input(changed).value=i===0?'练习者':token();
  input(changed).dispatchEvent(event('input'));
  noLoginMfa(guest);
  input('username').value='站长';
  input('password').value=ownerPassword;
  await submit();
  input('otp').value='invalid';
  await submit();
  assert(guest.$('authError').textContent && !guest.cookie);
  assert.equal(input('otp').value,'');
  assert.equal(form.querySelectorAll('[name="otp"]').length,1);
  input('otp').value=codes[i+1];
  await submit();
  assert(guest.cookie && guest.reload);
}
await admin.QL.actions.mfa();
await submitFeature(admin,'mfa-disable',{password:ownerPassword,otp:codes[0]});
assert.match(admin.$('view').textContent,/开启双重验证/);
// Pages loads the shipped js/config.js. Its fetches still use the in-memory service.
const accountEntry='https://account.hatsuyuki.app/#account';
const routed=await page('#account','','pages');
assert.equal(routed.$('profileLink').getAttribute('href'),accountEntry);
assert(routed.$('view').querySelector('a[href="'+accountEntry+'"]'));
await routed.QL.actions.space('private');
assert.equal(routed.assigned,accountEntry);
await routed.QL.actions['report-question']('mao:single-mao-15');
assert.equal(routed.assigned,'https://account.hatsuyuki.app/?issue=mao%3Asingle-mao-15#account');
const pages=await page('#home','','pages');
assert.equal(pages.$('profileLink').getAttribute('href'),accountEntry);
await until(()=>Object.keys(pages.QL.catalog.courses).some(k=>k.startsWith('public-')));
const remote=Object.keys(pages.QL.catalog.courses).find(k=>k.startsWith('public-'));
assert(remote);
assert.match(pages.$('view').textContent,/匿名投稿/);
assert.match(pages.$('view').textContent,/中国海洋大学/);
assert.match(pages.$('view').textContent,/2026 春季学期/);
checkTermFilter(pages);
inputValue(pages,'schoolSearch','中国海洋大学');
select(pages.$('termSearch'),'2026-spring');
assert.equal(pages.$('matchCount').textContent,'2 / 6');
inputValue(pages,'schoolSearch','阿德莱德大学');
select(pages.$('termSearch'),'2026-s2');
assert.equal(pages.$('matchCount').textContent,'3 / 6');
inputValue(pages,'schoolSearch','清华大学');
select(pages.$('termSearch'),'2027-spring');
assert.equal(pages.$('matchCount').textContent,'1 / 6');
pages.$('schoolSearch').value='清华';
pages.$('schoolSearch').dispatchEvent(event('input'));
checkTermFilter(pages);
assert.equal(pages.$('matchCount').textContent,'1 / 6');
pages.$('courseSearch').value='demo101';
pages.$('courseSearch').dispatchEvent(event('input'));
assert.equal(pages.$('matchCount').textContent,'1 / 6');
pages.$('courseSearch').value='毛概';
pages.$('courseSearch').dispatchEvent(event('input'));
assert.equal(pages.$('matchCount').textContent,'0 / 6');
await pages.QL.actions['clear-search']();
assert.equal(pages.$('matchCount').textContent,'6 / 6');
await pages.QL.actions.versions(remote);
assert.match(pages.$('sheetBody').textContent,/v1/);
pages.$('sheet').close();
pages.QL.actions['toggle-course'](remote);
await until(()=>pages.QL.ui.selected.includes(remote));
assert.equal(pages.QL.catalog.banks[remote].questions.length,4);
pages.QL.store.record(pages.QL.catalog.banks[remote].questions[0],'T','T',true,[]);
pages.QL.actions['toggle-course'](remote);
checkMeter(pages,'1 / 4','25%');
const lazy=await page('#home','','pages',new Set(),pages.values);
await until(()=>lazy.QL.catalog.courses[remote]);
assert(!lazy.QL.catalog.banks[remote]);
checkMeter(lazy,'1 / 4','25%');
lazy.QL.store.record(lazy.QL.catalog.banks.mao.questions[0],'A','B',false,[]);
lazy.QL.render();
checkMeter(lazy,'2 / 249','0.4%');
assert(!pages.calls.some(path=>path.startsWith('/api/')&&!path.startsWith('/api/public')));

// Quizzz files carry their semester in the original repository's catalog.
// Check the file picker, a fresh private copy and a moderated copy with a new ID.
const importer=await page('#account',signup.cookie);
const original=JSON.parse(readFileSync('banks/2026-s2/advanced-optimisation.json'));
delete original.course.term;
async function chooseBank(view, name, bank) {
  const input=view.$('bankFile');
  const content=Buffer.from(JSON.stringify(bank));
  input.files=[{name,size:content.length,arrayBuffer:async()=>content}];
  change(input);
  await until(()=>view.$('bankResult').textContent.length>0);
}
await chooseBank(importer,'advanced-optimisation.figures.json',{});
assert.match(importer.$('bankResult').textContent,/配图文件/);
assert(importer.$('saveBank').disabled);
await chooseBank(importer,'new.json',{...original,course:{...original.course,institution:''}});
assert(importer.$('offeringTerm').hidden && importer.$('offeringPeriod').disabled && importer.$('offeringYear').disabled);
await chooseBank(importer,'advanced-optimisation.json',original);
assert(!importer.$('offeringTerm').hidden);
assert.equal(importer.$('offeringSchool').value,'Adelaide University');
assert.equal(importer.$('offeringYear').value,'2026');
assert.equal(importer.$('offeringPeriod').value,'s2');
await importer.QL.actions['save-bank']();
importer.QL.render();
const privateCopy=Object.values(importer.QL.catalog.courses).find(c=>c.remote==='private' && c.code==='AO');
assert(privateCopy);
const verifyFigures=async (view,entry)=>{
  const copy=await view.QL.catalog.load(entry.id);
  const withFigures=copy.questions.filter(q=>q.figure);
  assert.equal(withFigures.length,original.questions.filter(q=>q.figure).length);
  for (const q of withFigures) assert(view.QL.catalog.figureSrc(q).startsWith('data:image/svg+xml'));
};
await verifyFigures(importer,privateCopy);
await importer.QL.actions.preview(privateCopy.id);
importer.$('confirmOffering').checked=true;
await importer.QL.actions['submit-bank'](privateCopy.id);
const moderator=await page('#account',admin.cookie);
await moderator.QL.actions.review(privateCopy.id);
await moderator.QL.actions.approve(privateCopy.id);
const approved=await page('#home','','pages');
const approvedCopy=()=>Object.values(approved.QL.catalog.courses).find(c=>c.remote==='public' && c.code==='AO');
await until(approvedCopy);
inputValue(approved,'schoolSearch','阿德莱德大学');
assert.equal(options(approved,'courseNames').filter(title=>title==='Advanced Optimisation').length,1);
await verifyFigures(approved,approvedCopy());
const changed=structuredClone(original);
const diagram=changed.questions.find(q=>q.figure);
diagram.figure.latex+=' % changed diagram';
diagram.figure.svg='<svg/>';
await chooseBank(importer,'changed.json',changed);
await importer.QL.actions['save-bank']();
const edited=Object.values(importer.QL.catalog.courses).find(c=>c.remote==='private' && c.code==='AO' && c.id!==privateCopy.id);
const editedBank=await importer.QL.catalog.load(edited.id);
assert.equal(importer.QL.catalog.figureSrc(editedBank.byId[diagram.id]),'');
const revision=await page('#account',signup.cookie);
revision.QL.quiz.finish();
await revision.QL.actions.revise(id);
revision.$('revisionFile').files=[file];
await submitFeature(revision,'revise',{note:'第二次修订'});
await revision.QL.actions.versions(id);
assert.match(revision.$('sheetBody').textContent,/第二次修订/);

// An unclassified import can be made general without a school or term.
const exams=await page('#account',signup.cookie);
const examFile={...template,id:'exam',course:{code:'EXAM',title:'考研数学真题'}};
await chooseBank(exams,'exam.json',examFile);
assert.match(exams.$('bankResult').textContent,/补全开课信息/);
select(exams.$('offeringScope'),'general');
assert(exams.$('offeringSchool').disabled && exams.$('offeringTerm').hidden);
assert(!exams.$('offeringExamYear').disabled && !exams.$('offeringExamField').hidden);
inputValue(exams,'offeringExamYear','2026');
await exams.QL.actions['save-bank']();
exams.QL.render();
const examBank=Object.values(exams.QL.catalog.courses).find(c=>c.scope==='general' && c.year===2026);
assert(examBank && !examBank.school && !examBank.term);
await exams.QL.actions.preview(examBank.id);
assert.match(exams.$('sheetBody').textContent,/通用题库 · 考研数学真题 · 2026/);
assert(!exams.$('sheetBody').textContent.includes('institution'));
exams.$('confirmOffering').checked=true;
await exams.QL.actions['submit-bank'](examBank.id);
const examReview=await page('#account',admin.cookie);
await examReview.QL.actions.review(examBank.id);
assert.match(examReview.$('sheetBody').textContent,/通用题库 · 考研数学真题 · 2026/);
await examReview.QL.actions.approve(examBank.id);
const examSearch=await page('#home','','pages');
await until(()=>options(examSearch,'courseSchools').includes('通用题库'));
inputValue(examSearch,'schoolSearch','通用题库');
checkTermFilter(examSearch,'2026');
assert.equal(examSearch.$('termFilterLabel').textContent,'考试年份');
select(examSearch.$('termSearch'),'2026');
assert.deepEqual(options(examSearch,'courseNames'),['考研数学真题']);
assert.match(examSearch.$('matchCount').textContent,/^1 \/ /);
const undated={...examFile,course:{...examFile.course,scope:'general'}};
await chooseBank(exams,'undated.json',undated);
assert.equal(exams.$('offeringScope').value,'general');
assert.equal(exams.$('offeringExamYear').value,'');
await exams.QL.actions['save-bank']();
const timeless=Object.values(exams.QL.catalog.courses).find(c=>c.scope==='general' && !c.year);
assert(timeless);
assert.equal(exams.QL.community.courseLabel(timeless),'通用题库 · 考研数学真题');
await exams.QL.actions.practise(timeless.id);
exams.QL.render();
inputValue(exams,'schoolSearch','通用题库');
checkTermFilter(exams,'2026','unknown');
select(exams.$('termSearch'),'unknown');
assert(exams.QL.community.matchesSearch(timeless));
assert(!exams.QL.community.matchesSearch(examBank));

// Private template writes survive a fresh page without copying guest data,
// leaking into localStorage, or resending the collection with each answer.
const personalTemplate={schema:'quiz-ledger/template@1',name:'我的私有练习模板',required:['tags'],
  defaults:{id:'Q1',unit:'U1',type:'true_false',question:'示例题干',answer:true}};
const guestPrefs=JSON.stringify({questionTemplates:[{...personalTemplate,name:'访客模板'}]});
const sharedDevice=new Map([['quiz-ledger.prefs.v1',guestPrefs]]);
const library=await page('#account',signup.cookie,'host',new Set(),sharedDevice);
const synced=view=>until(()=>view.$('practiceStatus').textContent==='已同步');
const templatePath='/api/question-templates';
assert.equal(library.QL.store.pref('questionTemplates',[]).length,0);
const practiceCalls=library.calls.filter(path=>path==='/api/practice').length;
library.QL.store.setPref('questionTemplates',[personalTemplate]);
await synced(library);
assert.equal(library.calls.filter(path=>path==='/api/practice').length,practiceCalls);
assert.equal(sharedDevice.get('quiz-ledger.prefs.v1'),guestPrefs);
const restoredLibrary=await page('#account',signup.cookie);
assert.equal(restoredLibrary.QL.store.pref('questionTemplates')[0].name,personalTemplate.name);
assert.equal((await page('#account',admin.cookie)).QL.store.pref('questionTemplates',[]).length,0);
const priorBackup=JSON.parse(JSON.stringify(restoredLibrary.QL.store.exportAll()));
delete priorBackup.data.prefs.questionTemplates;
assert(restoredLibrary.QL.store.importAll(priorBackup));
restoredLibrary.QL.store.setNote('mao:single-mao-15','答题时只同步进度');
await synced(restoredLibrary);
assert.equal(restoredLibrary.QL.store.pref('questionTemplates')[0].name,personalTemplate.name);
assert.equal(restoredLibrary.calls.filter(path=>path===templatePath).length,1);
restoredLibrary.unavailable.add(templatePath);
restoredLibrary.QL.store.setPref('questionTemplates',[]);
await until(()=>restoredLibrary.$('practiceStatus').textContent.includes('测试断网'));
restoredLibrary.unavailable.clear();
await restoredLibrary.QL.actions['sync-now']();
assert.equal((await page('#account',signup.cookie)).QL.store.pref('questionTemplates',[]).length,0);
assert.equal((await page('#account','','host',new Set(),sharedDevice)).QL.store.pref('questionTemplates')[0].name,'访客模板');

await QL.actions.logout();
assert.equal(p.reload,true);
const recovery=await page('#account');
await recovery.QL.actions.forgot();
const login=recovery.$('accountForm');
const resetForm=recovery.$('sheetBody').querySelector('[data-task="reset-confirm"]');
assert.notEqual(login.elements.namedItem('password').id,resetForm.elements.namedItem('password').id);
togglePassword(resetForm);
assert.equal(login.elements.namedItem('password').type,'password');
assert.equal(recovery.$('sheetBody').querySelector('[name="password"]').getAttribute('pattern'),recovery.QL.validation.passwordPattern);
await submitFeature(recovery,'reset-request',{username:'练习者',email:'student@example.test'});
const newPass='Q7'+token().slice(0,16);
await submitFeature(recovery,'reset-confirm',{code:outbox.at(-1).text.split('\n')[2],password:newPass});
login.elements.namedItem('username').value='练习者';
login.elements.namedItem('password').value=newPass;
login.dispatchEvent(event('submit'));
await until(()=>recovery.reload);
const removal=await page('#account',recovery.cookie);
await removal.QL.actions['delete-account']();
await submitFeature(removal,'delete-account',{password:newPass,confirm:'DELETE'});
assert(removal.reload);
const guest=await page('#account',recovery.cookie);
assert(guest.$('accountForm'));
app.close();
console.log('DOM smoke passed: signup, email recovery, UID, sync retries and conflicts, feedback, directory, MFA, Outlook setup and sync, versions, moderation, authorship, search, logout and deletion.');
