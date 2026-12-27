/* Shared by the account service and the local file preview. Never execute uploaded TeX. */
(function (root) {
  'use strict';
  const tr = (zh, en) => root.QL?.lang === 'en' ? en : zh;
  const types = typeof module !== "undefined" && module.exports ? require("./types.js") : root.QL.types;
  const limit = 2 * 1024 * 1024;
  const object = v => v && typeof v === 'object' && !Array.isArray(v);
  const text = (v, n = 16000) => typeof v === 'string' && v.trim() && [...v].length <= n;
  const safeKey = v => text(v, 100) && !(v in Object.prototype);
  const id = v => safeKey(v) && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v);
  const unique = a => new Set(a).size === a.length;
  const validTerm = value => typeof value === 'string' && /^[1-9][0-9]{3}-(spring|summer|autumn|winter|s[123])$/.test(value);
  // Quizzz stores the term in its catalog. Only recover it from a known exact match.
  function withCatalogTerm(raw, entries) {
    const course = raw?.course;
    if (!object(course) || course.scope==='general' || Object.hasOwn(course,'term')) return raw;
    const match = entries.find(c => !c.remote && c.scope!=='general' && c.bank && c.id === raw.id &&
      c.school === course.institution && c.code === course.code && c.title === course.title);
    return validTerm(match?.term) ? {...raw,course:{...course,term:match.term}} : raw;
  }
  // Only an explicit general bank can omit both institution and term on write.
  function scopeFields(course) {
    const {scope,year,institution,term}=course;
    if (scope==='general') {
      if ((institution!==undefined && institution!=='') || (term!==undefined && term!==''))
        throw Error(tr('通用题库请留空学校和学期', 'Leave school and term blank for a general bank'));
      if (year!==undefined && (!Number.isInteger(year) || year<1000 || year>9999))
        throw Error(tr('考试年份应为四位整数', 'Enter a four-digit exam year'));
      return year===undefined ? {scope} : {scope,year};
    }
    if (scope!==undefined && scope!=='school') throw Error(tr('题库范围应为 school 或 general', 'Bank scope must be school or general'));
    if (year!==undefined) throw Error(tr('仅通用题库可设置考试年份', 'Only general banks can specify an exam year'));
    return scope ? {scope} : {};
  }
  // Required on writes. Older banks remain readable, even before their first classified revision.
  function offering(course) {
    if (!object(course) || !text(course.title, 160)) throw Error(tr('请填写课程名称，最多 160 字', 'Enter a course title of up to 160 characters'));
    const fields=scopeFields(course);
    if (fields.scope==='general') return {...fields,school:'',title:course.title};
    if (!text(course.institution, 300)) throw Error(tr('请填写开课学校或选择通用题库', 'Enter the institution or select a general bank'));
    if (!validTerm(course.term)) throw Error(tr('请填写开设学期，例如 2026-spring', 'Enter a term such as 2026-spring'));
    return {school:course.institution, title:course.title, term:course.term};
  }
  function sameOffering(a,b) {
    if (a.title!==b.title) return false;
    if (a.scope==='general' || b.scope==='general') return a.scope===b.scope && a.year===b.year;
    return a.school===b.school && a.term===b.term;
  }
  const list = (a, n) => Array.isArray(a) && a.length > 0 && a.length <= n;
  function fields(raw, names, n = 16000) {
    const out = {};
    for (const name of names) {
      if (!Object.hasOwn(raw, name)) continue;
      if (typeof raw[name] !== 'string' || [...raw[name]].length > n) throw Error(name + tr(' · 字段无效或过长', ' · Invalid or oversized field'));
      out[name] = raw[name];
    }
    return out;
  }

  // Task 12: budgets for formulas in uploaded text. KaTeX already runs with
  // trust off; these limits keep a single field from stalling a phone and
  // refuse macros that only make sense in a trusted TeX build.
  const BUDGET = {segments: 200, segment: 4000, depth: 40, macros: 2000};
  const FORBIDDEN = /\\(?:href|url|includegraphics|html[A-Z][A-Za-z]*|input|include|write\d*|def|gdef|edef|xdef|let|newcommand|renewcommand|providecommand|csname|catcode|immediate|openout|special)(?![A-Za-z])/;
  function complexity(value) {
    if (typeof value !== 'string') return '';
    const forbidden = value.match(FORBIDDEN);
    if (forbidden) return tr('不支持的公式命令 ', 'Unsupported math command ') + forbidden[0];
    const segments = value.match(/\$\$[\s\S]*?\$\$|\$[^$]*\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]/g) || [];
    if (segments.length > BUDGET.segments) return tr('公式过多（最多 ', 'Too many formulas (limit ') + BUDGET.segments + tr(' 段）', ')');
    if (segments.some(x => x.length > BUDGET.segment)) return tr('单段公式过长（最多 ', 'Formula too long (limit ') + BUDGET.segment + tr(' 字符）', ' characters)');
    let depth = 0, deepest = 0;
    for (const ch of value) { if (ch === '{') deepest = Math.max(deepest, ++depth); else if (ch === '}') depth--; }
    if (deepest > BUDGET.depth) return tr('公式嵌套过深', 'Formula nesting is too deep');
    if ((value.match(/\\[A-Za-z]+/g) || []).length > BUDGET.macros) return tr('公式命令过多', 'Too many math commands');
    return '';
  }

  // Construct a safe public projection even when an uploaded file contains hidden metadata.
  function publishable(raw, confirmedSchool = '') {
    if (!object(raw) || raw.schema !== 'quiz-ledger/bank@1') throw Error(tr('请使用 quiz-ledger/bank@1 题库模板', 'Use the quiz-ledger/bank@1 template'));
    if (!safeKey(raw.id) || !/^[a-z0-9][a-z0-9-]*$/.test(raw.id)) throw Error(tr('题库 id 无效', 'Invalid bank ID'));
    if (!object(raw.course) || !text(raw.course.code, 40) || !text(raw.course.title, 160)) throw Error(tr('请检查 course.code 和 course.title', 'Check course.code and course.title'));
    if (!list(raw.units, 500) || !list(raw.questions, 3000)) throw Error(tr('需 1–500 个章节、1–3000 道题', 'Include 1–500 units and 1–3000 questions'));
    const units = new Set(), questions = new Set(), figures = new Map();
    const clean = {schema: raw.schema, id: raw.id, course: fields(raw.course, ['code','title'])};
    Object.assign(clean.course,scopeFields(raw.course));
    if (clean.course.scope!=='general') {
      if (validTerm(raw.course.term)) clean.course.term = raw.course.term;
      // Never copy a private institution or an account's school into a public bank by default.
      if (confirmedSchool) clean.course.institution = confirmedSchool;
    }
    clean.units = raw.units.map((u, index) => {
      if (!object(u) || !id(u.id) || units.has(u.id) || !text(u.title, 300)) throw Error(tr('章节 ', 'Unit ') + (index + 1) + tr(' · ID 重复或格式不正确', ' · Duplicate or invalid ID'));
      units.add(u.id);
      return fields(u, ['id','title','group'], 300);
    });
    clean.questions = raw.questions.map((q, index) => {
      function fail(reason) { throw Error(tr('第 ', 'Question ') + (index + 1) + tr(' 题', '') + (id(q?.id) ? ' [' + q.id + ']' : '') + ' · ' + reason); }
      if (!object(q) || !id(q.id) || questions.has(q.id)) fail(tr('ID 重复或格式不正确', 'Duplicate or invalid ID'));
      questions.add(q.id);
      if (!units.has(q.unit) || !text(q.question)) fail(tr('章节不存在或题干无效', 'Unknown unit or invalid question text'));
      const out = fields(q, ['id','unit','type','question','section','topic','explanation']);
      if (q.difficulty !== undefined) {
        if (![1,2,3].includes(q.difficulty)) fail(tr('难度应为 1、2 或 3', 'Difficulty must be 1, 2 or 3'));
        out.difficulty = q.difficulty;
      }
      if (q.tags !== undefined) {
        if (!Array.isArray(q.tags) || q.tags.length > 32 || !unique(q.tags) ||
            !q.tags.every(x => safeKey(x) && x !== ':untagged')) fail(tr('标签无效或重复', 'Invalid or duplicate tags'));
        out.tags = q.tags;
      }
      if (q.figure != null) {
        if (!object(q.figure) || !text(q.figure.latex) || (q.figure.id !== undefined && !id(q.figure.id))) fail(tr('图形无效', 'Invalid figure'));
        const key = q.figure.id || q.id;
        if (figures.has(key) && figures.get(key) !== q.figure.latex) fail(tr('同名图形不一致', 'Conflicting figures with the same ID'));
        figures.set(key,q.figure.latex);
        out.figure = fields(q.figure, ['id','latex','caption']);
      }
      const issue = types.check(q);
      if (issue) fail(issue);
      // Only registered, checked fields may be copied to the public bank.
      for (const key of Object.keys(types.get(q.type).fields)) {
        if (Object.hasOwn(q,key)) out[key] = key === 'options'
          ? q.options.map(o => fields(o, ['label','text'])) : q[key];
      }
      // Report the first over-budget field with its question number and name.
      const texts = [['question', q.question], ['explanation', q.explanation], ['figure.latex', q.figure && q.figure.latex],
        ['rubric', q.rubric], ['topic', q.topic], ['figure.caption', q.figure?.caption],
        ...(q.prompts || []).map((v, i) => ['prompts[' + i + ']', v]),
        ...(Array.isArray(q.answer) ? q.answer.map((v, i) => ['answer[' + i + ']', v]) : []),
        ...(q.accept || []).flatMap((refs,i) => refs.map((v,j) => ['accept[' + i + '][' + j + ']', v])),
        ...(Array.isArray(q.options) ? q.options.map((o, i) => ['options[' + i + '].text', o && o.text]) : [])];
      for (const [name, value] of texts) {
        const problem = complexity(value);
        if (problem) fail(name + ' · ' + problem);
      }
      return out;
    });
    return clean;
  }
  // Template defaults must be usable as a question. Extra required fields
  // can still be blank until the editor adds a specific question to a bank.
  const templateLimit = 8 * 1024 * 1024;
  const templateFields = ['topic','section','difficulty','tags','explanation'];
  function questionTemplate(item) {
    const {schema,name,defaults:q,required}=item || {};
    if (schema!=='quiz-ledger/template@1' || !text(name,100) || !object(q) ||
        !Array.isArray(required) || !unique(required) || !required.every(k=>templateFields.includes(k)))
      throw Error(tr('请使用带名称和有效必填项的题目模板', 'Include a template name and all required fields'));
    const clean=publishable({schema:'quiz-ledger/bank@1',id:'template',
      course:{scope:'general',code:'T',title:'Template'},
      units:[{id:q.unit,title:q.unit}],questions:[q]});
    return {schema,name:name.trim(),defaults:clean.questions[0],required:[...required]};
  }
  function questionTemplates(items) {
    if (!Array.isArray(items)) throw Error(tr('题目模板列表格式无效', 'Invalid template list'));
    const result=items.map(questionTemplate);
    if (!unique(result.map(t=>t.name))) throw Error(tr('题目模板名称不能重复', 'Template names must be unique'));
    const json=JSON.stringify(result);
    if (json.length>templateLimit/3 && new TextEncoder().encode(json).length>templateLimit)
      throw Error(tr('题目模板总大小超过 8 MiB，请先导出并删除部分模板', 'Templates exceed 8 MiB. Export and remove some templates first.'));
    return result;
  }
  // Shared with the native input pattern. Count Unicode code points, and
  // only apply this rule when setting a password, never when verifying one.
  const passwordPattern = '(?=.*[A-Za-z])(?=.*[0-9]).{8,128}';
  const newPassword = new RegExp('^' + passwordPattern + '$', 'u');
  const validNewPassword = value => typeof value === 'string' && newPassword.test(value);
  const defaultAvatar = Object.freeze({id:0,bg:12,rim:4,tone:0});
  const avatarFavoriteLimit = 512;
  const avatarSizes = {id:90,bg:18,rim:12,tone:12};
  function validAvatar(value) {
    if (!object(value) || Object.keys(value).length !== 4) return false;
    return Object.keys(avatarSizes).every(key => Object.hasOwn(value,key) &&
      Number.isInteger(value[key]) && value[key] >= 0 && value[key] < avatarSizes[key]);
  }
  function validAvatarFavorites(items) {
    if (!Array.isArray(items) || items.length > avatarFavoriteLimit) return false;
    const seen = new Set();
    for (const item of items) {
      if (!validAvatar(item)) return false;
      const key = [item.id,item.bg,item.rim,item.tone].join(',');
      if (seen.has(key)) return false;
      seen.add(key);
    }
    return true;
  }

  function validExamDesk(desk) {
    if (!object(desk) || JSON.stringify(desk).length > 256 * 1024) return false;
    const question = k => typeof k === 'string' && k.length <= 220 && /^[a-z0-9-]+:[\w.-]+$/.test(k);
    return Object.entries(desk).every(([k,v]) => {
      if (/^(fav|know):/.test(k)) return question(k.slice(k.indexOf(':')+1)) && v === true;
      if (!object(v) || typeof v.course!=='string' ||
          !/^(?:real|ode|pde|adsa|oor|smi|mao|xi|bank-[a-z0-9][a-z0-9-]{0,99})$/.test(v.course) ||
          !(k === 'cart:'+v.course || /^set:[a-z0-9-]{1,64}$/.test(k))) return false;
      if (!Object.keys(v).every(x=>['course','title','items','year','source'].includes(x)) ||
          !text(v.title,100) || !Array.isArray(v.items) || v.items.length > 200) return false;
      if (v.year !== undefined && !(Number.isInteger(v.year) && v.year >= 1900 && v.year <= 2100 && text(v.source,160))) return false;
      if (v.source !== undefined && v.year === undefined) return false;
      return v.items.every(x=>object(x) && Object.keys(x).length===3 && question(x.key) &&
        text(x.section,120) && Number.isInteger(x.points) && x.points>0 && x.points<=1000) &&
        new Set(v.items.map(x=>x.key)).size===v.items.length;
    });
  }

  // Practice data as stored and synced (full writes, backups and imports share one rule).
  // Returns '' when valid, otherwise the first problem as "field · key".
  function practiceProblem(data) {
    const ids = types.ids, record = object;
    const strings = v => Array.isArray(v) && v.every(x => typeof x === 'string');
    const key = k => typeof k === 'string' && /^[a-z0-9-]+:[\w.-]+$/.test(k);
    const count = n => Number.isSafeInteger(n) && n >= 0;
    if (!record(data)) return 'data';
    if ('examDesk' in data && !validExamDesk(data.examDesk)) return 'examDesk';
    for (const field of ['stats', 'notes', 'daily']) if (!record(data[field])) return field;
    if (!Array.isArray(data.history)) return 'history';
    if (data.history.length > 5000) return 'history · length';
    for (const [k, s] of Object.entries(data.stats)) {
      if (!key(k) || !record(s) || !count(s.a) || !count(s.c) || s.c > s.a || !record(s.oc) || !Object.values(s.oc).every(count)) return 'stats · ' + k;
    }
    for (const [k, n] of Object.entries(data.notes)) if (!key(k) || typeof n !== 'string') return 'notes · ' + k;
    for (const [i, e] of data.history.entries()) {
      if (!record(e) || !key(e.k) || e.k !== e.c + ':' + e.id || !ids.includes(e.ty) || !count(e.t) ||
          (e.score !== undefined && !(Number.isFinite(e.score) && e.score > 0 && e.score < 1 && e.ok === false)) ||
          typeof e.ok !== 'boolean' || typeof e.ua !== 'string' || typeof e.ca !== 'string') return 'history · ' + (i + 1);
    }
    for (const [date, banks] of Object.entries(data.daily)) {
      if (!/^\d{4}-\d\d-\d\d$/.test(date) || !record(banks)) return 'daily · ' + date;
      for (const [id, byType] of Object.entries(banks)) {
        if (!/^[a-z0-9-]+$/.test(id) || !record(byType)) return 'daily · ' + date;
        for (const [type, pair] of Object.entries(byType)) {
          if (!ids.includes(type) || !Array.isArray(pair) || pair.length !== 2 || !pair.every(count)) return 'daily · ' + date;
        }
      }
    }
    if (data.rankPending !== undefined) {
      // Unconfirmed ranking answers (js/rankings.js). Small and bounded; the server grades them.
      const rp = data.rankPending;
      if (!Array.isArray(rp) || rp.length > 100 || JSON.stringify(rp).length > 160 * 1024 || !rp.every(x => record(x) &&
          typeof x.n === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(x.n) && (x.id === null || x.id === undefined || /^rr-[a-f0-9-]{36}$/.test(x.id)) &&
          (x.pv === undefined || x.pv === null || count(x.pv)) && (x.s === undefined || x.s === null || count(x.s)) &&
          (x.r === undefined || x.r === null || (typeof x.r === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(x.r))) && record(x.q) && Object.keys(x.q).every(key) &&
          (x.it === undefined || (Array.isArray(x.it) && x.it.length > 0 && x.it.length <= 5000 && x.it.every(key) && new Set(x.it).size === x.it.length)) &&
          (x.fp === undefined || (record(x.fp) && Object.values(x.fp).every(v => typeof v === 'string'))) &&
          (x.res === undefined || record(x.res)))) return 'rankPending';
    }
    if (data.unscored !== undefined && !(Array.isArray(data.unscored) && data.unscored.length <= 200 && data.unscored.every(e => record(e) &&
        count(e.t) && key(e.k) && typeof e.ua === 'string' && e.ua.length <= 4000))) return 'unscored';
    if (data.rankAck !== undefined && !(Array.isArray(data.rankAck) && data.rankAck.length <= 500 &&
        data.rankAck.every(a => typeof a === 'string' && /^[A-Za-z0-9_-]{8,64} \S{3,200}$/.test(a)))) return 'rankAck';
    if (data.rankAcked !== undefined && !(Array.isArray(data.rankAcked) && data.rankAcked.length <= 500 &&
        data.rankAcked.every(a => typeof a === 'string' && /^[A-Za-z0-9_-]{8,64} \S{3,200}$/.test(a)))) return 'rankAcked';
    if (data.rankDone !== undefined && !(Array.isArray(data.rankDone) && data.rankDone.length <= 50 &&
        data.rankDone.every(n => typeof n === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(n)))) return 'rankDone';
    const r = data.round;
    if (r === null) return '';
    if (!record(r) || !strings(r.items) || !record(r.answers)) return 'round';
    if (r.reviewing !== undefined && typeof r.reviewing !== 'boolean') return 'round';
    if (r.rid !== undefined && !(typeof r.rid === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(r.rid))) return 'round';
    if (r.drafts !== undefined) {
      const items = new Set(r.items);
      if (!record(r.drafts) || !Object.entries(r.drafts).every(([k, values]) =>
        items.has(k) && !Object.hasOwn(r.answers, k) && strings(values) && values.some(v => v.trim()))) return 'round · drafts';
    }
    const ok = r.v === 1 && r.items.every(key) && strings(r.courses) &&
      r.courses.every(id => /^[a-z0-9-]+$/.test(id)) && count(r.index) && r.index < r.items.length &&
      Object.entries(r.answers).every(([k, a]) => key(k) && record(a) && strings(a.picks) &&
        (a.score === undefined || a.score === null || (Number.isFinite(a.score) && a.score >= 0 && a.score <= 1)) &&
        (a.inputs === undefined || strings(a.inputs)) && [true, false, null].includes(a.ok)) &&
      record(r.ranges) && record(r.pos) && ids.includes(r.tab) && Object.hasOwn(r.ranges, r.tab) &&
      Object.entries(r.ranges).every(([ty, p]) => ids.includes(ty) && Array.isArray(p) && p.length === 2 && p.every(count) && p[0] < p[1] && p[1] <= r.items.length);
    return ok ? '' : 'round';
  }
  const validation = {limit, validExamDesk, practiceProblem, publishable, complexity, BUDGET, offering, sameOffering, templateLimit, questionTemplate, questionTemplates, validTerm, withCatalogTerm,
    defaultAvatar, validAvatar, avatarFavoriteLimit, validAvatarFavorites, passwordPattern, validNewPassword};
  if (typeof module !== 'undefined' && module.exports) module.exports = validation;
  else (root.QL = root.QL || {}).validation = validation;
})(globalThis);
