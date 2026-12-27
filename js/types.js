/* The same registry drives bank import, templates, practice, sync and the JSON schema.
 * Only bundled code supplies behaviours. A user template contains data only. */
(function (root) {
  'use strict';
  const tr = (zh, en) => root.QL?.lang === 'en' ? en : zh;

  // Parse finite decimal numbers and simple fractions without rounding them to doubles.
  // Bounds keep very large powers and long pasted expressions out of arithmetic.
  function decimal(value) {
    if (value.length > 512) return null;
    const m = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(value);
    if (!m || Math.abs(Number(m[5] || 0)) > 512) return null;
    const tail = m[3] || m[4] || '';
    const n = BigInt((m[2] || '0') + tail) * (m[1] === '-' ? -1n : 1n);
    const shift = Number(m[5] || 0) - tail.length;
    return shift < 0 ? [n, 10n ** BigInt(-shift)] : [n * 10n ** BigInt(shift), 1n];
  }

  function normal(value) {
    return String(value).trim().replace(/^\$\$?([\s\S]*?)\$\$?$/, '$1').trim()
      .replace(/−/g, '-').replace(/\\[dt]frac/g, '\\frac')
      .replace(/^([+-]?)\\frac\s*\{([+-]?[\d.]+)\}\s*\{([+-]?[\d.]+)\}$/, '$1$2/$3')
      .replace(/^([+-]?)\\frac\s*(\d)\s*(\d)$/, '$1$2/$3')
      .replace(/\s*\/\s*/g, '/');
  }
  function number(s) {
    const parts = s.split('/');
    const a = decimal(parts[0]);
    if (parts.length === 1) return a;
    const b = parts.length === 2 && decimal(parts[1]);
    if (!a || !b || b[0] === 0n) return null;
    const sign = b[0] < 0n ? -1n : 1n;
    return [sign * a[0] * b[1], sign * a[1] * b[0]];
  }
  const abs = n => n < 0n ? -n : n;
  function matches(input, ref, tolerance) {
    const a = normal(input), b = normal(ref);
    if (!a || !b) return false;
    if (a === b) return true;
    const x = number(a), y = number(b);
    if (!x || !y) return false;
    const diff = abs(x[0] * y[1] - y[0] * x[1]);
    if (!diff) return true;
    if (!tolerance) return false;
    const [an, ad] = decimal(String(tolerance.absolute || 0));
    const [rn, rd] = decimal(String(tolerance.relative || 0));
    return diff * ad <= an * x[1] * y[1] || diff * rd <= rn * abs(y[0]) * x[1];
  }

  function choice(q, response) {
    const picks = Array.isArray(response) ? [...new Set(response)].sort() : [response];
    const right = Array.isArray(q.answer) ? q.answer : [q.answer];
    const subset = picks.length > 0 && picks.every(label => right.includes(label));
    const ok = subset && right.length === picks.length;
    return {ok, ua:picks.join(', ') || '—', picks};
  }
  function partial(q, response) {
    const result = choice(q, response);
    const subset = result.picks.length && result.picks.every(label => q.answer.includes(label));
    result.score = result.ok ? 1 : subset ? (q.partialCredit ?? result.picks.length / q.answer.length) : 0;
    return result;
  }
  function written(q, response) {
    const inputs = q.answer.map((_, i) => String(response[i] ?? '').trim());
    return {inputs, picks:[], ua:inputs.map(x => x || '—').join(' ; '), ok:null};
  }
  function blanks(q, response) {
    const result = written(q, response);
    const parts = result.inputs.map((input, i) => {
      const tolerance = Array.isArray(q.tolerance) ? q.tolerance[i] : q.tolerance;
      return [q.answer[i], ...(q.accept?.[i] || [])].some(ref => matches(input, ref, tolerance));
    });
    if (parts.every(Boolean)) result.ok = true;
    return {...result, parts};
  }
  function compound(q, response) {
    const result = blanks(q, response);
    result.score = result.parts.filter(Boolean).length / result.parts.length;
    result.ok = result.score === 1;
    return result;
  }
  function sequence(q, response) {
    const result = written(q, response);
    result.parts = result.inputs.map((v,i) => v === q.answer[i]);
    result.ok = result.parts.every(Boolean);
    return result;
  }

  const string = (maxLength = 16000) => ({type:'string', pattern:'\\S', maxLength});
  const array = (items, minItems = 1, maxItems = 100) => ({type:'array', items, minItems, maxItems});
  const label = {...string(100), not:{pattern:'[|]'}};
  const options = array({type:'object',required:['label','text'],properties:{label,text:string()}}, 2, 50);
  const labels = {...array(label,1,50), uniqueItems:true};
  const margin = {type:'object',minProperties:1,additionalProperties:false,
    properties:{absolute:{type:'number',minimum:0},relative:{type:'number',minimum:0}}};
  const numericFields = {
    answer:array(string()), accept:array(array(string(),0)),
    tolerance:{oneOf:[margin,array({oneOf:[margin,{type:'null'}]})]}
  };
  const textFields = {answer:array(string(),1,1),rubric:string()};
  const simple = {options, answer:labels};
  const digits = ['2','1','3'].map((text,i) => ({label:'ABC'[i],text}));
  const definitions = [];
  function register(id, zh, en, mode, fields, grade, sample, extra = {}) {
    definitions.push({id,zh,en,mode,fields,grade,...extra,example:{id:'Q1',unit:'U1',type:id,...sample}});
  }
  register('true_false','判断题','True / false','boolean',{answer:{type:'boolean'}},
    (q, resp) => ({ok:resp === q.answer,ua:resp ? 'T' : 'F',picks:[resp ? 'T' : 'F']}),
    {question:'$1 + 1 = 2$',answer:true});
  register('single_choice','单选题','Single choice','single',{options,answer:label},choice,
    {question:'$1 + 1 = ?$',options:digits,answer:'A'});
  register('multiple_choice','多选题','Multiple choice','multiple',simple,choice,
    {question:'$x < 3$',options:digits,answer:['A','B']});
  register('fill_blank','填空题','Fill in','blanks',numericFields,blanks,
    {question:'$1/2 = $ ____',answer:['0.5']},{markers:true});
  register('numeric','计算题','Calculation','blanks',numericFields,blanks,
    {question:'$10/3 = ?$',answer:['10/3'],tolerance:{absolute:0.005}},{numeric:true});
  register('short_answer','简答题','Short answer','text',textFields,written,
    {question:'什么是质数？',answer:['大于 1 且只有 1 和自身两个正因数的整数。']});
  register('essay','论述题','Essay','text',textFields,written,
    {question:'试说明样本量对估计精度的影响。',answer:['独立同分布且方差有限时，样本均值的标准误随样本量的平方根成反比。'],rubric:'说明假设，写出关系并解释。'});
  register('partial_choice','不定项选择题','Partial credit','multiple',{...simple,partialCredit:{type:'number',minimum:0,exclusiveMaximum:1}},partial,
    {question:'$x > 1$',options:digits,answer:['A','C'],partialCredit:0.5},{gradePartial:true});
  register('ordering','排序题','Ordering','ordering',simple,sequence,
    {question:'从小到大排序',options:digits,answer:['B','A','C']});
  register('matching','匹配题','Matching','matching',{options,prompts:array(string()),answer:array(label)},sequence,
    {question:'选出对应的计算结果',prompts:['$1+2$','$1+1$'],options:digits,answer:['C','A']});
  register('compound','材料分析题','Multi-part','compound',{...numericFields,prompts:array(string())},compound,
    {question:'$x=3$，$y=2$',prompts:['$x+y$','$x-y$'],answer:['5','1']});

  const registry = new Map(definitions.map(d => [d.id, d]));
  const get = id => registry.get(id);
  const ids = Object.freeze([...registry.keys()]);
  const fields = new Set(definitions.flatMap(d => Object.keys(d.fields)));
  const textOK = value => typeof value === 'string' && value.trim() && [...value].length <= 16000 &&
    value.replace(/\\\$/g,'').split('$').length % 2 === 1;
  const keyOK = s => typeof s === 'string' && s.trim() && [...s].length <= 100 && !(s in Object.prototype);
  const list = (a, max = 100) => Array.isArray(a) && a.length > 0 && a.length <= max;
  function validMargin(t) {
    return t && typeof t === 'object' && !Array.isArray(t) && Object.keys(t).length > 0 &&
      Object.keys(t).every(k => ['absolute','relative'].includes(k) && Number.isFinite(t[k]) && t[k] >= 0);
  }
  // Additional semantic rules: JSON Schema alone cannot compare a label with
  // the options of the same question or count blanks in a string.
  function check(q) {
    const d = get(q?.type);
    if (!d) return tr('题型不受支持', 'Unsupported question type');
    if (!textOK(q.question)) return tr('题干无效，检查长度及 $ 是否成对', 'Check the question length and paired $ delimiters');
    for (const name of ['topic','explanation','rubric']) {
      if (q[name] !== undefined && !textOK(q[name])) return name + tr(' 无效，检查长度及 $ 是否成对', ' is invalid. Check its length and paired $ delimiters');
    }
    for (const k of fields) {
      if (q[k] !== undefined && !Object.hasOwn(d.fields,k)) return q.type + tr(' 不适用字段 ', ' does not support field ') + k;
    }
    const a = q.answer;
    if (d.fields.prompts && (!list(q.prompts) || !q.prompts.every(textOK) || q.prompts.length !== a?.length))
      return tr('子题数量与答案不符', 'Prompt and answer counts differ');
    if (d.mode === 'boolean') return typeof a === 'boolean' ? '' : tr('判断题答案必须是 true 或 false', 'A true/false answer must be true or false');
    if (d.fields.options) {
      if (!list(q.options,50) || q.options.length < 2) return tr('选项数量应为 2–50', 'Provide 2–50 options');
      const names = new Set();
      for (const o of q.options) {
        if (!keyOK(o?.label) || o.label !== o.label.trim() || o.label.includes('|') || names.has(o.label) || !textOK(o.text))
          return tr('选项格式错误或标签重复', 'Invalid options or duplicate labels');
        names.add(o.label);
      }
      if (d.mode === 'single') return names.has(a) ? '' : tr('答案必须对应选项标签', 'The answer must match an option label');
      if (!list(a,d.mode === 'matching' ? 100 : 50) || !a.every(x => names.has(x)) ||
          (d.mode !== 'matching' && new Set(a).size !== a.length)) return tr('答案必须对应选项标签且不可重复', 'Use distinct option labels for the answer');
      if (d.mode === 'ordering' && a.length !== names.size) return tr('排序答案必须包含全部选项', 'Include every option in the ordering');
      if (q.partialCredit !== undefined && !(Number.isFinite(q.partialCredit) && q.partialCredit >= 0 && q.partialCredit < 1))
        return tr('部分分应大于等于 0 且小于 1', 'Partial credit must be at least 0 and less than 1');
      return '';
    }
    if (!list(a,d.mode === 'text' ? 1 : 100) || !a.every(textOK)) return tr('参考答案应为非空字符串数组', 'Provide a nonempty array of answer strings');
    const markers = (q.question.match(/_{4,}/g) || []).length;
    if ((d.markers || (d.numeric && markers)) && markers !== a.length) return tr('空数与答案不符', 'Blank and answer counts differ');
    if (d.numeric && a.some(ref => !number(normal(ref)))) return tr('计算题需要数值或分数答案', 'Use a number or fraction for numeric answers');
    if (q.accept !== undefined && (!Array.isArray(q.accept) || q.accept.length !== a.length ||
        !q.accept.every(v => Array.isArray(v) && v.length <= 100 && v.every(textOK)))) return tr('备选答案格式错误', 'Invalid alternative answers');
    const t = q.tolerance;
    if (t !== undefined && !(Array.isArray(t) ? t.length === a.length && t.every(v => v === null || validMargin(v)) : validMargin(t)))
      return tr('容差须为非负数，分空设置时须与答案数量一致', 'Use nonnegative tolerances, one per answer if specified separately');
    return '';
  }

  function answerText(q) {
    const mode = get(q.type).mode;
    if (mode === 'boolean') return q.answer ? 'T' : 'F';
    if (mode === 'single') return q.answer;
    return q.answer.join(mode === 'multiple' ? ', ' : ' ; ');
  }
  const types = {ids,get,check,answerText,matches,isNumeric:s=>!!number(normal(s)),grade:(q,resp) => get(q.type).grade(q,resp)};
  if (typeof module !== 'undefined' && module.exports) module.exports = types;
  else (root.QL = root.QL || {}).types = types;
})(globalThis);
