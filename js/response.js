/* Written, multi-part and sequence responses share the same draft array as fill-ins. */
(function (root) {
  'use strict';
  const QL = root.QL, h = QL.esc, rich = QL.rich, t = QL.t;
  const tr = (zh,en) => QL.lang === 'zh' ? zh : en;
  function rules(q, i) {
    const margin = Array.isArray(q.tolerance) ? q.tolerance[i] : q.tolerance;
    if (!margin) return '';
    const text = [];
    if (margin.absolute != null) text.push(tr('绝对误差','Absolute error') + ' ≤ ' + margin.absolute);
    if (margin.relative != null) text.push(tr('相对误差','Relative error') + ' ≤ ' + margin.relative);
    return '<small class="answer-rule">' + h(text.join(tr(' 或 ', ' or '))) + '</small>';
  }
  const optionText = (q, label) => {
    const text = q.options?.find(o => o.label === label)?.text;
    return text ? h(label) + ' · ' + rich(text) : rich(label);
  };
  function order(q, picks) {
    return '<p class="hint">' + tr('按顺序点选，再点一次可移除。','Select in order. Select again to remove.') +
      '</p><div class="opts">' + q.options.map(o => {
        const index = picks.indexOf(o.label);
        return '<button type="button" class="opt' + (index >= 0 ? ' is-sel' : '') +
          '" data-act="pick" aria-pressed="' + (index >= 0) + '" data-arg="' + h(o.label) +
          '"><span class="opt__label">' + h(o.label) + '</span><span class="rich">' + rich(o.text) +
          '</span><strong class="opt__mark">' + (index >= 0 ? index + 1 : '') + '</strong></button>';
      }).join('') + '</div><p class="answer-order" aria-live="polite">' +
      tr('当前顺序','Your order') + '　' + (h(picks.join(' → ')) || '—') + '</p>';
  }

  function input(q, mode, i, value) {
    const attr = ' id="blank-' + i + '" data-blank="' + i + '"';
    if (mode === 'text') {
      return '<textarea rows="6" maxlength="16000"' + attr + ' placeholder="' +
        tr('写下你的答案，提交后对照参考答案自评。','Write your response, then submit to compare and self-assess.') +
        '">' + h(value) + '</textarea>';
    }
    if (mode === 'matching') {
      return '<select' + attr + '><option value="">' + tr('选择对应项','Choose a match') + '</option>' +
        q.options.map(o => '<option value="' + h(o.label) + '"' + (value === o.label ? ' selected' : '') + '>' +
          h(o.label) + (rich(o.text) === h(o.text) ? ' · ' + h(o.text) : '') + '</option>').join('') + '</select>';
    }
    return '<input type="text"' + attr + ' autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="16000" value="' +
      h(value) + '" placeholder="' + t('quiz.blankHint', {n:i + 1}) + '">' + rules(q,i);
  }

  // Only free responses accept Markdown. Keep exact-match inputs literal.
  QL.submittedHTML = function (type, value) {
    return QL.types.get(type)?.mode === 'text' && QL.md ? QL.md(value) : h(value);
  };

  function written(q, st, picks) {
    const mode = QL.types.get(q.type).mode;
    if (mode === 'ordering' && !st) return order(q,picks || []);
    const choices = mode === 'matching' && !st ? '<div class="answer-options rich">' +
      q.options.map(o => '<span>' + optionText(q,o.label) + '</span>').join('') + '</div>' : '';
    return choices + '<div class="fills">' + q.answer.map((ref,i) => {
      const n = '<span class="fill__n">' + (i + 1) + '</span>';
      const prompt = q.prompts ? '<span class="answer-prompt rich">' + rich(q.prompts[i]) + '</span>' : '';
      if (!st) return '<label class="fill">' + n + '<span>' + prompt + input(q,mode,i,picks?.[i] || '') + '</span></label>';
      const mark = st.parts && st.ok !== null && mode !== 'blanks' ? (st.parts[i] ? '✓ ' : '✗ ') : '';
      const yours = st.inputs ? '<div class="fill__yours rich">' + t('quiz.yours') + QL.submittedHTML(q.type, st.inputs[i] || '—') + '</div>' : '';
      return '<div class="fill">' + n + '<div>' + prompt + '<div class="fill__ref"><span class="eyebrow">' +
        mark + t('quiz.ref') + '</span><span class="rich">' + optionText(q,ref) + '</span></div>' + yours + '</div></div>';
    }).join('') + '</div>' + (st && q.rubric ? '<div class="explain"><span class="eyebrow">' +
      tr('评分要点','Rubric') + '</span><div class="rich">' + rich(q.rubric) + '</div></div>' : '');
  }
  QL.responseHTML = function (q, st, picks, freq, optionsHTML) {
    const def = QL.types.get(q.type);
    if (['boolean','single','multiple'].includes(def.mode)) {
      const hint = def.gradePartial && !st && !freq ? '<p class="hint">' +
        tr('少选得部分分，错选不得分。','Partial credit for a subset. Incorrect selections earn zero.') + '</p>' : '';
      return hint + optionsHTML(q,st,picks,freq);
    }
    return written(q, freq ? {inputs:null} : st, picks);
  };
})(globalThis);
