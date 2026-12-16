import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The phone page is a plain browser script with no build step, so the only honest way to test
// it here is to run the shipped source itself against a tiny DOM stub.
const source = readFileSync(new URL('../remote/remote-web/app.js', import.meta.url), 'utf8');
const start = source.indexOf('function inline(parent, source)');
const end = source.indexOf('function bubble(');
assert.ok(start > 0 && end > start, 'render helpers must be found in app.js');
const helpers = source.slice(start, end);

class Node {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.dataset = {}; this.text = '';
  }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(name, value) { this[name] = value; }
  replaceChildren(...nodes) { this.children = nodes; }
  set textContent(value) { this.text = String(value); }
  get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
  all(tag) {
    return this.children.flatMap(child => [...(child.tagName === tag ? [child] : []), ...child.all(tag)]);
  }
}

globalThis.document = { createElement: tag => new Node(tag) };
// The slice has no tr (depends on runtime language); only structure is checked, raw text returned.
globalThis.tr = source => source;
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

test('an escaped pipe stays inside one cell instead of splitting it', () => {
  const el = draw('| Command |\n| --- |\n| `echo foo \\| grep foo` |');
  assert.equal(el.all('table').length, 1);
  assert.equal(el.all('th').length, 1);
  assert.equal(el.all('td').length, 1);
  const code = el.all('code');
  assert.equal(code.length, 1);
  assert.equal(code[0].textContent, 'echo foo | grep foo');
});

test('several escaped pipes stay inside one cell of a multi-column row', () => {
  const el = draw('| Note | Value |\n| --- | --- |\n| shell | `a \\| b \\| c` |');
  assert.equal(el.all('td').length, 2);
  assert.equal(el.all('td')[0].textContent, 'shell');
  assert.equal(el.all('td')[1].textContent, 'a | b | c');
});

test('an over-wide row ends the table instead of silently dropping cells', () => {
  const el = draw('| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 | 5 |');
  assert.equal(el.all('table').length, 1);
  assert.equal(el.all('td').length, 2);
  assert.ok(el.textContent.includes('| 3 | 4 | 5 |'), 'the offending line is shown as text, not truncated');
});

test('a narrow row is padded rather than dropped', () => {
  const el = draw('| a | b |\n| --- | --- |\n| only |');
  assert.equal(el.all('table').length, 1);
  assert.equal(el.all('td').length, 2);
  assert.equal(el.all('td')[0].textContent, 'only');
  assert.equal(el.all('td')[1].textContent, '');
});

test('an escaped pipe in ordinary text renders as a pipe and creates no table', () => {
  const el = draw('a \\| b\nstill text');
  assert.equal(el.all('table').length, 0);
  assert.ok(el.textContent.includes('a | b'));
});

test('a fenced code block still wins over table detection', () => {
  const el = draw('```\n| a | b |\n| --- | --- |\n```');
  assert.equal(el.all('table').length, 0);
  assert.equal(el.all('pre').length, 1);
  assert.equal(el.all('pre')[0].textContent, '| a | b |\n| --- | --- |\n');
});

test('web links are isolated and unsafe or credential-bearing destinations stay text', () => {
  const el = draw('[source](https://example.org/a) [bad](javascript:alert) [private](http://user:pass@example.org/) [file](file:///tmp/file)');
  const links = el.all('a');
  assert.equal(links.length, 1);
  assert.equal(links[0].textContent, 'source');
  assert.equal(links[0].href, 'https://example.org/a');
  assert.equal(links[0].rel, 'noopener noreferrer');
  assert.equal(links[0].target, '_blank');
  assert.equal(draw('`[source](https://example.org)`').all('a').length, 0);
});

test('headings, quotes and nested list levels preserve their structure', () => {
  const el = draw('## Title\n> quote\n- one\n- two\n  - inside\n3. three');
  assert.equal(el.all('h2')[0].textContent, 'Title');
  assert.equal(el.all('blockquote')[0].textContent, 'quote');
  assert.equal(el.all('ul')[1].className, 'indent-1');
  assert.equal(el.all('ol')[0].start, 3);
  assert.equal(el.all('li').length, 4);
});
