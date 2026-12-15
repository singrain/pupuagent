import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// hub.js 是浏览器脚本，这里照着 remote-poll 的做法：真实源码 + 小 DOM + 脚本化 fetch，
// 验证的是页面自己的渲染和点击，不是复制一份逻辑再测。
const source = readFileSync(new URL('../remote/remote-web/toast.js', import.meta.url), 'utf8') + '\n' + readFileSync(new URL('../remote/remote-web/hub.js', import.meta.url), 'utf8');

class Node {
  constructor(tag = 'div') {
    this.tagName = tag; this.dataset = {}; this.children = []; this.style = {};
    this.hidden = false; this.value = ''; this.textContent = ''; this.className = '';
    this.innerHTML = ''; this.listeners = {};
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); }
  fire(type, event = {}) { for (const handler of this.listeners[type] || []) handler(event); }
  remove() {}
  showModal() {}
  close() {}
  querySelector() { return null; }
  closest() { return null; }
}

const elements = new Map();
const element = id => { if (!elements.has(id)) elements.set(id, new Node()); return elements.get(id); };
globalThis.document = {
  getElementById: element,
  createElement: tag => new Node(tag),
  querySelector: () => new Node('h2'),
  body: new Node('body'),
};
globalThis.location = { href: '', search: '' };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };


const machines = [
  { id: 'a', name: '开发机', url: 'https://dev.example', online: true, busy: true, checkedAt: Date.now() },
  { id: 'b', name: '书房那台', url: 'https://study.example', online: false, needsPair: false, checkedAt: Date.now() },
  { id: 'c', name: '客厅', url: 'https://living.example', online: false, needsPair: true, checkedAt: Date.now() },
];
globalThis.fetch = async url => {
  if (String(url).includes('/api/hub')) return { ok: true, status: 200, json: async () => ({ machines }) };
  return { ok: true, status: 200, json: async () => ({}) };
};

new Function(source)();
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('the hub renders one cell per machine with its state and picture', async () => {
  await tick();
  const markup = element('list').innerHTML;
  assert.match(markup, /hub-cell online/);
  assert.match(markup, /hub-cell offline/);
  assert.match(markup, /hub-cell stale/);
  // 工作中用工作形象，在线用待机形象。
  assert.match(markup, /pupu-working\.png/);
  assert.match(markup, /pupu-idle\.png/);
  // 离线的那台给重新连接按钮，在线的不给。
  assert.match(markup, /data-role="reconnect"/);
  assert.equal((markup.match(/data-role="reconnect"/g) || []).length, 2, 'only the two offline cells offer it');
});

function cell(id, classes) {
  return {
    className: `hub-cell ${classes}`,
    dataset: { id, url: `https://${id}.example` },
    classList: { contains: name => classes.split(' ').includes(name) },
    querySelector: () => ({ textContent: id }),
  };
}

test('clicking a cell opens that machine in the current tab', async () => {
  await tick();
  const list = element('list');
  const online = cell('a', 'online');
  location.href = '';
  list.fire('click', { target: { closest: selector => (selector === '.hub-cell' ? online : null) } });
  assert.equal(location.href, '/api/hub/open?id=a');
});

test('an offline cell explains itself instead of navigating', async () => {
  await tick();
  const list = element('list');
  const offline = cell('b', 'offline');
  location.href = '';
  list.fire('click', { target: { closest: selector => (selector === '.hub-cell' ? offline : null) } });
  assert.equal(location.href, '', 'a dead page is not opened');
  const toast = element('error');
  assert.match(toast.children[0].textContent, /连不上/);
  toast.children[1].onclick();
  assert.equal(toast.hidden, true);
});
