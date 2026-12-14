// Same DOM adapter as tests/ui.mjs. Pass QUIZ_APP to test an embedded build.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createContext, runInContext} from 'node:vm';
const {parseHTML} = await import(process.env.QL_TEST_DOM || 'linkedom/worker');

function editor(lang = 'zh', account = false) {
  const dir = process.env.QUIZ_APP || '.';
  const read = file => readFileSync(join(dir, file), 'utf8');
  for (const path of ['js/templates.js', 'css/templates.css']) assert(read('index.html').includes(path));
  assert(read('js/views.js').includes('id="openTemplates"'));
  const {document, Event, HTMLElement} = parseHTML('<html><body><button id="openTemplates">Edit</button></body></html>');
  HTMLElement.prototype.showModal = function () { this.open = true; };
  HTMLElement.prototype.close = function () { this.open = false; };
  const local = new Map();
  let downloaded;
  const win = {document, QL: {lang}, confirm: () => true, Blob, setTimeout() {},
    localStorage: {getItem: key => local.get(key), setItem: (key, v) => local.set(key, v)},
    URL: {createObjectURL(blob) { downloaded = blob; return 'blob:test'; }}};
  win.parent = win.window = win;
  const ctx = createContext(win);
  for (const file of ['types','validation','store','tex','templates']) runInContext(read('js/'+file+'.js'), ctx, {filename:file});
  if (account) {
    win.QL.store.privateSession(null, () => {});
    win.QL.community = {signedIn: () => true};
  }
  const query = selector => document.querySelector(selector);
  const control = name => query('[name="' + name + '"]');
  const click = label => {
    const button = [...document.querySelectorAll('button')].find(btn => btn.textContent.startsWith(label));
    assert(button && !button.disabled, 'Missing button ' + label);
    button.click();
  };
  const select = (name, key) => {
    const el = control(name);
    [...el.querySelectorAll('option')].find(o => o.value === key).selected = true;
    el.dispatchEvent(new Event('change', {bubbles:true}));
  };
  const edit = (name, value) => {
    const el = control(name);
    if (el.type === 'checkbox') el.checked = value;
    else el.value = value;
    el.dispatchEvent(new Event('input', {bubbles:true}));
  };
  query('#openTemplates').click();
  return {query, control, click, edit, select, local, QL:win.QL,
    download: async () => JSON.parse(await downloaded.text()),
    async upload(value) {
      const input = query('#templateEditor input[type="file"]');
      input.files = [new Blob([JSON.stringify(value)])];
      await input.onchange();
    }};
}

test('Every registered example previews and can be combined into one importable bank', async () => {
  const e = editor('en');
  for (const type of e.QL.types.ids) {
    e.select('source', type);
    assert.equal(e.control('type').value, type);
    assert.equal(e.query('.tpl-notice').textContent, 'Question validated', type);
    e.click('Add to bank');
  }
  e.edit('year', '2025');
  e.click('Download bank');
  const bank = await e.download();
  assert.equal(bank.course.scope, 'general');
  assert.equal(bank.course.year, 2025);
  assert.equal(bank.course.institution, undefined);
  assert.deepEqual(bank.questions.map(q => q.type), [...e.QL.types.ids]);
  assert.equal(new Set(bank.questions.map(q => q.id)).size, e.QL.types.ids.length);
  assert.doesNotThrow(() => e.QL.validation.publishable(bank));
  for (const q of bank.questions) {
    const sample = e.QL.types.get(q.type).example;
    assert.deepEqual({...q, id:sample.id}, JSON.parse(JSON.stringify(sample)));
  }
});

test('Editing and exporting defaults, extra requirements, copy, deletion, and safe import', async () => {
  const e = editor();
  e.click('新建');
  e.edit('name','阅读理解');
  e.edit('require-topic',true);
  const html = '<img src=x onerror="throw 1">';
  e.edit('question',html);
  e.click('保存模板');
  e.click('加入题库');
  assert.match(e.query('.tpl-notice').textContent,/知识点为必填/);
  e.edit('topic','示例');
  e.click('保存模板');
  assert.equal(e.QL.store.pref('questionTemplates').length,1);
  e.click('导出模板');
  const exported = await e.download();
  assert.deepEqual(exported.required,['topic']);
  assert.equal(exported.defaults.topic,'示例');
  e.click('复制');
  e.click('保存模板');
  assert.equal(e.QL.store.pref('questionTemplates').length,2);
  e.click('删除');
  e.select('source','saved:0');
  e.click('删除');
  assert.equal(e.QL.store.pref('questionTemplates').length,0);
  await e.upload(exported);
  assert.equal(e.control('question').value,html);
  assert(e.query('.tpl-preview').textContent.includes(html));
  assert(!e.query('#templateEditor img'));
  e.click('保存模板');
  assert([...e.local.values()].some(s => s.includes('阅读理解')));
  await e.upload({...exported, defaults:{...exported.defaults,id:'__proto__'}});
  assert(e.query('.tpl-notice').classList.contains('is-bad'));
  assert.equal(e.control('id').value,'Q1');
  e.edit('id','bad id');
  e.click('加入题库');
  assert(e.query('.tpl-notice').classList.contains('is-bad'));
  assert(!e.query('.tpl-questions li'));
});

test('Account templates never reach shared browser storage', {skip:!!process.env.QUIZ_APP}, () => {
  const e = editor('en', true);
  assert(e.query('.tpl-note').textContent.includes('sync privately'));
  e.edit('name','Private course');
  e.click('Save template');
  assert.equal(e.QL.store.pref('questionTemplates')[0].name,'Private course');
  assert(![...e.local.values()].some(s => s.includes('Private course')));
  e.QL.store.privateSession(null, () => {});
  assert.equal(e.QL.store.pref('questionTemplates',null),null);
});

test('Both AI prompts contain a valid general bank with all registered question types', () => {
  for (const lang of ['zh', 'en']) {
    const {QL} = editor(lang);
    const {document} = parseHTML('<html><body>' + QL.templates.promptBox(lang === 'zh') + '</body></html>');
    const prompt = document.querySelector('#bankPrompt').textContent;
    const sample = JSON.parse(prompt.split('\n').find(line => line.startsWith('{')));
    assert.doesNotThrow(() => QL.validation.publishable(sample));
    assert.equal(sample.course.scope,'general');
    assert.deepEqual(sample.questions.map(q => q.type), [...QL.types.ids]);
    assert(prompt.includes('"scope":"school"'));
  }
});

test('Visual scoring controls edit registered fields without requiring JSON', async () => {
  const e = editor('en');
  e.select('source','compound');
  e.edit('accept-0','5.0\nfive');
  e.edit('relative-1','-0.1');
  e.click('Add to bank');
  assert(e.query('.tpl-notice').classList.contains('is-bad'));
  e.edit('relative-1','0.01');
  e.click('Add to bank');
  e.select('source','partial_choice');
  e.edit('partialCredit','0.4');
  e.click('Add to bank');
  e.select('source','essay');
  e.edit('rubric','First argument\nSecond argument');
  e.click('Add to bank');
  e.select('source','ordering');
  e.edit('answer','C\nA\nB');
  e.click('Add to bank');
  e.click('Download bank');
  const {questions} = await e.download();
  assert.deepEqual(questions[0].accept,[['5.0','five'],[]]);
  assert.deepEqual(questions[0].tolerance,[null,{relative:0.01}]);
  assert.equal(questions[1].partialCredit,0.4);
  assert.equal(questions[2].rubric,'First argument\nSecond argument');
  assert.deepEqual(questions[3].answer,['C','A','B']);
});

test('Failed writes leave previously saved templates intact', () => {
  const e = editor('en');
  e.click('Save template');
  const before = JSON.stringify(e.QL.store.pref('questionTemplates'));
  e.QL.store.setPref = () => { throw Error('No space'); };
  e.edit('name','Unsaved edit');
  e.click('Save template');
  assert.equal(e.query('.tpl-notice').textContent,'No space');
  assert.equal(JSON.stringify(e.QL.store.pref('questionTemplates')),before);
  e.click('Delete');
  assert.equal(e.query('.tpl-notice').textContent,'No space');
  assert.equal(JSON.stringify(e.QL.store.pref('questionTemplates')),before);
});
