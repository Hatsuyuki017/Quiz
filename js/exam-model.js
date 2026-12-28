/* Course metadata lives outside the graded bank. Original question keys, answers,
 * version marks and practice histories never depend on a basket or a paper. */
(function (root) {
  'use strict';
  const final = 'ouc-real-analysis-final-2026spring';
  const test = 'ouc-real-analysis-quiz-2026spring';
  const ode = 'ouc-ode-2025autumn';
  const courses = {
    real: { title:'实变函数', en:'Real Analysis', banks:[final,test] },
    ode: { title:'常微分方程', en:'Ordinary Differential Equations', banks:[ode] }
  };

  // Each row identifies an exam section independently of the interaction type.
  // In particular both definitions and examples use the short-answer editor.
  // IDs, rather than the current JSON order, pin marks to the right prompt.
  const sections = {
    f1: [['填空','B',[6,6,3,3]],['判断','TF',Array(6).fill(2)],['简答','SA',[15,15]],['证明','P',[10,10,10]],['计算','C',[10]]],
    f2: [['填空','B',[6,6,3]],['选择','SC',Array(5).fill(3)],['辨析','D',[10,10]],['计算','C',[10,10]],['证明','P',[10,10,10]]],
    theory: [['定义与定理','D',Array(10).fill(5)],['判断','TF',Array(20).fill(2)],['举例','EX',[5,5]]],
    first: [['是非','TF',Array(5).fill(2)],['选择','SC',Array(5).fill(3)],['填空','B',Array(5).fill(5)],['通解','S',Array(4).fill(8)],['综合','A',[9,9]]]
  };
  const papers = {
    f1:{course:'real',bank:final,year:2026,term:'春',title:'期末模拟一',source:'参照 2024 样题结构',prefix:'F1-'},
    f2:{course:'real',bank:final,year:2026,term:'春',title:'期末模拟二',source:'参照 2022、2023 及 2026 春笔试结构',prefix:'F2-'},
    theory:{course:'real',bank:test,year:2026,term:'春',title:'理论小测模拟',source:'第 1–4 章 · 60 min',prefix:'QZ-',minutes:60},
    first:{course:'ode',bank:ode,year:2025,term:'秋',title:'第一次测试模拟',source:'第 1–2 章 · 2025 秋测验结构',prefix:'Q1-'}
  };
  for (const [id,paper] of Object.entries(papers)) {
    paper.slots=sections[id].flatMap(([section,code,scores])=>scores.map((points,i)=>({
      id:paper.prefix+code+String(i+1).padStart(id==='theory' && code==='TF'?2:1,'0'),
      section,points
    })));
  }

  // Curated memberships. A short-answer quiz and a final can test the same
  // theorem even if their labels, question IDs and grading methods differ.
  const topics = {
    real:{
      '集合与基数':'F2-B2 SP-1 QZ-D5 QZ-TF01 QZ-TF03 QZ-TF04 QZ-TF09 QZ-TF16 QZ-TF17 QZ-EX1',
      '集列极限':'F1-B1 F2-B1 F2-P1 QZ-D9 QZ-TF20',
      '点集与拓扑':'F1-B4 F1-TF6 SP-2 QZ-D6 QZ-D7 QZ-TF02 QZ-TF05 QZ-TF08 QZ-TF13 QZ-TF14 QZ-TF15 QZ-EX2',
      'Cantor 集':'F1-B2 F1-SA2 F2-SC2 SP-2 QZ-EX2',
      '外测度与可测集':'F1-TF6 F1-P1 F2-SC3 F2-D1 F2-P1 SP-3 QZ-D4 QZ-TF06 QZ-TF07 QZ-TF10 QZ-TF12 QZ-EX2',
      '零测集与几乎处处':'F1-B3 F1-TF1 F1-TF3 F2-D2 QZ-D3 QZ-TF11',
      '可测函数':'F1-P2 F2-SC5 SP-4 QZ-D10 QZ-TF18 QZ-TF19',
      '函数列的收敛':'F1-TF2 F1-TF4 F2-SC4 F2-D2 F2-P2 QZ-D1 QZ-D2 QZ-D8 QZ-TF11',
      'Egoroff 定理':'F1-TF2 QZ-D2',
      'Lusin 定理':'SP-4 QZ-D1',
      'Lebesgue 积分与可积性':'F1-B3 F1-TF1 F1-TF3 F1-TF5 F1-SA2 F1-P3 F2-SC5 F2-P3 SP-5 SP-6',
      '积分极限定理':'F1-TF4 F1-SA1 F1-C1 F2-B3 F2-D2 F2-C2',
      '乘积测度与 Fubini 定理':'F1-B2 F2-SC1 F2-C1 SP-7'
    },
    ode:{
      '阶、线性性与通解':'Q1-TF1 Q1-TF2 Q1-SC1 Q1-SC2 Q1-SC3 Q1-B1 Q1-B5 CS_DIAG-1',
      '一阶线性方程':'Q1-TF3 Q1-SC2 Q1-S1 Q1-S2 Q1-A1 Q1-A2 CS_DIAG-2',
      '积分因子与恰当方程':'Q1-TF4 Q1-B3 Q1-B4 CS_DIAG-2 CS_DIAG-3',
      '分离变量与齐次变换':'Q1-TF5 Q1-SC4 Q1-S3 Q1-B2',
      '几何与积分方程建模':'Q1-SC3 Q1-SC5 Q1-B1 Q1-B2 Q1-S2 Q1-A1 Q1-A2 CS_DIAG-4',
      '隐式方程与奇解':'Q1-S4 CH3-5',
      '存在唯一性与延拓':'CH3-1 CH3-2 CH3-3 CH3-4 CH3-6',
      'Picard 迭代':'CH3-1 CH3-2 CH5-2',
      '高阶线性方程':'CH4-1 CH4-2 CH4-3 CH4-4 CH4-5 CH4-6 CH5-1',
      'Liouville 公式':'CH4-2 CH5-3',
      '常数变易法':'CH4-4 CH5-4',
      '线性方程组':'CH5-1 CH5-2 CH5-3 CH5-4 CH5-5'
    }
  };
  function index(course,banks) {
    const membership = new Map();
    for (const [name,ids] of Object.entries(topics[course])) for (const id of ids.split(' ')) {
      if (!membership.has(id)) membership.set(id,[]);
      membership.get(id).push(name);
    }
    const rows = [];
    for (const bankId of courses[course].banks) {
      const bank = banks[bankId];
      if (!bank) throw Error(bankId);
      const byId = new Map(bank.questions.map(q=>[q.id,q]));
      for (const [id,p] of Object.entries(papers)) {
        if (p.bank !== bankId) continue;
        p.slots.forEach((slot,i)=>{
          const q=byId.get(slot.id);
          if (!q) throw Error(p.title+' · '+slot.id);
          rows.push({q,section:slot.section,points:slot.points,paper:id,number:i+1,topics:membership.get(q.id)||[q.topic]});
          byId.delete(q.id);
        });
      }
      for (const q of byId.values()) rows.push({q,paper:'extra',section:q.section,
        points:bankId===final?10:null, topics:membership.get(q.id)||[q.topic]});
    }
    return rows;
  }
  // Group only known offerings. Unknown, private and newly installed banks
  // are independent even if they have identical titles or local question IDs.
  const groups = {
    ...courses,
    pde:{title:'数学物理方程',en:'Equations of Mathematical Physics',banks:['ouc-pde-past-papers']},
    adsa:{title:'算法与数据结构分析',en:'ADSA',banks:['ouc-adsa-midterm-2025autumn','ouc-adsa-final-2025autumn']},
    oor:{title:'优化与运筹学',en:'Optimisation and Operations Research',banks:['ouc-oor-final-2026spring','ouc-oor-test-2026spring','ouc-or-zh-2026spring']},
    smi:{title:'统计建模与推断',en:'Statistical Modeling and Inference',banks:['ouc-smi-final-2026spring','ouc-smi-theory-test-2026spring']},
    mao:{title:'毛概',en:'Mao Zedong Thought',banks:['mao','ouc-maogai-2026spring']},
    xi:{title:'习概',en:'Xi Jinping Thought',banks:['xi','ouc-xigai-2026spring']}
  };
  function directory(entries) {
    const table=Object.create(null), grouped=new Set();
    for(const [key,g] of Object.entries(groups)){
      if(!g.banks.every(id=>entries[id]?.bank && !entries[id].remote)) continue;
      table[key]=g;
      g.banks.forEach(id=>grouped.add(id));
    }
    for(const c of Object.values(entries)){
      if(grouped.has(c.id)) continue;
      table['bank-'+c.id]={title:c.title||c.code,en:c.title||c.code,banks:[c.id]};
    }
    return table;
  }

  // A unit is an exam only when its source identifies it as one. Multi-part
  // mocks in NM and OOR span five catalog units but share one mark scheme.
  const mockUnits={
    'ouc-gaodai1-midterm-2024autumn':['M1','M2'],
    'ouc-shufen3-final-2025autumn':['F1','F2'],
    'ouc-phy3-2-2025autumn':['M1'],
    'ouc-complex-analysis-final-2026spring':['F1','F2'],
    'ouc-adsa-midterm-2025autumn':['M1'],
    'ouc-adsa-final-2025autumn':['F1'],
    'ouc-oor-test-2026spring':['TEST-M1','TEST-M2'],
    'ouc-numerical-methods-2026spring':['EXAM'],
    'ouc-oor-final-2026spring':['EXAM']
  };
  function mark(section){
    const match=/(?:每题|本题|共|\(|（|\[)(\d+)(?:分| marks?\])/.exec(section);
    if(!match) throw Error('Missing marks: '+section);
    return Number(match[1]);
  }
  const kind=r=>r.kind||r.q.type;
  const distinct=xs=>[...new Set(xs.filter(Boolean))];
  function describe(course,banks,info=groups[course],label=t=>t){
    if(Object.hasOwn(courses,course)){
      const docs=Object.fromEntries(Object.entries(papers).filter(([,p])=>p.course===course));
      return {base:index(course,banks),papers:docs,topics:Object.keys(topics[course])};
    }
    const docs=Object.create(null), base=[];
    for(const id of info.banks){
      const bank=banks[id];
      if(!bank) throw Error(id);
      const units=new Map(bank.units.map(u=>[u.id,u]));
      const tags=new Map();
      for(const q of bank.questions) for(const t of distinct([q.topic,...(q.tags||[])]))
        tags.set(t,(tags.get(t)||0)+1);
      const mocks=mockUnits[id]||[];
      const sorted=bank.questions.slice().sort((a,b)=>a.order-b.order);
      const parts=Math.ceil(sorted.length/25);
      const offset=base.length;
      for(const [i,q] of sorted.entries()){
        const unit=units.get(q.unit);
        const mock=mocks.find(k=>k===q.unit || k==='EXAM' && q.unit.startsWith('EXAM-Q'));
        const r={q,section:label(q.type),points:null,paper:'extra'};
        if(course==='pde'){
          const [,year,variant]=unit.id.split('-');
          r.paper=unit.id;
          r.section=q.section.split('（')[0];
          r.kind='pde-'+r.section.split('、')[1];
          r.points=mark(q.section);
          r.topics=distinct([q.topic,...q.tags]);
          docs[r.paper]??={title:unit.title,year:Number(year),term:'秋',variant,past:true,source:bank.meta.source};
        }else{
          const shared=distinct([q.topic,...(q.tags||[])]).filter(t=>tags.get(t)>1 &&
            !/^(?:期[中末]模拟.|.*[选空]题|判断题|是非题|计算题|证明题|简答题|模拟卷|mock.*)$/i.test(t));
          const heading=unit.title.replace(/^(?:Final Mock — Q\d+: |Practice — )/,'');
          r.topics=distinct([(!mock||mock==='EXAM') && heading,...shared]);
          if(!r.topics.length) r.topics=[q.topic||heading];
          if(mock){
            r.paper=id+'-'+mock;
            r.points=mark(q.section);
            r.section=(mock==='EXAM'?'Question '+q.unit.split('Q')[1]:
              mock.startsWith('TEST-')?label(q.type):q.section.split(/（| — | \[/)[0]).slice(0,120);
            docs[r.paper]??={title:mock==='EXAM'?bank.code+' · Final Mock':unit.title,source:bank.title,
              year:Number(bank.course.term.slice(0,4)),term:bank.course.term.endsWith('spring')?'春':'秋'};
          }else if(!mocks.length){
            // Bound practice sets to 25 questions, balancing the tail instead
            // of leaving a one-question paper. These are not past exams.
            const part=Math.floor(i*parts/sorted.length)+1;
            r.paper=id+'-practice-'+part;
            docs[r.paper]??={title:bank.code+(parts>1?' · '+part+' / '+parts:''),practice:true,source:bank.title};
          }
        }
        base.push(r);
      }
      const counters=new Map();
      for(const row of base.slice(offset)) {
        const n=(counters.get(row.paper)||0)+1;
        counters.set(row.paper,n);
        row.number=n;
      }
    }
    return {base,papers:docs,topics:distinct(base.flatMap(r=>r.topics))};
  }
  const total = items => items.reduce((a,b)=>a+b.points,0);
  function choice(row) {
    return {key:row.q.key,points:row.points ?? 5,section:row.section};
  }
  // Preserve mathematical punctuation and alternatives. Only identical content
  // competes for the same slot. Changing a bracket must not merge two formulas.
  function identity(row) {
    const q=row.q;
    const figure=q.figure;
    return JSON.stringify([q.type,q.question.trim(),q.options,q.prompts,
      figure && [figure.key ?? figure.id,figure.latex,figure.caption || '']]);
  }
  function frequent(base,papers) {
    // Keep original rows for question numbers and drill-down. Sort a copy so
    // equal counts follow the newest paper, then its variant and printed order.
    const rows=base.filter(r=>papers[r.paper]?.past===true);
    rows.sort((a,b)=>papers[b.paper].year-papers[a.paper].year ||
      (a.paper===b.paper ? a.number-b.number : a.paper<b.paper ? -1 : 1));
    const groups=new Map();
    for(const row of rows){
      const key=identity(row);
      if(!groups.has(key)) groups.set(key,new Map());
      const sources=groups.get(key);
      if(!sources.has(row.paper)) sources.set(row.paper,row);
    }
    const ranking=[];
    for(const sources of groups.values()){
      if(sources.size<2) continue;
      const occurrences=[...sources.values()];
      ranking.push({row:occurrences[0],count:sources.size,occurrences});
    }
    return ranking.sort((a,b)=>b.count-a.count).slice(0,20);
  }
  function pick(rows, quotas, {priority=()=>0, random=Math.random}={}) {
    const used=new Set(), coverage=new Map(), items=[], missing=[];
    for (const {type,count,points} of quotas) {
      if (!Number.isInteger(count)||count<0||count>200||!Number.isInteger(points)||points<1||points>1000)
        throw RangeError('quota');
      const candidates=rows.filter(x=>kind(x)===type).map(x=>({x,key:identity(x),weight:priority(x)+random()}));
      for(let i=0;i<count;i++){
        let best, max=-Infinity;
        for(const {x,key,weight} of candidates){
          if(used.has(key)) continue;
          const rank=weight-Math.min(...x.topics.map(t=>coverage.get(t)||0))*0.8;
          if(rank>max){best=x; max=rank;}
        }
        if(!best){missing.push({type,count:count-i});break;}
        used.add(identity(best));
        for (const t of best.topics) coverage.set(t,(coverage.get(t)||0)+1);
        items.push({key:best.q.key,section:type,points});
      }
    }
    return {items,missing};
  }
  const model={directory,describe,kind,courses,papers,topics,index,choice,total,pick,identity,frequent};
  if(typeof module!=='undefined' && module.exports) module.exports=model;
  else root.QL.examModel=model;
})(typeof window==='undefined'?globalThis:window);
