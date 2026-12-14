// Item 12: one set of rules for uploads, publishing and built-in banks, with
// formula budgets and errors that name the question number and field.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import validation from '../js/validation.js';

const base = q => ({schema: 'quiz-ledger/bank@1', id: 'content-check', course: {code: 'CC1', title: '内容校验'},
  units: [{id: 'u1', title: '一'}], questions: [{id: 'ok', type: 'true_false', unit: 'u1', question: '正常', answer: true}, q]});
const tf = extra => ({id: 'q2', type: 'true_false', unit: 'u1', question: '判断', answer: false, ...extra});

test('every built-in bank passes the same upload rules', () => {
  const catalog = JSON.parse(readFileSync('banks/catalog.json', 'utf8'));
  for (const course of catalog.semesters.flatMap(s => s.courses)) {
    const bank = JSON.parse(readFileSync('banks/' + course.bank, 'utf8'));
    assert.doesNotThrow(() => validation.publishable(bank), course.id);
  }
});

test('over-budget or unsafe formulas fail as a unit and name the question and field', () => {
  const cases = [
    [tf({question: '$\\href{javascript:alert(1)}{x}$'}), /第 2 题 \[q2\] · question · 不支持的公式命令 \\href/],
    [tf({explanation: '\\def\\x{1}'}), /第 2 题 \[q2\] · explanation · 不支持的公式命令 \\def/],
    [tf({question: '$' + 'x'.repeat(5000) + '$'}), /单段公式过长/],
    [tf({question: '$a$ '.repeat(201)}), /公式过多/],
    [tf({question: '$' + '{'.repeat(41) + '}'.repeat(41) + '$'}), /嵌套过深/],
    [{id: 'q2', type: 'single_choice', unit: 'u1', question: '单选', answer: 'A',
      options: [{label: 'A', text: '甲'}, {label: 'B', text: '\\newcommand{\\a}{b}'}]}, /第 2 题 \[q2\] · options\[1\]\.text/]
  ];
  for (const [q, pattern] of cases) assert.throws(() => validation.publishable(base(q)), pattern);
  // Ordinary maths, Markdown and long plain text are fine.
  assert.doesNotThrow(() => validation.publishable(base(tf({question: '已知 $P(X_{n+1}=j\\mid X_n=i)=p_{ij}$，**判断** 下式：$$\\sum_j p_{ij}=1$$' + '文'.repeat(8000)}))));
});

test('a bad item stops the whole bank: nothing is silently skipped', () => {
  const bank = base(tf({question: '$\\url{x}$'}));
  bank.questions.push(tf({id: 'q3'}));
  assert.throws(() => validation.publishable(bank), /第 2 题/);
});
