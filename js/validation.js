/* Shared by the account service and the local file preview. Never execute uploaded TeX. */
(function (root) {
  'use strict';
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
        throw Error('通用题库请留空学校和学期');
      if (year!==undefined && (!Number.isInteger(year) || year<1000 || year>9999))
        throw Error('考试年份应为四位整数');
      return year===undefined ? {scope} : {scope,year};
    }
    if (scope!==undefined && scope!=='school') throw Error('题库范围应为 school 或 general');
    if (year!==undefined) throw Error('仅通用题库可设置考试年份');
    return scope ? {scope} : {};
  }
  // Required on writes. Older banks remain readable, even before their first classified revision.
  function offering(course) {
    if (!object(course) || !text(course.title, 160)) throw Error('请填写课程名称，最多 160 字');
    const fields=scopeFields(course);
    if (fields.scope==='general') return {...fields,school:'',title:course.title};
    if (!text(course.institution, 300)) throw Error('请填写开课学校或选择通用题库');
    if (!validTerm(course.term)) throw Error('请填写开设学期，例如 2026-spring');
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
      if (typeof raw[name] !== 'string' || [...raw[name]].length > n) throw Error(name + ' · 字段无效或过长');
      out[name] = raw[name];
    }
    return out;
  }

  // Construct a safe public projection even when an uploaded file contains hidden metadata.
  function publishable(raw, confirmedSchool = '') {
    if (!object(raw) || raw.schema !== 'quiz-ledger/bank@1') throw Error('请使用 quiz-ledger/bank@1 题库模板');
    if (!safeKey(raw.id) || !/^[a-z0-9][a-z0-9-]*$/.test(raw.id)) throw Error('题库 id 无效');
    if (!object(raw.course) || !text(raw.course.code, 40) || !text(raw.course.title, 160)) throw Error('请检查 course.code 和 course.title');
    if (!list(raw.units, 500) || !list(raw.questions, 3000)) throw Error('需 1–500 个章节、1–3000 道题');
    const units = new Set(), questions = new Set(), figures = new Map();
    const clean = {schema: raw.schema, id: raw.id, course: fields(raw.course, ['code','title'])};
    Object.assign(clean.course,scopeFields(raw.course));
    if (clean.course.scope!=='general') {
      if (validTerm(raw.course.term)) clean.course.term = raw.course.term;
      // Never copy a private institution or an account's school into a public bank by default.
      if (confirmedSchool) clean.course.institution = confirmedSchool;
    }
    clean.units = raw.units.map((u, index) => {
      if (!object(u) || !id(u.id) || units.has(u.id) || !text(u.title, 300)) throw Error('章节 ' + (index + 1) + ' · ID 重复或格式不正确');
      units.add(u.id);
      return fields(u, ['id','title','group'], 300);
    });
    clean.questions = raw.questions.map((q, index) => {
      function fail(reason) { throw Error('第 ' + (index + 1) + ' 题' + (id(q?.id) ? ' [' + q.id + ']' : '') + ' · ' + reason); }
      if (!object(q) || !id(q.id) || questions.has(q.id)) fail('ID 重复或格式不正确');
      questions.add(q.id);
      if (!units.has(q.unit) || !text(q.question)) fail('章节不存在或题干无效');
      const out = fields(q, ['id','unit','type','question','section','topic','explanation']);
      if (q.difficulty !== undefined) {
        if (![1,2,3].includes(q.difficulty)) fail('难度应为 1、2 或 3');
        out.difficulty = q.difficulty;
      }
      if (q.tags !== undefined) {
        if (!Array.isArray(q.tags) || q.tags.length > 32 || !unique(q.tags) ||
            !q.tags.every(x => safeKey(x) && x !== ':untagged')) fail('标签无效或重复');
        out.tags = q.tags;
      }
      if (q.figure != null) {
        if (!object(q.figure) || !text(q.figure.latex) || (q.figure.id !== undefined && !id(q.figure.id))) fail('图形无效');
        const key = q.figure.id || q.id;
        if (figures.has(key) && figures.get(key) !== q.figure.latex) fail('同名图形不一致');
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
      throw Error('请使用带名称和有效必填项的题目模板');
    const clean=publishable({schema:'quiz-ledger/bank@1',id:'template',
      course:{scope:'general',code:'T',title:'Template'},
      units:[{id:q.unit,title:q.unit}],questions:[q]});
    return {schema,name:name.trim(),defaults:clean.questions[0],required:[...required]};
  }
  function questionTemplates(items) {
    if (!Array.isArray(items)) throw Error('题目模板列表格式无效');
    const result=items.map(questionTemplate);
    if (!unique(result.map(t=>t.name))) throw Error('题目模板名称不能重复');
    const json=JSON.stringify(result);
    if (json.length>templateLimit/3 && new TextEncoder().encode(json).length>templateLimit)
      throw Error('题目模板总大小超过 8 MiB，请先导出并删除部分模板');
    return result;
  }
  // Shared with the native input pattern. Count Unicode code points, and
  // only apply this rule when setting a password, never when verifying one.
  const passwordPattern = '(?=.*[A-Za-z])(?=.*[0-9]).{8,20}';
  const newPassword = new RegExp('^' + passwordPattern + '$', 'u');
  const validNewPassword = value => typeof value === 'string' && newPassword.test(value);
  const avatarGroups = Object.freeze({
    animals:Object.freeze(['fox','cat','bear','rabbit','penguin','owl','panda','dog']),
    nature:Object.freeze(['sunflower','sprout','cactus','mushroom','peach','cherry','whale','bee']),
    space:Object.freeze(['planet','rocket','astronaut','comet','moon','robot','ufo','sun']),
    hobbies:Object.freeze(['book','camera','headphones','gamepad','paint','coffee','piano','ball'])
  });
  const avatars = Object.freeze(Object.values(avatarGroups).flat());
  const avatarColors = Object.freeze(['auto','rose','peach','gold','lime','mint','ice','blue','lilac','grape','sand','slate']);
  const validation = {limit, publishable, offering, sameOffering, validTerm, withCatalogTerm,
    templateLimit, questionTemplate, questionTemplates,
    avatarGroups, avatars, avatarColors, defaultAvatar:avatars[0], defaultAvatarColor:avatarColors[0], passwordPattern, validNewPassword};
  if (typeof module !== 'undefined' && module.exports) module.exports = validation;
  else (root.QL = root.QL || {}).validation = validation;
})(globalThis);
