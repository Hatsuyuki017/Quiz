/* Shared by the account service and the local file preview. Never execute uploaded TeX. */
(function (root) {
  'use strict';
  const limit = 2 * 1024 * 1024;
  const object = v => v && typeof v === 'object' && !Array.isArray(v);
  const text = (v, n = 16000) => typeof v === 'string' && v.trim() && v.length <= n;
  const safeKey = v => text(v, 100) && !(v in Object.prototype);
  const id = v => safeKey(v) && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v);
  const unique = a => new Set(a).size === a.length;
  const validTerm = value => typeof value === 'string' && /^[1-9][0-9]{3}-(spring|summer|autumn|winter|s[123])$/.test(value);
  // Quizzz stores the term in its catalog. Only recover it from a known exact match.
  function withCatalogTerm(raw, entries) {
    const course = raw?.course;
    if (!object(course) || Object.hasOwn(course,'term')) return raw;
    const match = entries.find(c => !c.remote && c.bank && c.id === raw.id &&
      c.school === course.institution && c.code === course.code && c.title === course.title);
    return validTerm(match?.term) ? {...raw,course:{...course,term:match.term}} : raw;
  }
  // Required on writes. Older banks remain readable, even before their first classified revision.
  function offering(course) {
    if (!object(course) || !text(course.institution, 300)) throw Error('请填写开课学校');
    if (!text(course.title, 160)) throw Error('请填写课程名称，最多 160 字');
    if (!validTerm(course.term)) throw Error('请填写开设学期，例如 2026-spring');
    return {school:course.institution, title:course.title, term:course.term};
  }
  const list = (a, n) => Array.isArray(a) && a.length > 0 && a.length <= n;
  function fields(raw, names, n = 16000) {
    const out = {};
    for (const name of names) {
      if (!Object.hasOwn(raw, name)) continue;
      if (typeof raw[name] !== 'string' || raw[name].length > n) throw Error(name + ' · 字段无效或过长');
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
    if (forbidden) return '不支持的公式命令 ' + forbidden[0];
    const segments = value.match(/\$\$[\s\S]*?\$\$|\$[^$]*\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]/g) || [];
    if (segments.length > BUDGET.segments) return '公式过多（最多 ' + BUDGET.segments + ' 段）';
    if (segments.some(x => x.length > BUDGET.segment)) return '单段公式过长（最多 ' + BUDGET.segment + ' 字符）';
    let depth = 0, deepest = 0;
    for (const ch of value) { if (ch === '{') deepest = Math.max(deepest, ++depth); else if (ch === '}') depth--; }
    if (deepest > BUDGET.depth) return '公式嵌套过深';
    if ((value.match(/\\[A-Za-z]+/g) || []).length > BUDGET.macros) return '公式命令过多';
    return '';
  }

  // Construct a safe public projection even when an uploaded file contains hidden metadata.
  function publishable(raw, confirmedSchool = '') {
    if (!object(raw) || raw.schema !== 'quiz-ledger/bank@1') throw Error('请使用 quiz-ledger/bank@1 题库模板');
    if (!safeKey(raw.id) || !/^[a-z0-9][a-z0-9-]*$/.test(raw.id)) throw Error('题库 id 无效');
    if (!object(raw.course) || !text(raw.course.code, 40) || !text(raw.course.title, 160)) throw Error('请检查 course.code 和 course.title');
    if (!list(raw.units, 500) || !list(raw.questions, 3000)) throw Error('需 1–500 个章节、1–3000 道题');
    const units = new Set(), questions = new Set(), figures = new Map();
    const clean = {schema: raw.schema, id: raw.id, course: fields(raw.course, ['code','title'])};
    if (validTerm(raw.course.term)) clean.course.term = raw.course.term;
    // Never copy a private institution or an account's school into a public bank by default.
    if (confirmedSchool) clean.course.institution = confirmedSchool;
    clean.units = raw.units.map((u, index) => {
      if (!object(u) || !id(u.id) || units.has(u.id) || !text(u.title, 300)) throw Error('章节 ' + (index + 1) + ' · ID 重复或格式不正确');
      units.add(u.id);
      return fields(u, ['id','title','group'], 300);
    });
    clean.questions = raw.questions.map((q, index) => {
      function fail(reason) { throw Error('第 ' + (index + 1) + ' 题 · ' + reason); }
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
      const a = q.answer;
      if (q.type === 'true_false') {
        if (typeof a !== 'boolean') fail('判断题答案必须是 true 或 false');
      } else if (q.type === 'fill_blank') {
        if (!list(a, 100) || !a.every(x => text(x)) || a.length !== (q.question.match(/_{4,}/g) || []).length) fail('空数与答案不符');
        if (q.accept !== undefined) {
          if (!Array.isArray(q.accept) || q.accept.length !== a.length ||
              !q.accept.every(arr => Array.isArray(arr) && arr.length <= 100 && arr.every(x => text(x)))) fail('备选答案格式错误');
          out.accept = q.accept;
        }
      } else if (q.type === 'single_choice' || q.type === 'multiple_choice') {
        if (!list(q.options, 50) || q.options.length < 2) fail('选项数量应为 2–50');
        const labels = new Set();
        out.options = q.options.map(o => {
          if (!object(o) || !safeKey(o.label) || o.label.includes('|') || labels.has(o.label) || !text(o.text)) fail('选项格式错误或标签重复');
          labels.add(o.label);
          return fields(o, ['label','text']);
        });
        if (q.type === 'single_choice' ? !labels.has(a) : !list(a, 50) || !unique(a) || !a.every(x => labels.has(x))) fail('答案必须对应选项标签');
      } else fail('题型不受支持');
      out.answer = a;
      // Report the first over-budget field with its question number and name.
      const texts = [['question', q.question], ['explanation', q.explanation], ['figure.latex', q.figure && q.figure.latex],
        ...(Array.isArray(q.options) ? q.options.map((o, i) => ['options[' + i + '].text', o && o.text]) : [])];
      for (const [name, value] of texts) {
        const problem = complexity(value);
        if (problem) fail(name + ' · ' + problem);
      }
      return out;
    });
    return clean;
  }
  // Shared with the native input pattern. Count Unicode code points, and
  // only apply this rule when setting a password, never when verifying one.
  // NIST SP 800-63B: at least 15 characters for a single-factor password,
  // spaces and any characters allowed, no composition rules, common choices refused.
  // Existing shorter passwords still sign in; the account page offers an upgrade.
  const passwordPattern = '.{15,128}';
  const newPassword = new RegExp('^' + passwordPattern + '$', 'u');
  const common = new Set(['123456789012345','1234567890123456','qwertyuiopasdfg','qwertyuiop123456','passwordpassword',
    'password1234567','iloveyou1234567','abcdefghijklmno','abc123abc123abc','111111111111111','aaaaaaaaaaaaaaa',
    'woaini1314woaini','qazwsxedcrfvtgb','1qaz2wsx3edc4rfv','zxcvbnmasdfghjk','asdfghjklqwerty','00000000000000000']);
  const weak = value => {
    const lower = value.toLowerCase(), chars = Array.from(value);
    if (common.has(lower) || new Set(chars).size < 4) return true;
    // Pure ascending or descending digit or letter runs such as 0123456789… or abcdef….
    const codes = chars.map(c => c.codePointAt(0));
    return codes.every((c, i) => !i || c - codes[i - 1] === 1) || codes.every((c, i) => !i || c - codes[i - 1] === -1);
  };
  const validNewPassword = value => typeof value === 'string' && newPassword.test(value) && !weak(value);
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
  const validation = {limit, publishable, complexity, BUDGET, offering, validTerm, withCatalogTerm,
    defaultAvatar, validAvatar, avatarFavoriteLimit, validAvatarFavorites, passwordPattern, validNewPassword};
  if (typeof module !== 'undefined' && module.exports) module.exports = validation;
  else (root.QL = root.QL || {}).validation = validation;
})(globalThis);
