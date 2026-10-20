import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The phone page is a plain browser script with no build step, so the only honest way to test
// it here is to run the shipped source itself against a tiny DOM stub.
const source = readFileSync(new URL('../remote-web/app.js', import.meta.url), 'utf8');
const start = source.indexOf('function inline(parent, source)');
const end = source.indexOf('function bubble(');
assert.ok(start > 0 && end > start, 'render helpers must be found in app.js');
const helpers = source.slice(start, end);

class Node {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.dataset = {}; this.text = '';
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  set textContent(value) { this.text = String(value); }
  get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
  all(tag) {
    return this.children.flatMap(child => [...(child.tagName === tag ? [child] : []), ...child.all(tag)]);
  }
}

globalThis.document = { createElement: tag => new Node(tag) };
const { render } = new Function(`${helpers}; return { render };`)();
const draw = text => { const el = new Node('div'); render(el, text); return el; };

test('a markdown table becomes a real table with inline formatting inside cells', () => {
  const el = draw('结果：\n\n| 日期 | 最高/最低 |\n| --- | --- |\n| 10/20 | **26.6** / 18 |\n| 10/21 | 19.6 / 16.6 |\n\n结束');
  assert.equal(el.all('table').length, 1);
  assert.equal(el.all('th').length, 2);
  assert.equal(el.all('td').length, 4);
  assert.equal(el.all('strong').length, 1);
  assert.equal(el.all('th')[0].textContent, '日期');
  assert.equal(el.all('td')[1].textContent, '26.6 / 18');
  assert.ok(!el.textContent.includes('|'), 'no raw pipes should remain');
  assert.ok(el.textContent.includes('结果：') && el.textContent.includes('结束'));
});

test('a pipe line without a divider stays ordinary text', () => {
  const el = draw('| 这不是表格 |\n普通一行');
  assert.equal(el.all('table').length, 0);
  assert.ok(el.textContent.includes('| 这不是表格 |'));
});

test('a row that is not a table row ends the table instead of swallowing it', () => {
  const el = draw('| a | b |\n| --- | --- |\n| 1 | 2 |\n| 只有一边');
  assert.equal(el.all('table').length, 1);
  assert.equal(el.all('td').length, 2);
  assert.ok(el.textContent.includes('| 只有一边'));
});

test('a divider must match the header width and use at least two dashes', () => {
  assert.equal(draw('| a | b |\n| --- |\n| 1 | 2 |').all('table').length, 0);
  assert.equal(draw('| a | b |\n| -- | -- |\n| 1 | 2 |').all('table').length, 1);
  assert.equal(draw('| a | b |\n| :-: | ---: |\n| 1 | 2 |').all('table').length, 0);
  assert.equal(draw('| a | b |\n| :--: | ---: |\n| 1 | 2 |').all('table').length, 1);
});

test('fenced code still wins over table detection', () => {
  const el = draw('```\n| a | b |\n| --- | --- |\n```');
  assert.equal(el.all('table').length, 0);
  assert.equal(el.all('pre').length, 1);
  assert.equal(el.all('pre')[0].textContent, '| a | b |\n| --- | --- |\n');
});
