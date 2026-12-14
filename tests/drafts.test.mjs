import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext, runInContext} from 'node:vm';
import {setImmediate as tick} from 'node:timers/promises';
const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');

function session(types, memory = new Map()) {
  const localStorage = {getItem:k=>memory.get(k), setItem:(k,v)=>memory.set(k,v), removeItem:k=>memory.delete(k)};
  const win = createContext({localStorage, parent:{}, console});
  win.window = win;
  const load = name => runInContext(read('js/'+name+'.js'), win, {filename:name+'.js'});
  ['types','store','bank','quiz'].forEach(load);
  const {QL} = win;
  const course = {id:'course',code:'TEST'};
  const questions = types.map((type,i) => ({
    ...QL.types.get(type).example, id:'Q'+i, key:'course:Q'+i, bank:'course', order:i, tags:[]
  }));
  const byId = Object.fromEntries(questions.map(q=>[q.id,q]));
  QL.catalog.courses.course = course;
  QL.catalog.banks.course = {questions,byId,unitMap:{U1:{index:0,title:'Test'}}};
  QL.catalog.semesters = [{id:'demo',courses:[course]}];
  Object.assign(QL.catalog, {defaultSemester:'demo',init:async()=>{},loadMany:async()=>{}});
  return {QL,win,load,memory,questions};
}

test('ten edits survive paging and reload, without counting until submission', () => {
  const types = Array(10).fill('single_choice');
  const {QL,memory} = session(types);
  const r = QL.quiz.start({courses:['course']});
  for (const key of r.items) {
    QL.quiz.setDraft(key, ['A']);
    QL.quiz.next();
  }
  assert.equal(QL.store.history().length,0);
  const {quiz,store} = session(types,memory).QL;
  quiz.restore();
  assert.equal(quiz.round.index,9);
  assert.equal(quiz.counts().drafts,10);
  assert.equal(quiz.answeredCount(),0);
  for (const key of r.items) assert.equal(quiz.draft(key)[0],'A');
  quiz.go(0);
  quiz.setDraft(r.items[0],['B']);
  quiz.answer('B');
  assert.equal(quiz.setDraft(r.items[0],['A']),false);
  assert.equal(quiz.draft(r.items[0]),null);
  assert.equal(store.history().length,1);
  quiz.submitDrafts();
  quiz.submitDrafts();
  assert.equal(quiz.finish().correct,9);
  assert.equal(store.history().length,10);
  assert.equal(store.round(),null);
  for (const key of r.items) assert.equal(store.stat(key).a,1);
});

test('drafts, skipped items, partial credit and self-assessment are distinct', () => {
  const types = ['true_false','multiple_choice','fill_blank','numeric','partial_choice'];
  const {QL,memory,questions} = session(types);
  const {quiz} = QL;
  const r = quiz.start({courses:['course']});
  const [tf,multi,blank,number,partial] = questions.map(q=>q.key);
  quiz.setDraft(tf,['T']);
  quiz.setDraft(multi,['A']);
  quiz.setDraft(multi,[]);
  quiz.setDraft(blank,['  ']);
  assert.equal(quiz.draft(blank),null);
  quiz.setDraft(blank,[,'second']);
  assert.deepEqual([...quiz.draft(blank)],['','second']);
  quiz.setDraft(blank,['0.5001']);
  quiz.setDraft(number,['3.333']);
  quiz.setDraft(partial,['A']);
  assert.equal(quiz.counts().blank,1);
  assert.equal(quiz.finish(),null);
  assert.equal(quiz.current().key,blank);
  assert.equal(r.reviewing,true);
  assert.equal(QL.store.history().length,3);
  const restored = session(types,memory).QL;
  restored.quiz.restore();
  assert.equal(restored.quiz.round.reviewing,true);
  assert.equal(restored.quiz.state(blank).inputs[0],'0.5001');
  restored.quiz.judge(true);
  restored.quiz.judge(false);
  const summary = restored.quiz.finish();
  assert.equal(summary.answered,4);
  assert.equal(summary.correct,3);
  assert.equal(summary.score,3.5);
  assert.deepEqual([...summary.wrong],[partial]);
  assert.equal(restored.store.history().length,4);
  assert.equal(restored.store.stat(multi),null);
});

test('every registered response round-trips through a saved draft and the same grader', () => {
  const types = [...session([]).QL.types.ids];
  const {QL,questions,memory} = session(types);
  QL.quiz.start({courses:['course']});
  for (const q of questions) {
    const values = QL.types.get(q.type).mode === 'boolean' ? [q.answer ? 'T' : 'F'] :
      Array.isArray(q.answer) ? q.answer : [q.answer];
    QL.quiz.setDraft(q.key,values);
  }
  const {quiz,store} = session(types,memory).QL;
  quiz.restore();
  assert.equal(quiz.counts().drafts,types.length);
  quiz.submitDrafts();
  assert.equal(quiz.counts().drafts,0);
  for (const q of questions) {
    if (QL.types.get(q.type).mode === 'text') {
      assert.equal(quiz.state(q.key).ok,null);
      quiz.go(quiz.firstPending());
      quiz.judge(true);
    } else assert.equal(quiz.state(q.key).ok,true,q.type);
  }
  assert.equal(quiz.finish().score,types.length);
  assert.equal(store.history().length,types.length);
});

test('old rounds without drafts restore, and removed questions leave no dangling drafts', () => {
  const {QL,memory} = session(['true_false','single_choice']);
  const r = QL.quiz.start({courses:['course']});
  delete r.drafts;
  QL.quiz.save();
  QL.quiz.restore();
  QL.quiz.setDraft(r.items[1],['A']);
  const restored = session(['true_false'],memory).QL;
  assert.equal(restored.quiz.restore().items.length,1);
  assert.equal(restored.quiz.counts().drafts,0);
});

test('Next, answer sheet, text entry, confirmation and self-assessment in the UI',
  {skip: !process.env.QL_TEST_DOM}, async () => {
    const {parseHTML} = await import(process.env.QL_TEST_DOM);
    const {document,window:dom} = parseHTML(read('index.html'));
    const $ = s => document.querySelector(s);
    const click = s => { assert($(s),s); $(s).click(); };
    const {QL,win,load} = session(['true_false','multiple_choice','fill_blank','fill_blank']);
    Object.assign(win,{document,location:{hash:'#quiz'},navigator:{language:'zh'},Event:dom.Event,
      addEventListener(){},dispatchEvent(){},scrollTo(){},scrollY:0,clearTimeout,setTimeout});
    for (const d of document.querySelectorAll('dialog')) {
      d.showModal = ()=>{ d.open=true; };
      d.close = ()=>{ d.open=false; d.dispatchEvent(new dom.Event('close')); };
    }
    ['i18n','tex','md','response','views'].forEach(load);
    QL.fonts = {applyFor(){}};
    QL.community = {init(){},mounted(){},wire(){},reportLink:()=>'',courseLabel:c=>c.code};
    QL.palette = ()=>({id:'warm',bg:'#ffffff',cats:['#121212']});
    QL.icon = QL.paletteRule = ()=>'';
    load('app');
    await tick();
    assert(QL.app.isReady(),$('#viewSub').textContent);
    QL.quiz.start({courses:['course']});
    QL.render();
    click('.opt[data-arg="T"]');
    assert($('.card .is-draft.is-cur'));
    click('[data-act="next"]');
    click('.opt[data-arg="A"]');
    click('.opt[data-arg="B"]');
    click('[data-act="goto"][data-arg="0"]');
    assert($('.opt.is-sel[data-arg="T"]'));
    click('[data-act="tab"][data-arg="multiple_choice"]');
    assert.equal(document.querySelectorAll('.opt.is-sel').length,2);
    click('[data-act="next"]');
    const type = value => {
      $('#blank-0').value=value;
      $('#blank-0').dispatchEvent(new dom.Event('input',{bubbles:true}));
    };
    type('0.501');
    click('[data-act="next"]');
    type('0.2');
    click('[data-act="prev"]');
    assert.equal($('#blank-0').value,'0.501');
    assert.equal($('#draftCount').textContent,'4');
    click('[data-act="end"]');
    click('#confirmNo');
    await tick();
    assert.equal(QL.store.history().length,0);
    click('[data-act="end"]');
    click('#confirmYes');
    await tick();
    assert.equal(document.querySelectorAll('.card .is-wait').length,2);
    click('[data-act="judge"][data-arg="1"]');
    assert.equal(document.querySelectorAll('.card .is-wait').length,1);
    click('#judgeBad');
    assert.equal(QL.quiz.summary.answered,4);
    assert.equal(QL.quiz.summary.correct,3);
    assert.equal(QL.store.history().length,4);
  });

test('cloud practice accepts resumable drafts and rejects malformed or overlapping entries', async () => {
  const {practiceService} = await import('../server/practice.mjs');
  const service = practiceService({
    sql:()=>({get:()=>null,run(){}}),transaction:fn=>fn(),box:{seal:()=>''},
    reject:(status,message)=>{throw Error(status+' '+message);}
  });
  const {QL} = session(['single_choice']);
  const round = QL.quiz.start({courses:['course']});
  const key = round.items[0];
  QL.quiz.setDraft(key,['A']);
  const write = () => service.write(1,{uid:'000000001',revision:0,data:QL.store.exportAll().data});
  assert.equal(write().revision,1);
  for (const drafts of [null,[],{'course:unknown':['T']},{[key]:[null]},{[key]:[' ']}]) {
    round.drafts = drafts;
    assert.throws(write,/400/);
  }
  round.drafts = {[key]:['A']};
  round.answers[key] = {ok:true,picks:['A']};
  assert.throws(write,/400/);
  delete round.drafts;
  assert.equal(write().revision,1);
});
