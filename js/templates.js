/* Reusable question defaults. The editor only handles data, never user-provided markup or scripts. */
(function (root) {
  'use strict';
  const QL = root.QL;
  const doc = root.document;
  const schema = 'quiz-ledger/template@1';
  const pref = 'questionTemplates';
  const tr = (zh, en) => QL.lang === 'zh' ? zh : en;
  const meta = {
    topic: ['知识点', 'Topic'], section: ['小节', 'Section'], difficulty: ['难度', 'Difficulty'],
    tags: ['标签', 'Tags'], explanation: ['解析', 'Explanation']
  };
  const label = def => tr(def.zh, def.en);
  const fileLimit = () => QL.validation?.limit || 2 * 1024 * 1024;

  // A template can require metadata without supplying an initial value for it.
  // Enforce those requirements only when creating a question.
  function validated(item) {
    try { return QL.validation.questionTemplate(item); }
    catch (e) {
      if (QL.lang === 'zh') throw e;
      throw Error('Check template name, IDs, answer format and scoring rules. ' + e.message);
    }
  }
  function questionFrom(item) {
    const {defaults, required} = validated(item);
    for (const k of required) {
      if (defaults[k] == null || !String(defaults[k]).trim()) throw Error(tr(...meta[k]) + tr('为必填项', ' is required'));
    }
    return defaults;
  }

  function bank(questions, title, id, year) {
    const course = {scope: 'general', code: id, title};
    if (!title || title.length > 160) throw Error(tr('请填写题库名称，最多 160 字。', 'Enter a title of up to 160 characters.'));
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id) || id in Object.prototype) {
      throw Error(tr('题库 ID 请用小写字母、数字或连字符，最多 40 字。', 'Use up to 40 lowercase letters, digits or hyphens for the bank ID.'));
    }
    if (year) {
      if (!/^[1-9][0-9]{3}$/.test(year)) throw Error(tr('年份应为四位数字。', 'Enter a four-digit year.'));
      course.year = Number(year);
    }
    const units = [...new Set(questions.map(q => q.unit))].map(id => ({id, title: id}));
    const result = {schema: 'quiz-ledger/bank@1', id, course, units, questions};
    try { return QL.validation.publishable(result); }
    catch (e) {
      if (QL.lang === 'zh') throw e;
      throw Error('Check IDs, text, answer format and scoring rules. ' + e.message);
    }
  }

  function download(value, filename) {
    let blob = new Blob([JSON.stringify(value, null, 2)], {type: 'application/json'});
    if (blob.size > fileLimit()) blob = new Blob([JSON.stringify(value)], {type: 'application/json'});
    if (blob.size > fileLimit()) throw Error(tr('文件超过 2 MB，请拆分导出。', 'File exceeds 2 MB. Split it into smaller files.'));
    const a = doc.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    root.setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }

  function node(tag, cls, text) {
    const el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }
  function button(text, action, style = '') {
    const el = node('button', 'btn ' + style, text);
    el.type = 'button';
    el.onclick = action;
    return el;
  }
  function control(name, value, rows = 0) {
    const el = node(rows ? 'textarea' : 'input');
    el.name = name;
    el.autocomplete = 'off';
    if (rows) el.rows = rows;
    else el.type = 'text';
    el.value = value ?? '';
    return el;
  }
  function select(name, choices, current) {
    const el = node('select');
    el.name = name;
    for (const [key, title] of choices) {
      const opt = node('option', '', title);
      opt.value = key;
      if (String(key) === String(current)) opt.selected = true;
      el.append(opt);
    }
    return el;
  }
  function field(title, el, wide = false) {
    const wrapper = node('div', 'tpl-field' + (wide ? ' tpl-wide' : ''));
    const name = node('label', '', title);
    el.id = 'tpl-' + el.name;
    name.setAttribute('for', el.id);
    wrapper.append(name, el);
    return wrapper;
  }
  function note(text) { return node('p', 'tpl-note', text); }

  function open() {
    if (doc.getElementById('templateEditor')) return;
    const types = QL.types.ids.map(id => QL.types.get(id));
    const saved = QL.store.pref(pref, []);
    let custom = [];
    if (Array.isArray(saved)) for (const item of saved) {
      try { custom.push(validated(item)); } catch { /* A malformed backup must not disable the editor. */ }
    }
    const questions = [];
    const dialog = node('dialog', 'sheet tpl-editor');
    dialog.id = 'templateEditor';
    dialog.setAttribute('aria-labelledby', 'tpl-title');
    const header = node('header', 'sheet__head');
    const title = node('h3', 'sheet__title', tr('题目模板', 'Question templates'));
    title.id = 'tpl-title';
    const content = node('div', 'tpl-content');
    const toolbar = node('div', 'tpl-toolbar');
    const layout = node('div', 'tpl-layout');
    const form = node('div', 'tpl-form');
    const side = node('aside', 'tpl-side');
    const preview = node('div', 'tpl-preview');
    const notice = node('p', 'tpl-notice');
    notice.setAttribute('role', 'status');
    const bottom = node('footer', 'sheet__foot');
    const list = node('ol', 'tpl-questions');
    const bankTitle = control('bankTitle', tr('我的练习', 'My practice'));
    const bankID = control('bankId', 'practice-' + Date.now().toString(36));
    const year = control('year', '');
    year.inputMode = 'numeric';
    let active, current, read, dirty = false, pending = false;

    function status(message, bad = false) {
      notice.textContent = message;
      notice.classList.toggle('is-bad', bad);
    }
    function run(fn) {
      try { fn(); } catch (e) { status(e.message, true); }
    }
    function discard() {
      return !dirty || root.confirm(tr('放弃当前未保存的修改？', 'Discard unsaved edits?'));
    }
    function close() {
      if ((pending || dirty) && !root.confirm(tr('关闭会丢失未保存的修改或未下载的题目。仍要关闭吗？',
        'Close and discard unsaved edits or questions you have not downloaded?'))) return;
      dialog.close();
      dialog.remove();
    }
    dialog.oncancel = e => { e.preventDefault(); close(); };
    dialog.onclose = () => dialog.remove();
    header.append(title, button(tr('关闭', 'Close'), close, 'btn--ghost'));
    const file = node('input');
    file.type = 'file';
    file.accept = '.json,application/json';
    file.hidden = true;
    file.onchange = async () => {
      const source = file.files[0];
      file.value = '';
      if (!source) return;
      try {
        if (source.size > fileLimit()) throw Error(tr('模板不能超过 2 MB。', 'Maximum template size is 2 MB.'));
        const data = validated(JSON.parse(await source.text()));
        if (!dialog.isConnected || !discard()) return;
        load('', data);
        dirty = true;
        status(tr('已导入。核对后保存到我的模板。', 'Imported. Review and save to your templates.'));
      } catch (e) {
        status(e instanceof SyntaxError ? tr('JSON 文件格式错误。', 'Invalid JSON file.') : e.message, true);
      }
    };

    function example(def) {
      return {schema, name: tr('我的', 'My ') + label(def), defaults: def.example, required: []};
    }
    function nextID(id) {
      let i = questions.length + 1;
      while (questions.some(q => q.id === id)) id = 'Q' + i++;
      return id;
    }
    function load(key, data) {
      active = key;
      const savedIndex = key.startsWith('saved:') ? Number(key.slice(6)) : -1;
      const template = data || (savedIndex >= 0 ? custom[savedIndex] : example(QL.types.get(key)));
      const choices = types.map(def => [def.id, tr('示例 · ', 'Example · ') + label(def)]);
      custom.forEach((item, i) => choices.push(['saved:' + i, item.name]));
      if (!key) choices.push(['', tr('未保存的模板', 'New template')]);
      const picker = select('source', choices, key);
      picker.setAttribute('aria-label', tr('选择模板', 'Choose template'));
      picker.onchange = () => {
        if (discard()) load(picker.value);
        else picker.value = active;
      };
      const remove = button(tr('删除', 'Delete'), () => run(() => {
        if (!root.confirm(tr('删除此模板及未保存的修改？', 'Delete this template and discard edits?'))) return;
        const next = custom.filter((_, i) => i !== savedIndex);
        QL.store.setPref(pref, next);
        custom = next;
        load(types[0].id);
        status(tr('已删除模板。', 'Template deleted.'));
      }), 'btn--danger');
      remove.disabled = savedIndex < 0;
      toolbar.replaceChildren(picker,
        button(tr('新建', 'New'), () => { if (discard()) load('', example(current)); }),
        button(tr('复制', 'Duplicate'), () => run(() => {
          const copy = read();
          const suffix = tr(' 副本', ' copy');
          copy.name = copy.name.slice(0, 100 - suffix.length) + suffix;
          load('', copy);
          dirty = true;
        })), remove,
        button(tr('导入模板', 'Import template'), () => file.click()),
        button(tr('导出模板', 'Export template'), () => run(() => {
          download(validated(read()), 'question.template.json');
          status(tr('已导出模板。', 'Template exported.'));
        })));
      current = QL.types.get(template.defaults.type);
      edit(template);
      dirty = false;
      showPreview();
    }

    function edit(template) {
      form.replaceChildren();
      const q = template.defaults, mode = current.mode;
      const name = control('name', template.name);
      name.maxLength = 100;
      const type = select('type', types.map(def => [def.id, label(def)]), current.id);
      type.onchange = () => {
        if (!discard()) { type.value = current.id; return; }
        const next = example(QL.types.get(type.value));
        if (active.startsWith('saved:')) next.name = name.value;
        load(active.startsWith('saved:') ? active : '', next);
        dirty = true;
      };
      const id = control('id', nextID(q.id));
      const unit = control('unit', q.unit);
      const question = control('question', q.question, 3);
      form.append(field(tr('模板名称', 'Template name'), name), field(tr('题型', 'Question type'), type),
        field(tr('题号', 'Question ID'), id), field(tr('章节 ID', 'Unit ID'), unit),
        field(tr('题干', 'Question'), question, true));
      const controls = {};
      if (current.fields.prompts) {
        const prompts = control('prompts', q.prompts.join('\n'), 3);
        form.append(field(tr('子题或配对项，每行一项', 'Prompts, one per line'), prompts, true));
        controls.prompts = () => prompts.value.split('\n');
      }
      if (q.options) {
        const rows = node('div', 'tpl-options tpl-wide');
        const add = button(tr('添加选项', 'Add option'), () => {
          option('', '');
          dirty = true;
          showPreview();
        }, 'btn--sm');
        function option(key, value) {
          const line = node('div', 'tpl-option');
          const letter = control('label', key), text = control('text', value, 1);
          letter.setAttribute('aria-label', tr('选项标签', 'Option label'));
          text.setAttribute('aria-label', tr('选项内容', 'Option text'));
          const del = button('×', () => { line.remove(); dirty = true; showPreview(); }, 'btn--sm btn--danger');
          del.setAttribute('aria-label', tr('删除选项', 'Remove option'));
          line.append(letter, text, del);
          rows.append(line);
        }
        rows.append(node('span', '', tr('选项', 'Options')), add);
        q.options.forEach(o => option(o.label, o.text));
        form.append(rows);
        controls.options = () => [...rows.querySelectorAll('.tpl-option')].map(row => ({
          label: row.children[0].value.trim(), text: row.children[1].value
        }));
      }
      const answerList = Array.isArray(q.answer);
      const answer = mode === 'boolean'
        ? select('answer', [['true', tr('正确', 'True')], ['false', tr('错误', 'False')]], q.answer)
        : control('answer', answerList ? q.answer.join('\n') : q.answer, answerList ? 3 : 0);
      const answerLabel = mode === 'text' ? tr('参考答案', 'Model answer')
        : answerList ? (q.options ? tr('答案标签，按顺序每行一个', 'Answer labels in order, one per line') :
          tr('答案，按顺序每行一空', 'Answers in order, one per line'))
        : q.options ? tr('答案标签', 'Correct label') : tr('答案', 'Answer');
      form.append(field(answerLabel, answer, true));
      controls.answer = () => mode === 'boolean' ? answer.value === 'true'
        : mode === 'text' ? [answer.value] : answerList ? answer.value.split('\n') : answer.value.trim();

      const flags = {};
      for (const [key, pair] of Object.entries(meta)) {
        const el = key === 'difficulty' ? select(key, [['', '—'], ['1','1'], ['2','2'], ['3','3']], q[key] || '')
          : control(key, key === 'tags' ? q.tags?.join('\n') : q[key], key === 'explanation' ? 3 : key === 'tags' ? 2 : 0);
        const row = field(tr(...pair), el, key === 'explanation');
        if (key === 'tags') el.placeholder = tr('每行一个标签', 'One tag per line');
        const required = node('label', 'tpl-required');
        const box = node('input');
        box.type = 'checkbox';
        box.name = 'require-' + key;
        box.checked = template.required.includes(key);
        required.append(box, tr('必填', 'Required'));
        flags[key] = box;
        row.append(required);
        form.append(row);
        controls[key] = () => !el.value.trim() ? undefined : key === 'difficulty' ? Number(el.value)
          : key === 'tags' ? el.value.split('\n') : el.value;
      }
      if (q.figure) {
        const latex = control('figure', q.figure.latex, 3);
        form.append(field(tr('已有配图源码（清空以移除）', 'Existing figure source (clear to remove)'), latex, true));
        controls.figure = () => latex.value.trim() ? {...q.figure, latex: latex.value} : undefined;
      }
      if (current.fields.rubric) {
        const rubric = control('rubric', q.rubric, 2);
        form.append(field(tr('评分标准', 'Rubric'), rubric, true));
        controls.rubric = () => rubric.value || undefined;
      }
      if (current.fields.partialCredit) {
        const fraction = control('partialCredit', q.partialCredit);
        fraction.inputMode = 'decimal';
        fraction.placeholder = tr('留空按正确选项比例计分', 'Blank for proportional credit');
        form.append(field(tr('部分得分比例（0 到 1，不含 1）', 'Partial credit (0 to less than 1)'), fraction, true));
        controls.partialCredit = () => fraction.value.trim() ? Number(fraction.value) : undefined;
      }
      if (current.fields.tolerance) {
        const details = node('details', 'tpl-wide');
        details.open = !!(q.accept || q.tolerance);
        details.append(node('summary', '', tr('备选答案与数值容差', 'Alternatives and numeric tolerance')),
          note(tr('误差留空时精确比较。相对误差用小数表示，例如 0.01 表示 1%。',
            'Leave both margins blank for exact matching. Use 0.01 for a relative tolerance of 1%.')));
        const rows = [];
        const perAnswer = Array.isArray(q.tolerance);
        function scores() {
          const count = Math.min(controls.answer().length, current.fields.answer.maxItems);
          while (rows.length < count) {
            const i = rows.length;
            const margin = perAnswer ? q.tolerance[i] : q.tolerance;
            const accept = control('accept-' + i, q.accept?.[i]?.join('\n'), 2);
            const absolute = control('absolute-' + i, margin?.absolute);
            const relative = control('relative-' + i, margin?.relative);
            absolute.inputMode = relative.inputMode = 'decimal';
            const group = node('div', 'tpl-form tpl-score');
            group.append(field(tr('第 ' + (i+1) + ' 项备选答案，每行一个', 'Alternatives for ' + (i+1) + ', one per line'), accept, true),
              field(tr('绝对误差', 'Absolute tolerance'), absolute), field(tr('相对误差', 'Relative tolerance'), relative));
            rows.push({group, accept, absolute, relative});
            details.append(group);
          }
          rows.forEach((row, i) => { row.group.hidden = i >= count; });
          return rows.slice(0, count);
        }
        controls.accept = () => {
          const values = scores().map(row => row.accept.value.split('\n').filter(s => s.trim()));
          return values.some(a => a.length) ? values : undefined;
        };
        controls.tolerance = () => {
          const margins = scores().map(row => {
            const margin = {};
            for (const key of ['absolute','relative']) if (row[key].value.trim()) margin[key] = Number(row[key].value);
            return Object.keys(margin).length ? margin : null;
          });
          if (!margins.some(Boolean)) return;
          if (!perAnswer && margins.every(m => m?.absolute === margins[0]?.absolute && m?.relative === margins[0]?.relative)) return margins[0];
          return margins;
        };
        form.append(details);
      }
      read = () => {
        const defaults = {type: current.id, id: id.value.trim(), unit: unit.value.trim(), question: question.value};
        for (const [key, get] of Object.entries(controls)) {
          const value = get();
          if (value !== undefined) defaults[key] = value;
        }
        return {schema, name: name.value.trim(), defaults, required: Object.keys(flags).filter(k => flags[k].checked)};
      };
    }

    function showPreview() {
      preview.replaceChildren();
      run(() => {
        const q = questionFrom(read());
        preview.append(node('strong', '', q.id + ' · ' + label(current)), node('p', '', q.question));
        q.prompts?.forEach((s, i) => preview.append(node('p', '', (i + 1) + '. ' + s)));
        q.options?.forEach(o => preview.append(node('p', '', o.label + ' · ' + o.text)));
        const answer = typeof q.answer === 'boolean' ? (q.answer ? tr('正确','True') : tr('错误','False'))
          : Array.isArray(q.answer) ? q.answer.join(' / ') : q.answer;
        preview.append(node('p', 'tpl-answer', tr('答案 · ', 'Answer · ') + answer));
        if (q.explanation) preview.append(node('p', '', q.explanation));
        status(tr('校验通过', 'Question validated'));
      });
    }
    form.oninput = e => {
      if (e.target.name === 'type') return;
      dirty = true;
      showPreview();
    };
    const save = button(tr('保存模板', 'Save template'), () => run(() => {
      const item = validated(read());
      const index = active.startsWith('saved:') ? Number(active.slice(6)) : custom.length;
      if (custom.some((t, i) => i !== index && t.name === item.name)) throw Error(tr('同名模板已存在。', 'This template name is already taken.'));
      const next = custom.slice();
      next[index] = item;
      QL.store.setPref(pref, next);
      custom = next;
      load('saved:' + index);
      status(tr('已保存模板。', 'Template saved.'));
    }));
    const exportBank = button('', () => run(() => {
      const value = bank(questions, bankTitle.value.trim(), bankID.value.trim(), year.value.trim());
      download(value, value.id + '.json');
      pending = false;
      status(tr('已导出通用题库。', 'General bank exported.'));
    }), 'btn--solid');
    function refreshList() {
      list.replaceChildren();
      questions.forEach((q, i) => {
        const item = node('li');
        item.append(node('span', '', q.id + ' · ' + q.question), button(tr('移除', 'Remove'), () => {
          questions.splice(i, 1);
          pending = !!questions.length;
          refreshList();
        }, 'btn--sm btn--ghost'));
        list.append(item);
      });
      exportBank.disabled = !questions.length;
      exportBank.textContent = tr('下载题库', 'Download bank') + ' (' + questions.length + ')';
    }
    const add = button(tr('加入题库', 'Add to bank'), () => run(() => {
      const q = questionFrom(read());
      if (questions.some(x => x.id === q.id)) throw Error(tr('题号重复，请修改题号。', 'Question ID already used.'));
      questions.push(q);
      pending = true;
      dirty = false;
      refreshList();
      form.querySelector('[name="id"]').value = nextID(q.id);
      showPreview();
      status(q.id + tr(' 已加入。请修改下一题或下载题库。', ' added. Edit another question or download the bank.'));
    }), 'btn--solid');

    const temporary = !!root.preview;
    let localAccount = false;
    try { localAccount = !!root.parent?.omniStorage; } catch { /* cross-origin frame */ }
    const privacy = temporary ? tr('模板仅保存在当前页面，刷新或退出前请导出。', 'Templates last for this page only. Export before reloading or signing out.')
      : QL.community?.signedIn() ? tr('模板将私密同步到当前账号，可在个人主页检查同步状态。', 'Templates sync privately to your account. Check sync status on your account page.')
      : localAccount ? tr('模板保存在当前 Omni 账号的设置中。', 'Templates are saved in your Omni account settings.')
        : tr('模板保存在此浏览器的本地设置中。共用设备请注意隐私。', 'Templates are saved in this browser. Take care on shared devices.');
    const settings = node('div', 'tpl-form');
    settings.append(field(tr('题库名称', 'Bank title'), bankTitle, true), field(tr('题库 ID', 'Bank ID'), bankID),
      field(tr('年份（选填）', 'Year (optional)'), year));
    side.append(node('h4', '', tr('题目预览', 'Question preview')), preview,
      node('h4', '', tr('通用题库', 'General bank')), settings,
      note(tr('可切换模板继续加题。下载仅包含下列题目，关闭后清空列表。', 'Switch templates to add more. Only the list below is downloaded. Closing clears it.')), list);
    layout.append(form, side);
    bottom.append(notice, save, add, exportBank);
    content.append(toolbar, file, note(tr('保存模板会把当前题目设为默认值。可勾选额外必填项，加入题库时检查。', 'Save the current question as defaults. Extra required fields are checked when adding a question.') + ' ' + privacy), layout);
    dialog.append(header, content, bottom);
    doc.body.append(dialog);
    load(types[0].id);
    refreshList();
    dialog.showModal();
  }
  // Keep the public URLs in the copied text, even when this page is opened offline.
  var bankSite = 'https://study.hatsuyuki.app/';
  function promptLink(path) {
    var url = bankSite + path;
    return '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + url + '</a>';
  }

  function bankPrompt(zh) {
    const example = JSON.stringify({
      schema: 'quiz-ledger/bank@1', id: 'practice-2026',
      course: {scope: 'general', code: 'PRACTICE', title: zh ? '综合练习' : 'Practice', year: 2026},
      units: [{id: 'U1', title: zh ? '综合' : 'General'}],
      questions: QL.types.ids.map((id, i) => ({...QL.types.get(id).example, id: 'Q' + (i + 1)}))
    });
    return zh ? String.raw`请先打开并完整读取上方标准 JSON 模板，核对 schema、course、units、questions 和各题型的示例。若链接无法访问，请让我提供 bank.template.json 文件，读完后再继续。

读完模板后，再将我提供的 Word、TXT 文件或粘贴的题目原文转换成 Quiz Ledger 题库。请按模板生成可下载的 UTF-8 .json 主文件，移除 _readme 和示例数据，无需修改网站目录或代为投稿。

先通读正文、表格和文末答案，按章节和原题号逐题核对。保留原语言、题序、选项顺序、公式与单位。把题干、选项、答案和解析分开，原文有解析时写入 explanation。去掉页眉、页码和个人信息。
若缺少必要的题库信息、答案缺失或冲突、图片无法辨认，或题型不在示例支持范围内，请先列出相关题号及疑问，等我确认再生成。不要猜测、漏题或改写题意。

文件结构
下面的通用题库每种题型各举一例。根据原文选用对应类型。
${example}

schema 固定为 "quiz-ledger/bank@1"。course 中填写代码 code（最多 40 字）和题库名称 title（最多 160 字）。
• 考研真题等通用题库用 "scope":"general"，省略 institution 和 term。已知考试年份时，可填四位整数 year。
• 学校课程按学校、课程和学期分别建库，使用 "scope":"school"，填写学校目录中的全称 institution 和开设学期 term。学期用四位年份、连字符和 spring、summer、autumn、winter、s1、s2 或 s3，例如 2026-s2。
题库 id 最多 100 个字符，以小写英文字母或数字开头，只用小写英文字母、数字和连字符。章节和题目的 id 各自唯一，依次用 U1、U2 和 Q001、Q002 等。每题的 unit 必须引用 units 中的 id。无章节时统一归入 U1，标题为“综合”。

题型与答案
• 判断题使用布尔值 true 或 false。带选项的题目写 2–50 个 options，按原文顺序保留唯一标签 label 和内容 text。单选答案写一个标签，多选写不重复的标签数组。不定项选择题可用 partialCredit 指定部分分值，取值大于等于 0 且小于 1。
• 排序题的答案按正确顺序列出全部标签。匹配题按 prompts 顺序逐项填写对应标签。
• 填空题每空用 ____ 标出，多个空用文字或空格分隔。计算题可省略空位标记，答案写数值或分数。材料分析题把子题写入 prompts。三类题的 answer 都写成非空字符串数组，按空或子题顺序排列，每题 1–100 项。可选的 accept 为每项一个备选答案数组。默认精确比较，仅在原文明确允许近似时设置 tolerance，可填绝对误差 absolute 或相对误差 relative，分项配置时用等长数组，精确项写 null。
• 简答、论述的 answer 是仅含一个参考答案字符串的数组，可用 rubric 写评分标准。
• 行内公式用 $...$，独立公式用 $$...$$。在 JSON 字符串中转义引号、换行和反斜杠，例如 "$\\frac{1}{2}$"。

交付前重新解析 JSON，对照标准模板检查字段和类型，按原文核对题数、章节引用、选项标签、空数和答案。每份文件含 1–500 个章节、1–3000 道题，最大 2 MiB。超限时按章节分卷，每卷使用独立的题库 id。文件名为题库 id 加 .json。若无法附文件，只输出合法的 JSON 对象，不加注释、说明或 Markdown 代码围栏。` : String.raw`First, open and read the entire standard JSON template linked above. Check schema, course, units, questions and the example questions. If the link is unavailable, ask me for bank.template.json and read it before proceeding.

Only after reading the template, convert the attached Word or TXT file or pasted questions into a Quiz Ledger bank. Deliver the main file as a downloadable UTF-8 .json file. Remove _readme and all sample data. Leave the site catalog unchanged and let me submit the file myself.

Read the full text, tables and answer key. Match answers by section and original question number. Preserve the language, order, choices, formulas and units. Separate stems, choices and answers. Put any existing rationale in explanation. Remove page headers, page numbers and personal information.
If required bank details or answers are missing, answers conflict, a figure is unreadable or a question falls outside the supported types below, list the questions by number and ask me to clarify before generating the file. Never guess, skip items or change their meaning.

File structure
The general bank below includes one example per supported type. Use the types that fit the source.
${example}

Use schema "quiz-ledger/bank@1". In course, include code (up to 40 characters) and title (up to 160).
• For general material such as past entrance exams, use "scope":"general" and omit institution and term. Add the optional four-digit integer year when known.
• For courses, create a separate bank per institution, course and term. Use "scope":"school" and include institution as listed in the school directory and term. Use a four-digit year, a hyphen and spring, summer, autumn, winter, s1, s2 or s3, e.g. 2026-s2.
Limit the bank id to 100 characters. Start it with a lowercase letter or digit and use only lowercase ASCII letters, digits and hyphens. Give units and questions distinct IDs such as U1, U2 and Q001, Q002. Each question's unit must refer to an id in units. If the source has no sections, use U1 titled "General".

Question types and answers
• True/false uses a boolean. Where options are present, include 2–50 entries with unique labels and text in source order. Use one label for single choice or an array of distinct labels for multiple choice. Partial credit can specify a partialCredit fraction from 0 up to but excluding 1.
• Ordering uses all labels in the correct sequence. Matching uses one label per entry in prompts, in the same order.
• Mark fill-in blanks with ____ separated by text or spaces. Calculation accepts numbers or fractions and can omit markers. Multi-part uses a prompts array. All three take an answer array of 1–100 nonempty strings in order and optional accept arrays of alternatives per answer. Use exact matching by default. Set absolute or relative tolerance only if the source permits approximation. For per-answer tolerance use a matching array with null for exact entries.
• Short answer and essay use an array containing one model answer. Include an optional grading rubric when available.
• Use $...$ for inline math and $$...$$ for display math. Escape quotes, newlines and backslashes in JSON strings, e.g. "$\\frac{1}{2}$".

Parse each finished file, check fields and types against the standard template, and verify counts, unit references, labels, blanks and answers against the original. Include 1–500 units and 1–3000 questions per file, up to 2 MiB. Split larger banks by section with a unique bank id per file. Name each file after its bank id with a .json extension. If attachments are unavailable, output only a valid JSON object without comments, commentary or Markdown fences.`;
  }

  function promptBox(zh) {
    var label = zh ? '复制提示词' : 'Copy prompt';
    var links = (zh ? 'Quiz Ledger 题库投稿' : 'Quiz Ledger submissions') + '  ' + promptLink('#contribute') + '\n' +
      (zh ? '标准 JSON 模板' : 'Standard JSON template') + '  ' + promptLink('templates/bank.template.json');
    return '<section class="codebox prompt-box" aria-labelledby="promptTitle">' +
      '<header><h3 class="panel__title" id="promptTitle">Word / TXT → JSON</h3>' +
      '<button type="button" class="prompt-copy" data-act="copy" data-arg="bankPrompt" title="' + label + '">' +
      label + '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round">' +
      '<rect x="8.5" y="8.5" width="12.5" height="12.5" rx="2.5"/><path d="M15.5 5.5A2.5 2.5 0 0 0 13 3H5.5A2.5 2.5 0 0 0 3 5.5V13a2.5 2.5 0 0 0 2.5 2.5"/></svg></button></header>' +
      '<pre id="bankPrompt" tabindex="0" aria-labelledby="promptTitle">' + links + '\n\n' + QL.esc(bankPrompt(zh)) + '</pre></section>';
  }

  QL.templates = {promptBox};
  doc?.addEventListener('click', e => { if (e.target.id === 'openTemplates') open(); });
})(typeof window === 'undefined' ? globalThis : window);
