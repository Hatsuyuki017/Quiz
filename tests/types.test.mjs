import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {spawnSync} from 'node:child_process';
import types from '../js/types.js';
import validation from '../js/validation.js';

const example = type => structuredClone(types.get(type).example);
const bank = (...questions) => ({schema:'quiz-ledger/bank@1',id:'exam',
  course:{scope:'general',year:2026,code:'EX',title:'Exam'},units:[{id:'U1',title:'Exam'}],questions});
function browser() {
  const win = {console};
  win.window=win;
  for (const script of ['types','validation','bank','store','legacy','quiz'])
    runInNewContext(readFileSync('js/'+script+'.js','utf8'),win,{filename:script});
  return win.QL;
}

test('numeric equality compares exact rationals. Tolerances require an explicit opt-in',()=>{
  const result = (ref,input,tolerance) => types.grade({...example('fill_blank'),answer:[ref],tolerance},[input]).ok;
  for (const [ref,input] of [
    ['0','0.0009'],['10000','10009'],['9007199254740993','9007199254740992'],
    ['0','1e-400'],['1/3','0.3333333333333333'],['0','1/0'],['x^2','X^2'],['1','1.00000000000000001']
  ]) assert.equal(result(ref,input),null,input);
  for (const input of ['0.50','1/2','2/4','5e-1','$.5$','\\frac{1}{2}','\\tfrac12','-1/-2'])
    assert.equal(result('0.5',input),true,input);
  assert.equal(result('0','0.01',{relative:1}),null);
  assert.equal(result('0','0.01',{absolute:0.01}),true);
  assert.equal(result('10000','10009',{relative:0.001}),true);
  assert.equal(result('10000','10011',{relative:0.001}),null);
  assert.equal(result('1.01','1.02',{absolute:0.01}),true);
  const q = {...example('fill_blank'),question:'____ ____',answer:['1','2'],accept:[['one'],[]],
    tolerance:[null,{absolute:0.1}]};
  assert.equal(types.grade(q,['one','2.1']).ok,true);
  assert.equal(types.grade(q,['1.001','2.1']).ok,null);
});

test('the registry round-trips every example through validation, practice and grading',()=>{
  const QL=browser();
  const schema=JSON.parse(readFileSync('schema/bank.schema.json'));
  assert.deepEqual(schema.$defs.question.properties.type.enum,types.ids);
  const input=bank(...types.ids.map(type=>({...example(type),id:type})));
  const cleaned=validation.publishable(input);
  assert.deepEqual(cleaned,input);
  QL.catalog.banks.exam=QL.catalog.normalise(cleaned,{id:'exam'});
  const r=QL.quiz.start({courses:['exam']});
  assert.equal(r.items.length,types.ids.length);
  for (const key of r.items) {
    const q=QL.catalog.question(key);
    const mode=types.get(q.type).mode;
    const draft=mode==='boolean'?['T']:mode==='single'?[q.answer]:q.answer;
    QL.quiz.setDraft(key,draft);
  }
  assert.equal(QL.quiz.finish(),null);
  assert.equal(QL.quiz.counts().pending,2);
  for (let i=0;i<2;i++) {
    assert.equal(types.get(QL.quiz.current().type).mode,'text');
    QL.quiz.judge(true);
    QL.quiz.finish();
  }
  assert.equal(QL.quiz.summary.correct,types.ids.length);
  assert.equal(QL.store.history().length,types.ids.length);
  assert.equal(types.grade(example('ordering'),['A','B','C']).ok,false);
  assert.equal(types.grade(example('matching'),['A','C']).ok,false);
  assert.equal(types.grade(example('compound'),['5','wrong']).score,0.5);
  assert.equal(types.grade(example('partial_choice'),['A','B']).score,0);
  assert.equal(types.grade(example('partial_choice'),['A']).score,0.5);
});

test('local loader, publishing, and the build CLI agree on malformed questions',()=>{
  const QL=browser();
  const run=input=>spawnSync(process.execPath,['tools/validate.mjs'],{input:JSON.stringify(input),encoding:'utf8'});
  assert.equal(run(bank(example('essay'))).status,0);
  for (const [kind,change] of [
    ['single_choice',{answer:'Z'}],['true_false',{tags:Array.from({length:33},(_,i)=>'tag'+i)}],
    ['fill_blank',{question:'$ ____'}],['fill_blank',{answer:['x','y']}],['fill_blank',{accept:[[] ,[]]}],
    ['numeric',{answer:['1/0']}],['numeric',{tolerance:{relative:-1}}],['numeric',{tolerance:[]}],
    ['numeric',{tolerance:{absolute:1,unknown:1}}],['partial_choice',{partialCredit:1}],
    ['ordering',{answer:['A','B']}],['matching',{prompts:['one']}],['compound',{answer:['bad']}],
    ['multiple_choice',{answer:['A','A']}],['true_false',{unit:'missing'}]
  ]) {
    const input=bank({...example(kind),...change});
    assert.throws(()=>validation.publishable(input));
    assert.throws(()=>QL.catalog.normalise(input,{id:'exam'}));
    assert.equal(run(input).status,1);
  }
});

test('legacy backups use actual bank memberships and never guess from substrings',async()=>{
  const QL=browser();
  const id='example-mao-23';
  for (const bankId of ['math','history']) {
    QL.catalog.courses[bankId]={id:bankId,bank:bankId+'.json'};
    QL.catalog.banks[bankId]={id:bankId,byId:bankId==='math'?{[id]:example('single_choice')}:{}};
  }
  const old={history:[{id,userAnswer:'A',correctAnswer:'B',time:'2025-01-01'}],notes:{[id]:'my note'},stats:{[id]:{attempts:1}}};
  const migrated=await QL.legacy.migrate(old,()=>assert.fail('unexpected ambiguity'));
  assert.equal(migrated.data.notes['math:'+id],'my note');
  assert.equal(migrated.data.history[0].k,'math:'+id);
  assert.equal(migrated.data.stats['math:'+id].a,1);
  QL.catalog.banks.history.byId[id]=example('true_false');
  assert.equal(await QL.legacy.migrate(old,()=>null),null);
  assert.equal((await QL.legacy.migrate(old,()=>'history')).data.history[0].ty,'true_false');
  assert.equal(QL.store.history().length,0);
});
