// Run after node tools/preview.mjs, using the same optional DOM package as tests/ui.mjs.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { runInContext, createContext } from 'node:vm';
import { setTimeout as wait } from 'node:timers/promises';
const {parseHTML} = await import(process.env.QL_TEST_DOM || 'linkedom/worker');
const html=readFileSync('Quiz-Ledger-Preview.html','utf8');
const {window:dom}=parseHTML(html), {document}=dom;
const $=id=>document.getElementById(id);
Object.defineProperty(document,'compatMode',{value:'CSS1Compat'});
Object.defineProperty(dom.HTMLElement.prototype,'elements',{get(){
  return {namedItem:name=>this.querySelector('[name="'+name+'"]')};
}});
for (const dia of document.querySelectorAll('dialog')) {
  dia.showModal=()=>{dia.open=true;};
  dia.close=()=>{dia.open=false;dia.dispatchEvent(new dom.Event('close'));};
}
const win={document,console,URL,TextDecoder,location:{origin:'null',protocol:'file:',hash:'#home'},
  scrollY:0,scrollTo(){},addEventListener(){},clearTimeout,setTimeout:(fn,ms)=>setTimeout(fn,ms).unref()};
win.window=win;
const context=createContext(win);
assert(!document.querySelector('script[src],link[rel=stylesheet]'));
const fontCSS=[...document.querySelectorAll('style')].find(s=>s.textContent.includes('LXGW WenKai')&&s.textContent.includes('@font-face')).textContent;
assert.doesNotMatch(fontCSS,/url\((?!data:font\/woff2;base64,)/);
for(const name of readdirSync('vendor/typography')){
  const file=readFileSync('vendor/typography/'+name);
  if(name.endsWith('.woff2'))assert(fontCSS.includes(file.toString('base64')),name);
  if(name.startsWith('LICENSE-'))assert($('licenses').textContent.includes(file.toString()),name);
}
for (const script of document.querySelectorAll('script[data-source]')) {
  runInContext(script.textContent,context,{filename:script.dataset.source});
}
if(document.readyState==='loading')document.dispatchEvent(new dom.Event('DOMContentLoaded'));
const {QL,preview}=win;
for (let i=0;!QL.app.isReady() && i<200;i++) await wait(5);
assert(QL.app.isReady(),$('viewSub').textContent);
assert.equal(QL.agg(['mao','xi']).total,387);
assert.equal($('matchCount').textContent,'6 / 6');
win.location.hash='#contribute'; QL.render();
assert.match($('bankPrompt').textContent,/quiz-ledger\/bank@1/);
assert($('bankPrompt').textContent.includes('https://study.hatsuyuki.app/templates/bank.template.json'));
assert(document.querySelector('[data-act="copy"][data-arg="bankPrompt"]'));
const link=$('viewRight').querySelector('a[download]');
assert.equal(link.getAttribute('download'),'bank.template.json');
assert.deepEqual(Buffer.from(link.getAttribute('href').split(',')[1],'base64'),readFileSync('templates/bank.template.json'));
win.location.hash='#palette'; QL.render();
assert(document.querySelectorAll('.pcard[data-preview]').length>200);
for (const id of ['guns-n-roses','aladdin-sane','unknown-pleasures','cyberpunk-edgerunners','kanagawa','attack-on-titan','ghost-of-tsushima','slam-dunk']) {
  const art=id==='guns-n-roses'?'gnr':id;
  const card=document.querySelector('[data-preview="'+id+'"]');
  assert(card.querySelector('.ico--'+art));
  const embedded='data:image/png;base64,'+readFileSync('css/icons/'+art+'.png').toString('base64');
  assert(html.includes('url('+embedded+')'),art);
  const peek=document.createElement('div');
  peek.innerHTML=QL.palettePeek(QL.palette(id));
  assert(peek.querySelector('.peek__mark .ico--'+art));
  assert(peek.querySelector('.peek__motif .ico--'+art));
  QL.actions.palette(id,card);
  if (['attack-on-titan','ghost-of-tsushima','slam-dunk'].includes(id)) {
    assert($('paletteRule').querySelector('.crest-rule .ico--'+id),id);
    assert.equal($('paletteRule').innerHTML,card.querySelector('.pcard__art').innerHTML);
  }
  for (const area of ['#spineIcon','#spineMotif','.pal-now__plate']) {
    assert(document.querySelector(area+' .ico--'+art),area+' '+id);
  }
}
assert.equal(document.querySelectorAll('[data-demo-role]').length,3);
assert(!document.querySelector('.previewbar [data-preview]'));
win.location.hash='#fonts'; QL.render();
QL.actions.font('hei');
assert.equal(document.querySelector('.fplan.is-on').dataset.arg,'hei');
assert(!document.querySelector('link[rel=stylesheet]'));
await preview.change('student');
assert.equal($('profileLabel').textContent,preview.accounts.student.username);
assert.equal($('profileUid').textContent,'UID · 002');
assert.match($('view').textContent,/林同学/);
assert.match($('view').textContent,/海德学院/);
assert.match($('view').textContent,/2025级/);
assert.match($('view').textContent,/UID · 002/);
const bank=document.querySelector('[data-act="preview"]').dataset.arg;
await QL.actions.practise(bank); QL.render();
assert.equal(QL.quiz.pool(QL.setupOpts()).length,4);
QL.actions.start(); await wait(0);QL.render();
QL.actions.pick('T');
const stem=document.querySelector('.quiz .qtext');
assert(stem && document.querySelector('.opt.is-sel'));
QL.actions['open-settings']();
for(const plan of QL.fonts.plansFor('zh')){
  QL.actions.font(plan.id);
  assert.equal(document.documentElement.style.getPropertyValue('--body'),plan.body);
  assert.equal(document.querySelector('.quiz .qtext'),stem);
  assert(document.querySelector('.opt.is-sel'));
}
QL.actions['close-sheet']();
QL.actions.submit();
assert.equal(QL.quiz.answeredCount(),1);
await QL.actions.preview(bank);
$('confirmOffering').checked=true;
await QL.actions['submit-bank'](bank);
await preview.change('owner');
assert.equal($('profileLabel').textContent,preview.accounts.owner.username);
assert.equal($('profileUid').textContent,'UID · 001');
assert.equal(QL.fonts.current('zh').id,'brush');
assert.match(document.documentElement.style.getPropertyValue('--body'),/^'Ma Shan Zheng'/);
assert.match($('view').textContent,/UID · 001/);
assert.match($('view').textContent,/投稿审核 · 2/);
await QL.actions.review(bank);await QL.actions.approve(bank);
assert.match($('view').textContent,/投稿审核 · 1/);
await preview.change('guest');await wait(5);
assert.equal($('profileLabel').textContent,'登录 / 注册');
assert.equal($('profileUid').textContent,'');
assert($('profileUid').hidden);
assert.match($('schoolChoice').textContent,/180 \/ \d{5}/);
const schoolFilter=document.querySelector('[data-filter="school"]');
schoolFilter.value='阿德莱德大学';
schoolFilter.dispatchEvent(new dom.Event('input',{bubbles:true}));
assert($('schoolChoice').querySelector('option[value="Adelaide University"]'));
assert.equal($('accountForm').querySelectorAll('.required-star').length,6);
assert(!$('gradeChoice').textContent.includes('大一'));
assert($('gradeChoice').textContent.includes('2026级'));
assert($('accountForm').elements.namedItem('password').disabled);
assert.equal($('profileAvatar').dataset.avatar,'guest');
assert.equal($('accountForm').querySelectorAll('[name="avatar"]').length,32);
assert.equal($('accountForm').querySelectorAll('[name="avatarColor"]').length,12);
await preview.change('student');
assert(!$('profileUid').hidden);
assert.equal(QL.quiz.answeredCount(),1);
QL.quiz.finish();
await QL.actions.space('public');QL.render();
assert.equal($('matchCount').textContent,'7 / 7');
const row=Object.values(QL.catalog.courses).find(c=>c.remote==='public' && c.code==='高数');
assert(row);
await QL.actions.versions(row.id);
assert.match($('sheetBody').textContent,/v1/);

const exam={...win.demoAssets.logic,course:{scope:'general',title:'考研真题',code:'EXAM',year:2026}};
const {id}=await preview.request('banks',JSON.stringify(exam));
const examPath='banks/'+id;
await preview.request(examPath+'/versions',{bank:exam,note:'补充说明',base:1});
await preview.request(examPath+'/submit',{version:2});
await preview.change('owner');
const pending=(await preview.request('owner/queue')).find(entry=>entry.id===id);
assert.equal(pending.scope,'general');
assert.equal(pending.year,2026);
assert(!pending.school && !pending.term);
await QL.actions.review(id);
assert.match($('sheetBody').textContent,/通用题库 · 考研真题 · 2026/);
await QL.actions.approve(id);
const published=(await preview.request('public')).find(entry=>entry.code==='EXAM');
assert.equal(published.scope,'general');
assert.equal(published.year,2026);
assert(!published.school && !published.term);
console.log('Offline HTML passed: quiz, account switching, practice resume, publication, moderation and registration directory.');
