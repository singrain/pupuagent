import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// To test the phone page poll loop and its real
// composer we run that exact source (everything before the bootstrap call) against a tiny DOM and a
// scripted fetch, so these regressions are about behaviour, not about a copy of the logic.
const source = readFileSync(new URL('../remote/remote-web/markdown.js', import.meta.url), 'utf8') + '\n' + readFileSync(new URL('../remote/remote-web/toast.js', import.meta.url), 'utf8') + '\n' + readFileSync(new URL('../remote/remote-web/app.js', import.meta.url), 'utf8');
const slice = source.slice(0, source.indexOf('// BROWSER_BOOTSTRAP'));
assert.ok(slice.includes('async function poll()') && slice.includes("$('composer').onsubmit"), 'poll and composer must be present in app.js');

class Node {
  constructor(tag = 'div') {
    this.classList = { toggle() {}, add() {}, remove() {} };
    this.tagName = tag; this.dataset = {}; this.children = []; this.style = {};
    this.hidden = true; this.value = ''; this.textContent = ''; this.disabled = false;
    this.scrollHeight = 1000; this.scrollTop = 900; this.clientHeight = 100;
  }
  get childNodes() { return this.children; }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(node) { this.children.push(node); }
  replaceChildren(...nodes) { this.children = nodes; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  querySelectorAll(selector) {
    if (selector !== '.choices' && selector !== 'button') return [];
    return this.children.flatMap(child => {
      const match = child.className === 'choices' && selector === '.choices' || child.tagName === selector;
      return [...(match ? [child] : []), ...(child.querySelectorAll?.(selector) || [])];
    });
  }
  setAttribute(name, value) { this[name] = value; }
  focus() {}
  remove() {}
  before(node) { (this.siblingsBefore ||= []).push(node); }
  addEventListener(type, handler) { (this.listeners ||= {}); (this.listeners[type] ||= []).push(handler); }
  fire(type, event = {}) { for (const handler of this.listeners?.[type] || []) handler(event); }
  requestSubmit() { return this.onsubmit?.({ preventDefault() {} }); }
  closest() { return null; }
  showModal() { this.open = true; }
  close() { this.open = false; }
}

const elements = new Map();
const element = id => { if (!elements.has(id)) elements.set(id, new Node()); return elements.get(id); };
globalThis.document = {
  getElementById: element,
  createElement: tag => new Node(tag),
  createElementNS: (_, tag) => new Node(tag),
  activeElement: null,
};
globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
let now = 1_000_000;
Date.now = () => now;

const calls = [];
let state = null, revision = '100:1', nextBefore = null, gate = null;
globalThis.fetch = async (url, options) => {
  const target = String(url);
  const method = target.includes('/api/send') ? 'send' : options.body ? JSON.parse(options.body).method : 'state';
  calls.push(method);
  if (target.includes('/api/state')) return { ok: true, status: 200, json: async () => state };
  if (target.includes('/api/send')) return { ok: true, status: 200, json: async () => ({ runId: 'remote_own' }) };
  if (method === 'list_sessions') return { ok: true, status: 200, json: async () => ({ items: [{ id: 's1', title: 'One' }, { id: 's2', title: 'Two' }], activeId: 's1' }) };
  if (method === 'open_session') {
    const where = gate; gate = null;
    if (where) await where;
    return { ok: true, status: 200, json: async () => ({ id: 's1', messages: [{ role: 'assistant', text: 'reply' }], revision, nextBefore }) };
  }
  return { ok: true, status: 200, json: async () => ({}) };
};

const app = new Function(`${slice}; return { hubTarget, poll, history, el: $, pane: () => $('messages'), revision: () => sessionRevision, queued: () => queued, paint: paintQueued, icon: sessionIcon, render, addQuote, compose: composeWithQuotes, quotes: () => quotes };`)();
const base = () => ({ csrf: 'c', cursor: 1, session: { id: 's1', revision }, gap: false, events: [], approvals: [], folders: [], available: true, receipts: [], active: [] });
const opens = () => calls.filter(name => name === 'open_session').length;
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const bubbles = () => app.pane().children.filter(node => String(node.className).startsWith('bubble'));
const sync = async () => { gate = null; state = base(); await app.poll(); calls.length = 0; };

test('a turn that finishes entirely between two polls is still fetched', async () => {
  await sync();
  // Both polls see no run and no busy flag: only the durable revision shows the reply landed.
  revision = '200:2'; state = base();
  now += 1200; await app.poll();
  assert.equal(opens(), 1, 'the changed revision triggers exactly one history read');
  calls.length = 0;
  now += 1200; await app.poll();
  assert.equal(opens(), 0, 'an unchanged revision must not re-read, and must not loop');
});

test('a reader scrolled up is never pulled back to the bottom', async () => {
  const pane = app.pane(); pane.scrollTop = 0;
  calls.length = 0; revision = '300:3'; state = base();
  now += 1200; await app.poll();
  assert.equal(opens(), 0, 'no automatic refresh while the user is reading older messages');
  pane.scrollTop = 900; now += 1200; await app.poll();
  assert.equal(opens(), 1, 'once back at the bottom the pending change is fetched');
});

test('a history response that outlives the phone\'s own send is dropped, not rendered', async () => {
  await sync();
  revision = '400:4';
  state = base();
  let release; const waiting = new Promise(resolve => { release = resolve; });
  gate = waiting;
  now += 1200;
  const pending = app.poll();
  await tick();
  assert.equal(opens(), 1, 'the poll asked for the conversation');
  app.el('message').value = 'new question';
  await app.el('composer').onsubmit({ preventDefault() {} });
  assert.equal(bubbles().filter(node => node.className === 'bubble user').length, 1);
  release(); await pending;
  assert.equal(bubbles().filter(node => node.className === 'bubble user').length, 1, 'the stale snapshot must not erase the message just sent');
});

test('loading earlier pages never advances the newest-tail baseline', async () => {
  await sync();
  nextBefore = 'earlier-cursor';
  revision = '450:45'; state = base(); now += 1200;
  await app.poll();
  nextBefore = null;
  const before = app.revision();
  const button = app.pane().children.find(node => node.tagName === 'button');
  assert.ok(button, 'a load-earlier button exists when the server has more history');
  revision = '500:5';
  await button.onclick();
  assert.equal(app.revision(), before, 'a backwards page must not mark the new tail as read');
});

test('the phone does not re-read while its own run is streaming', async () => {
  await sync();
  app.el('message').value = 'question';
  state = { ...base(), active: ['remote_own'] };
  await app.el('composer').onsubmit({ preventDefault() {} });
  calls.length = 0;
  revision = '600:6'; now += 1200; await app.poll();
  assert.equal(opens(), 0, `the run itself is authoritative; a revision change must not churn it (calls=${calls.join(',')})`);
});

test('a reader who scrolls up while the automatic refresh is in flight is not pulled down', async () => {
  await sync();
  revision = '800:8'; state = base(); now += 1200;
  let release; const waiting = new Promise(resolve => { release = resolve; });
  gate = waiting;
  const pending = app.poll();
  await tick();
  assert.equal(opens(), 1, 'the poll asked for the conversation');
  const pane = app.pane(), baseline = app.revision(), before = bubbles().length;
  pane.scrollTop = 0;                       // the reader moves up while the answer is in flight
  release(); await pending;
  assert.equal(pane.scrollTop, 0, 'a refresh must not drag the reader back to the bottom');
  assert.equal(bubbles().length, before, 'a dropped refresh must not touch the pane');
  assert.equal(app.revision(), baseline, 'a dropped refresh must not move the baseline');
  calls.length = 0;
  pane.scrollTop = 900; now += 1200; await app.poll();
  assert.equal(opens(), 1, 'back at the bottom the change is fetched after all');
});

test('a malformed or foreign session id never triggers a read', async () => {
  await sync();
  revision = '700:7'; state = { ...base(), session: { id: 'other', revision: '999:9' } };
  now += 1200; await app.poll();
  assert.equal(opens(), 0, 'another conversation changing is not this conversation');
  state = { ...base(), session: null };
  now += 1200; await app.poll();
  assert.equal(opens(), 0);
});

// --- Composer keyboard and queue ---

test('Enter sends, and a busy turn makes it wait above the composer instead of in the transcript', async () => {
  await sync();
  app.el('message').value = '第一句';
  state = base();
  await app.poll();
  // Not busy: Enter sends directly.
  await app.el('composer').onsubmit({ preventDefault() {} });
  assert.ok(calls.includes('send'), 'Enter sends when idle');
  calls.length = 0;

  // Busy: Enter queues; the row appears above the composer, not in the stream.
  const bubblesBefore = app.pane().children.filter(node => String(node.className).startsWith('bubble')).length;
  state = { ...base(), active: ['run-1'] };
  await app.poll();
  app.el('message').value = '第二句';
  app.el('message').fire('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13, preventDefault() {} });
  await tick();
  assert.equal(app.queued().length, 1, 'the message waits instead of sending');
  const box = app.el('queuedBox');
  assert.equal(box.hidden, false);
  assert.equal(box.children.length, 1);
  assert.equal(String(box.children[0].className), 'queued-row');
  assert.equal(app.queued()[0].text, '第二句');
  assert.equal(
    app.pane().children.filter(node => String(node.className).startsWith('bubble')).length,
    bubblesBefore,
    'a queued message is not a bubble',
  );
});

test('Shift+Enter is a newline, and an input method Enter is not a send', async () => {
  await sync();
  app.el('message').value = 'abc';
  app.el('message').fire('keydown', { key: 'Enter', shiftKey: true, isComposing: false, keyCode: 13, preventDefault() {} });
  await tick();
  assert.equal(calls.filter(name => name === 'send').length, 0, 'Shift+Enter must not send');
  app.el('message').fire('keydown', { key: 'Enter', shiftKey: false, isComposing: true, keyCode: 229, preventDefault() {} });
  await tick();
  assert.equal(calls.filter(name => name === 'send').length, 0, 'an input method Enter must not send');
});

test('more than three waiting messages collapse behind a count', async () => {
  await sync();
  state = { ...base(), active: ['run-1'] };
  await app.poll();
  for (let i = 0; i < 5; i += 1) {
    app.el('message').value = `第 ${i + 1} 句`;
    await app.el('composer').onsubmit({ preventDefault() {} });
  }
  assert.equal(app.queued().length, 5);
  const box = app.el('queuedBox');
  const rows = box.children.filter(node => String(node.className) === 'queued-row');
  assert.equal(rows.length, 3, 'only three rows are shown');
  const more = box.children.find(node => String(node.className) === 'queued-more');
  assert.ok(more, 'the rest collapses behind a count');
  assert.match(more.textContent, /2/);
});

test('a session row picks the same icon the client would', async () => {
  const iconOf = item => {
    const svg = app.icon(item);
    const use = svg.children.find(child => String(child.tagName) === 'use');
    return use?.href;
  };
  assert.equal(iconOf({ kind: 'project', project: { icon: 'code' } }), '/icons.svg#i-code');
  assert.equal(iconOf({ kind: 'project', project: { icon: 'bogus' } }), '/icons.svg#i-folder');
  assert.equal(iconOf({ kind: 'project', project: null }), '/icons.svg#i-folder');
  assert.equal(iconOf({ kind: 'task' }), '/icons.svg#i-clock');
  assert.equal(iconOf({ kind: 'chat' }), '/icons.svg#i-chat');
});

test('a fenced block gets a copy button beside it', () => {
  const root = new Node('div');
  app.render(root, 'before\n```sh\n./scripts/run.sh\n```\nafter');
  const wrap = root.children.find(node => node.className === 'code-block');
  assert.ok(wrap, 'code block is wrapped');
  const pre = wrap.children.find(node => node.tagName === 'pre');
  assert.equal(pre.textContent.trim(), './scripts/run.sh');
  const copy = wrap.children.find(node => node.className === 'code-copy');
  assert.ok(copy, 'copy button exists');
  assert.equal(copy.type, 'button');
  assert.ok(copy['aria-label'], 'copy button is labelled');
});

test('a quote rides in front of the message as a block quote', () => {
  app.quotes().length = 0;
  app.addQuote('上一句很重要');
  assert.equal(app.compose('这次说点别的'), '> 上一句很重要\n\n这次说点别的');
});

test('quotes are deduplicated and capped', () => {
  app.quotes().length = 0;
  const long = 'x'.repeat(2000);
  app.addQuote(long);
  app.addQuote(long);
  assert.equal(app.quotes().length, 1, 'same text is not added twice');
  assert.equal(app.quotes()[0].length, 1201, 'capped with an ellipsis');
  assert.ok(app.compose('').startsWith('> xxx'));
});

test('a message with no quote stays untouched', () => {
  app.quotes().length = 0;
  assert.equal(app.compose('就这样'), '就这样');
});

// A fresh page per scenario so neither drafts nor turn ids leak across tests.
async function page(t) {
  elements.clear();
  const original = globalThis.fetch;
  const sends = [];
  const fixture = { sends, state: base(), send: () => ({ runId: 'fresh' }) };
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (path, options = {}) => {
    const body = JSON.parse(options.body || '{}');
    if (path.includes('/api/send')) {
      sends.push(body);
      const value = await fixture.send(body);
      return { ok: !value.error, status: value.error ? 409 : 202, json: async () => value };
    }
    if (path.includes('/api/state')) return { ok: true, json: async () => fixture.state };
    if (path.includes('/api/permissions')) return { ok: true, json: async () => ({ items: fixture.permissions || [] }) };
    if (body.method === 'list_sessions' && fixture.catalog) return { ok: true, json: async () => fixture.catalog };
    if (body.method === 'edit_session') {
      (fixture.edits ||= []).push(body);
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (body.method === 'new_session') return { ok: true, json: async () => ({ id: 's2' }) };
    if (body.method === 'space_bundle') return { ok: true, json: async () => ({}) };
    if (body.method === 'preview_space') return { ok: true, json: async () => ({ content: [] }) };
    if (body.method === 'touch_space') {
      (fixture.touched ||= []).push(body.spaceId);
      return { ok: true, json: async () => ({ ok: true }) };
    }
    return original(path, options);
  };
  const client = new Function(`${slice}; return { poll, newChat, selectSession, snapshot, restore, submit,
    openPlan, addQuote, markVisible, bubble, settleChoices, showSpace, markSpaceSeen, permissionList,
    items: () => sessionItems, queued: () => queued, current: () => current, row: queuedRow, el: $ };`)();
  await client.poll();
  return Object.assign(fixture, client);
}

for (const host of ['linux','windows','mac']) test(host+' shows shared creation before the first board and only usable permissions', async t => {
  document.documentElement = {dataset:{host}};
  t.after(()=>{ delete document.documentElement; });
  const f = await page(t);
  f.state = {...base(),sharedSpace:{boards:0,total:0},linux:host==='linux'?{configured:true}:undefined};
  await f.poll();
  assert.equal(f.el('boardOpen').hidden,true);
  assert.equal(f.el('addSpace').hidden,false);
  assert.equal(f.el('mobileAddSpace').hidden,false);
  assert.equal(f.el('foldersButton').hidden,host==='windows');
  assert.equal(f.el('permissionsButton').hidden,host!=='mac');
  if (host==='linux') for (const id of ['linuxManage','linuxHealthOpen','channelOpen','localSpaceAdd','extensions','folderForm']) {
    assert.equal(f.el(id).hidden,false,id);
  }
  f.state.sharedSpace={boards:1,total:1};
  await f.poll();
  assert.equal(f.el('boardOpen').hidden,false);
});

test('remote permissions show resource grants first and fold legacy exact grants', async t => {
  const f = await page(t);
  f.permissions = [
    { id: 'app-chatgpt', label: '电脑操作 · ChatGPT', scope: '允许操作 ChatGPT 窗口', kind: 'desktop-app' },
    ...Array.from({length: 8}, (_, i) => ({ id: 'exact-' + i, label: '允许 Pupu 执行操作 ' + i + '？', scope: '单次精确参数授权 ' + i, kind: 'exact' })),
  ];
  await f.permissionList();
  const list = f.el('permissionList');
  const text = node => String(node.textContent || '') + (node.children || []).map(text).join('');
  assert.equal(list.children.length, 2, 'only the resource grant and expand button are shown');
  assert.match(text(list.children[0]), /电脑操作 · ChatGPT/);
  assert.ok(!text(list).includes('允许 Pupu 执行操作 0？'));
  list.children[1].onclick();
  await tick();
  assert.equal(list.children.length, 10, 'expanding reveals all nine grants plus the collapse button');
  assert.ok(text(list).includes('允许 Pupu 执行操作 0？'));
  assert.equal(list.children[9].textContent, '收起授权列表');
});

test('new chat selects the created id and switching restores the full independent draft', async t => {
  const f = await page(t);
  const draft = { sessionId: 's1', text: 'draft A', quotes: ['A'], pictures: [{ url: 'blob:test' }], mode: 'think' };
  f.restore(draft);
  await f.newChat();
  assert.equal(f.current(), 's2');
  assert.deepEqual(f.snapshot(), { sessionId: 's2', text: '', quotes: [], pictures: [], mode: null });
  f.el('message').value = 'draft B';
  await f.selectSession('s1');
  assert.deepEqual(f.snapshot(), draft);
  await f.selectSession('s2');
  await f.submit();
  assert.equal(f.sends[0].sessionId, 's2');
  assert.equal(f.sends[0].message, 'draft B');
});

test('busy button queues and editing brings back pictures, mode and original quotes', async t => {
  const f = await page(t);
  f.state = { ...base(), available: false, active: ['r'] };
  await f.poll();
  assert.equal(f.el('send').disabled, false);
  const draft = { sessionId: 's1', text: 'go', mode: 'plan', pictures: [{ url: 'blob:test' }], quotes: ['first'] };
  f.restore(draft);
  await f.submit(true);
  assert.equal(f.sends.length, 0);
  assert.equal(f.queued().length, 1);
  const actions = f.row(f.queued()[0], 0).children.at(-1);
  assert.equal(actions.children.length, 2);
  actions.children[0].onclick();
  assert.deepEqual(f.snapshot(), draft);
});

test('queued failures pause until explicit retry with the same id and the original quotes', async t => {
  const f = await page(t);
  f.state = { ...base(), active: ['r'] };
  await f.poll();
  f.addQuote('original');
  f.el('message').value = 'go';
  await f.submit();
  f.addQuote('next');
  f.send = () => { throw Error('offline'); };
  f.state = base();
  await f.poll(); await tick(); await f.poll();
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].message, '> original\n\ngo');
  assert.equal(f.queued()[0].failed, true);
  assert.deepEqual(f.snapshot().quotes, ['next']);
  f.send = () => ({ runId: 'new' });
  f.row(f.queued()[0], 0).children.at(-1).children[0].onclick();
  await tick();
  assert.deepEqual(f.sends[0], f.sends[1]);
  assert.equal(f.queued().length, 0);
});

test('a rejected steer stays visible and never silently becomes a new turn', async t => {
  const f = await page(t);
  f.state = { ...base(), active: ['r'] };
  await f.poll();
  f.send = () => ({ error: 'STEER_REJECTED' });
  f.el('message').value = 'correct me';
  await f.submit(true);
  assert.equal(f.sends[0].targetRunId, 'r');
  assert.equal(f.sends[0].steer, true);
  f.state = base();
  await f.poll(); await tick();
  assert.equal(f.sends.length, 1);
  assert.equal(f.queued()[0].failed, true);
  assert.equal(f.queued()[0].text, 'correct me');
});

test('live plan updates its open dialog and disappears after the run or a session switch', async t => {
  const f = await page(t);
  const plan = { sessionId: 's1', items: [{ step: 'write', status: 'in_progress' }] };
  f.state.session.plan = plan;
  await f.poll();
  assert.match(f.el('planStrip').textContent, /write/);
  f.el('planDialog').open = true;
  f.state.session.plan = { ...plan, items: [{ step: 'check', status: 'in_progress' }] };
  await f.poll();
  assert.match(f.el('planList').children[0].textContent, /check/);
  f.state = base();
  await f.poll();
  assert.equal(f.el('planStrip').hidden, true);
  f.state.session.plan = plan;
  await f.poll();
  await f.selectSession('s2');
  await f.poll();
  assert.equal(f.el('planStrip').hidden, true);
});

test('a late receipt clears only the acknowledged job, preserving the new draft', async t => {
  const f = await page(t);
  f.send = () => { throw Error('connection interrupted'); };
  f.el('message').value = 'A';
  await f.submit();
  const { requestId } = f.sends[0];
  f.el('message').value = 'new draft';
  await f.selectSession('s2');
  f.el('message').value = 'A';
  await f.submit();
  assert.notEqual(f.sends[1].requestId, requestId);
  f.state.receipts = [{ requestId, ended: true }];
  await f.poll();
  assert.equal(f.queued().length, 1);
  await f.selectSession('s1');
  assert.equal(f.queued().length, 0);
  assert.equal(f.snapshot().text, 'new draft');
  assert.equal(f.sends.length, 2);
});

test('accepted steer is explicitly targeted and does not consume the next turn', async t => {
  const f = await page(t);
  f.state = { ...base(), active: ['live'], available: false };
  await f.poll();
  f.send = () => ({ steered: true, runId: 'live' });
  f.el('message').value = 'later';
  await f.submit();
  f.el('message').value = 'now';
  await f.submit(true);
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].message, 'now');
  assert.equal(f.queued()[0].text, 'later');
  assert.equal(f.el('guidanceNote').hidden, false);
});

test('catalog changes preserve reading position and drafts, hide tasks and distinguish the default chat', async t => {
  const f = await page(t);
  const pane = f.el('messages');
  pane.scrollTop = 841;
  f.el('message').value = 'unsent';
  f.state.catalogVersion = 1;
  f.catalog = { activeId: 's2', items: [
    { id: 's1', title: 'Renamed', unread: 1 },
    { id: 's2', title: 'Default', isDefault: true },
    { id: 'p', title: 'Project', kind: 'project' },
    { id: 't', title: 'Private task', kind: 'task' },
    { id: 'z', title: 'Pinned', pinned: true },
  ] };
  await f.poll();
  assert.deepEqual(f.items().map(s => s.id), ['z', 's2', 'p', 's1']);
  assert.equal(f.current(), 's1');
  assert.equal(f.snapshot().text, 'unsent');
  assert.equal(pane.scrollTop, 841);
  assert.equal(f.edits, undefined);
  document.visibilityState = 'hidden';
  t.after(() => { delete document.visibilityState; });
  pane.scrollTop = 900;
  await f.markVisible();
  assert.equal(f.edits, undefined);
  document.visibilityState = 'visible';
  await f.markVisible();
  assert.equal(f.edits.length, 1);
  assert.equal(f.edits[0].revision, revision);
  assert.equal(f.edits[0].sessionId, 's1');
  assert.equal(f.edits[0].action, 'read');
  assert.equal(f.items().at(-1).unread, 0);
  f.state.catalogVersion++;
  f.catalog.items.shift();
  await f.poll();
  assert.equal(f.current(), 's2');
  assert.equal(f.snapshot().text, '');
  f.catalog.items.push({ id: 's1', title: 'Restored' });
  f.state.catalogVersion++;
  await f.poll();
  await f.selectSession('s1');
  assert.equal(f.snapshot().text, 'unsent');
});

test('a running turn lets you switch to another chat read-only, like the Mac', async t => {
  const f = await page(t);
  f.state.active = ['live'];
  f.state.activeSession = 's1';
  f.state.available = false;
  f.state.catalogVersion = 2;
  f.catalog = { items: [{ id: 's1', title: 'One' }, { id: 's2', title: 'Two', unread: 1 }] };
  f.el('message').value = 'next';
  await f.poll();
  // Used to open previewDialog; like the Mac, switch straight in read-only.
  await f.el('sessionList').children[1].children[0].onclick();
  assert.equal(f.el('previewDialog').open, undefined);
  assert.equal(f.current(), 's2');
  assert.equal(f.el('send').disabled, true, 'while browsing another chat the send button is disabled');
  f.el('message').value = 'not now';
  await f.submit();
  assert.equal(f.sends.length, 0, 'nothing can be sent from the browsed chat while the turn runs');
  assert.equal(f.edits, undefined, 'browsing is not reading: no read receipt');
  // Back to the running session: draft still there, messages readable again.
  await f.selectSession('s1');
  assert.equal(f.current(), 's1');
  assert.equal(f.snapshot().text, 'next');
  assert.equal(f.edits, undefined);
});

test('opening a space on the web marks it seen, so its 有更新 badge clears', async t => {
  const f = await page(t);
  const space = { id: 'sp1', title: 'Board', updated: true };
  await f.showSpace(space);
  assert.deepEqual(f.touched, ['sp1'], 'opening a space tells the Mac it has been seen');
  assert.equal(space.updated, false, 'the badge clears once the fingerprint is recorded');
});

test('choices expire after a later user message and a fresh choice sends independently of the draft', async t => {
  const f = await page(t);
  const card = () => f.bubble('assistant', 'Choose', { choice: { options: [{ label: 'Go' }] } })
    .querySelector('.choices').querySelector('button');
  const old = card();
  f.bubble('user', 'Already answered');
  f.settleChoices();
  assert.equal(old.disabled, true);
  const current = card();
  const draft = { sessionId: 's1', text: 'draft', quotes: ['quote'], mode: 'think', pictures: [{ url: 'blob:image' }] };
  f.restore(draft);
  await current.onclick();
  assert.deepEqual(f.snapshot(), draft);
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].message, 'Go');
  assert.equal(f.sends[0].mode, undefined);
  assert.equal(f.sends[0].attachments, undefined);
  assert.equal(current.disabled, true);
});

test('progress displays rounds, helper count and timings and clears on completion', async t => {
  const f = await page(t);
  f.state = { ...base(), active: ['r'], available: false, progress: {
    runId: 'r', round: 2, total: 3, seconds: 4, timings: { 1: 6 }, helpers: 2,
  } };
  await f.poll();
  assert.match(f.el('runStatus').textContent, /2\/3.*4 秒.*分身 2 个/);
  assert.match(f.el('roundTimes').textContent, /第 1 轮用了 6 秒/);
  f.state = base();
  await f.poll();
  assert.equal(f.el('runStatus').hidden, true);
  assert.equal(f.el('roundTimes').hidden, true);
});

test('hub return is limited to an explicit local hub URL', () => {
  assert.equal(app.hubTarget('http://127.0.0.1:1234/hub'), 'http://127.0.0.1:1234/hub');
  for (const url of ['https://example.com/hub','http://localhost/hub?next=x','http://localhost@other/hub','http://localhost/admin']) {
    assert.equal(app.hubTarget(url), null);
  }
});

test('dictation only inserts a final draft and ignores late results after editing', () => {
  let recognizer;
  const fake = class { start() { recognizer = this; } abort() {} };
  const voice = new Function('Speech', 'confirm', slice.replace('const Speech = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;', '') +
    '; current = "voice-session"; return $;')(fake, () => true);
  const field = voice('message');
  field.value = 'A B';
  field.selectionStart = 1; field.selectionEnd = 2;
  field.setRangeText = (text, start, end) => { field.value = field.value.slice(0,start) + text + field.value.slice(end); };
  const result = isFinal => recognizer.onresult({ results: [Object.assign([{ transcript: '你好' }], { isFinal })] });
  calls.length = 0;
  voice('voice').onclick();
  result(false);
  assert.equal(field.value, 'A B');
  result(true);
  assert.equal(field.value, 'A你好B');
  voice('voice').onclick();
  field.value = 'edited';
  result(true);
  assert.equal(field.value, 'edited');
  assert.deepEqual(calls, []);
});

test('space permissions bind to one pairing, space and declared task, and reject stale prompts', async () => {
  const saved = new Map();
  const storage = {
    getItem: key => saved.get(key) ?? null,
    setItem: (key,value) => saved.set(key,value),
    removeItem: key => saved.delete(key),
  };
  document.documentElement = {dataset:{host:'linux'}};
  const access = new Function('localStorage', `${slice}
    const panel = {taskIds:['daily','news'],querySelector:()=>null};
    return {
      select(device,id) {
        spaceDevice = device;
        selectedSpace = id;
        spacePanels.set(id,panel);
      },
      request: key => spaceAccess(panel,{id:selectedSpace,title:'Demo'},key),
      read: () => accessChoices(selectedSpace),
    };
  `)(storage);
  delete document.documentElement;
  element('spacesDialog').open = true;
  const answer = id => element('spaceAccessButtons').children.find(button=>button.id === id).onclick();
  access.select('phone','one');
  assert.equal(access.request('copy'),true);
  assert.equal(access.request('task:undeclared'),false);
  for (const name of ['camera','microphone','pickFiles','embed:api.example.org']) {
    const prompt = access.request(name);
    answer('onceAccess');
    assert.equal(await prompt,true);
    assert.deepEqual(access.read(),{});
  }
  const location = access.request('location');
  answer('onceAccess');
  assert.equal(await location,true);
  assert.deepEqual(access.read(),{});
  const network = access.request('network:api.example.org');
  answer('allowAccess');
  assert.equal(await network,true);
  assert.equal(access.request('network:api.example.org'),true);
  const sibling = access.request('network:cdn.example.org');
  answer('blockAccess');
  assert.equal(await sibling,false);
  access.select('tablet','one');
  assert.deepEqual(access.read(),{});
  access.select('phone','one');
  assert.deepEqual(access.read(),{'network:api.example.org':'allow','network:cdn.example.org':'block'});
  saved.clear();
  const once = access.request('task:daily');
  answer('onceAccess');
  assert.equal(await once,true);
  assert.deepEqual(access.read(),{});
  const grant = access.request('task:daily');
  answer('allowAccess');
  assert.equal(await grant,true);
  assert.equal(access.request('task:daily'),true);
  const deny = access.request('task:news');
  answer('blockAccess');
  assert.equal(await deny,false);
  assert.deepEqual(access.read(),{'task:daily':'allow','task:news':'block'});
  access.select('tablet','one');
  assert.deepEqual(access.read(),{});
  const stale = access.request('task:daily');
  access.select('phone','two');
  answer('allowAccess');
  element('spaceAccess').onclose();
  assert.equal(await stale,false);
  assert.deepEqual(access.read(),{});
  access.select('phone','one');
  assert.equal(access.request('task:not-listed'),false);
  element('spacesDialog').close();
});

test('a stale browser media grant stops the physical device, including during startup',async()=>{
  let release, stops = 0, visible = true;
  const tracks = [{kind:'audio',stop(){ stops++; }}];
  const navigator = {mediaDevices:{getUserMedia:()=>new Promise(resolve=>{ release=resolve; })}};
  const open = new Function('navigator','window',`${slice}
    spaceAccess=async()=>true;
    return installSpaceDevices;
  `)(navigator,{isSecureContext:true});
  const panel = {}, replies = [];
  const device = open(panel,{id:'one'},{postMessage:msg=>replies.push(msg)},()=>visible);
  const pending = device({type:'media',id:1,microphone:true});
  await tick();
  visible = false;
  panel.stopDevices();
  release({getTracks:()=>tracks});
  await pending;
  assert.equal(stops,1);
  assert.deepEqual(replies,[{type:'readResult',id:1,result:{error:1}}]);
});

test('a failed save can replay its original revision before sending newer edits', async()=>{
  const writes = [], port = {}, panel = new Node(), bundle = {storageRevision:7};
  const start = new Function('save',`${slice}
    api = save;
    return (panel,bundle,port) => {
      spacePanels.set('demo', panel);
      spaceBridge(panel, {id:'demo'},bundle,port);
    };
  `)(async (_,body)=>{
    writes.push(body);
    if (writes.length === 1) throw Error('connection closed');
    return {storageRevision:body.storageRevision+1};
  });
  start(panel,bundle,port);
  const change = value => port.onmessage({data:{type:'storage',storage:[['note',value]]}});
  change('first');
  change('latest');
  await tick();
  assert.equal(panel.unsaved(),true);
  panel.children[0].children.at(-1).onclick();
  assert.equal(await panel.flush(),true);
  assert.equal(panel.unsaved(),false);
  assert.deepEqual(writes.map(w=>[w.storageRevision,w.retry,w.storage[0][1]]),
    [[7,false,'first'],[7,true,'first'],[8,false,'latest']]);
  assert.equal(bundle.storageRevision,9);
});

test('idle and background refresh slow down while ongoing approvals keep the fast cadence', () => {
  const delay = new Function(slice + ';return pollDelay;')();
  assert.equal(delay(false, true), 1200);
  assert.equal(delay(true, true), 1200);
  assert.equal(delay(false, false), 4000);
  assert.equal(delay(true, false), 15000);
});
