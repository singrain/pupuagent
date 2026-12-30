import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = readFileSync(new URL('../remote/remote-web/markdown.js', import.meta.url), 'utf8') + '\n' + readFileSync(new URL('../remote/remote-web/boards.js', import.meta.url), 'utf8');
const themeSource = readFileSync(new URL('../remote/remote-web/boards-theme.js', import.meta.url), 'utf8');
const style = readFileSync(new URL('../remote/remote-web/boards.css', import.meta.url), 'utf8');
const pageHtml = readFileSync(new URL('../remote/remote-web/boards.html', import.meta.url), 'utf8');

class El {
  constructor(tag = 'div') {
    this.tagName = tag.toLowerCase();
    this.children = [];
    this.parent = null;
    this.className = '';
    this._text = '';
    this.dataset = {};
    this.style = {};
    this.hidden = false;
    this.value = '';
    this.type = '';
    this.required = false;
    this.open = false;
    this.disabled = false;
    this.readOnly = false;
    this.placeholder = '';
  }
  setAttribute(key, value) { this[key] = value; }
  get textContent() { return this._text; }
  set textContent(value) { this._text = String(value); this.children = []; }
  append(...nodes) {
    for (const node of nodes) {
      if (!node) continue;
      node.parent = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes) {
    for (const node of this.children) node.parent = null;
    this.children = [];
    this.append(...nodes);
  }
  prepend(...nodes) {
    for (const node of nodes.reverse()) {
      node.parent = this;
      this.children.unshift(node);
    }
  }
  before(node) {
    if (!this.parent) return;
    const index = this.parent.children.indexOf(this);
    node.parent = this.parent;
    this.parent.children.splice(index, 0, node);
  }
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() {}
  select() {}
  querySelector(selector) { return query(this, selector); }
}

function walk(root, fn, out = []) {
  for (const child of root.children) {
    fn(child, out);
    walk(child, fn, out);
  }
  return out;
}
function label(node) {
  return (node._text || '') + node.children.map(label).join('');
}
function query(root, selector) {
  if (selector.startsWith('#')) return byId.get(selector.slice(1)) || null;
  return walk(root, (node, out) => { if (node.tagName === selector) out.push(node); })[0] || null;
}
let byId;

function board(state = 'linked') {
  return {
    id: 'b1', title: 'AI news', name: '小明', peer: '小红', side: 0, state,
    agent: true, peerAgent: true, mine: { rev: 0, cards: [] }, other: { rev: 0, cards: [] },
    drafts: [], ack: 0, last: Date.now(), code: null, candidate: null, expires: null,
  };
}

async function boot(state, { search = '' } = {}) {
  byId = new Map();
  const root = new El('body');
  for (const id of ['title', 'rail-lede', 'rail-label', 'issue-date', 'stats', 'status', 'network', 'create', 'join', 'notice']) {
    const el = new El('span');
    byId.set(id, el);
    root.append(el);
  }
  const nav = new El('nav'), main = new El('main'), dialog = new El('dialog'), form = new El('form');
  dialog.append(form);
  root.append(nav, main, dialog);
  const document = {
    documentElement: { dataset: { host: 'linux' }, lang: '' },
    title: '',
    createElement: tag => new El(tag),
    querySelector: selector => {
      if (selector.startsWith('#')) return byId.get(selector.slice(1)) || null;
      return walk(root, (node, out) => { if (node.tagName === selector) out.push(node); })[0] || null;
    },
  };
  let view = structuredClone(state);
  if (!('defaultName' in view)) view.defaultName = '小明';
  let seq = 1;
  const calls = [];
  const replaced = [];
  globalThis.document = document;
  Object.defineProperty(globalThis, 'location', {
    value: { search, pathname: '/boards' },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'history', {
    value: { replaceState: (...args) => replaced.push(args) },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null }, configurable: true });
  globalThis.setInterval = () => 0;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target === '/localization.json') return { ok: true, json: async () => ({}) };
    if (target === '/api/boards' && !options.method) return { ok: true, json: async () => ({ csrf: 'c' }) };
    if (target === '/api/boards') {
      const body = JSON.parse(options.body);
      calls.push(body);
      if (body.action === 'remove') view.boards = view.boards.filter(item => item.id !== body.id);
      if (body.action === 'unlink') {
        view.boards = view.boards.map(item => item.id === body.id ? { ...item, state: 'archived' } : item);
      }
      if (body.action === 'create') {
        view.boards.push({ ...board('local'), id: 'new' + (++seq), title: body.title, name: body.name,
          peer: '', peerAgent: false, agent: body.agent !== false });
        view.defaultName = body.name;
      }
      if (body.action === 'join') {
        view.boards.push({ ...board('joining'), id: 'join' + (++seq), title: 'Joined', name: body.name,
          peer: '小红', peerAgent: true, agent: body.agent !== false });
        view.defaultName = body.name;
      }
      if (body.action === 'profile') {
        view.boards = view.boards.map(item => item.id === body.id ? { ...item, name: body.name } : item);
        view.defaultName = body.name;
      }
      if (body.action === 'agent') {
        view.boards = view.boards.map(item => item.id === body.id ? { ...item, agent: body.enabled } : item);
      }
      if (body.action === 'read-mention') {
        view.boards = view.boards.map(item => item.id === body.id ? {
          ...item, inbox: { ...(item.inbox || { unread: [], decisions: [] }),
            unread: (item.inbox?.unread || []).filter(entry => entry.key !== body.key) },
        } : item);
      }
      if (body.action === 'mention-decision') {
        view.boards = view.boards.map(item => item.id === body.id ? {
          ...item, allowPeerMentions: body.choice === 'always' ? true : item.allowPeerMentions,
          inbox: { ...(item.inbox || { unread: [], decisions: [] }),
            decisions: (item.inbox?.decisions || []).filter(entry => entry.key !== body.key) },
        } : item);
      }
      if (body.action === 'mention-policy') {
        view.boards = view.boards.map(item => item.id === body.id ? { ...item, allowPeerMentions: body.auto } : item);
      }
      if (body.action === 'delete') {
        view.boards = view.boards.map(item => {
          if (item.id !== body.id) return item;
          const all = [...item.mine.cards, ...item.other.cards];
          const removed = new Set([body.cardId]);
          let grew = true;
          while (grew) {
            grew = false;
            for (const c of all) {
              if (c.reply && removed.has(c.reply) && !removed.has(c.id)) {
                removed.add(c.id); grew = true;
              }
            }
          }
          return { ...item,
            mine: { ...item.mine, rev: item.mine.rev + 1,
              cards: item.mine.cards.filter(c => !removed.has(c.id)) },
            drafts: item.drafts.filter(d => !d.reply || !removed.has(d.reply)) };
        });
      }
      return { ok: true, json: async () => structuredClone(view) };
    }
    throw Error('unexpected fetch ' + target);
  };
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  await new AsyncFunction(source)();
  return { root, main, dialog, calls, replaced, view: () => view, click: id => byId.get(id).onclick() };
}

function inputs(root) {
  return walk(root, (node, out) => { if (node.tagName === 'input' || node.tagName === 'textarea') out.push(node); });
}
function formOf(dialog) {
  return walk(dialog, (node, out) => { if (node.tagName === 'form') out.push(node); })[0];
}
function submit(dialog) {
  return formOf(dialog).onsubmit({ preventDefault() {} });
}

test('Markdown on cards and replies keeps arbitrary HTML inert', async () => {
  const cards = [
    {id:'root',at:1,body:'**Hello** <img src=x>',reply:null,agent:false,pin:false},
    {id:'reply',at:2,body:'`reply` [bad](javascript:alert)',reply:'root',agent:true,pin:false},
  ];
  const page = await boot({enabled:true,internet:false,url:null,lan:true,defaultName:'小明',
    boards:[{...board('linked'),mine:{rev:1,cards},other:{rev:0,cards:[]}}]});
  const nodes = walk(page.main,(node,out)=>out.push(node));
  assert.ok(nodes.some(n=>n.tagName==='strong' && label(n)==='Hello'));
  assert.ok(nodes.some(n=>n.tagName==='code' && label(n)==='reply'));
  assert.ok(!nodes.some(n=>n.tagName==='img' && n.src==='x' || n.href?.startsWith('javascript:')));
});

test('delete lives inside edit with confirmation; peer cards cannot be edited or deleted', async () => {
  const root = { id: 'mine-root', at: 1, body: 'Mine root', reply: null, agent: false, pin: false };
  const reply = { id: 'mine-reply', at: 2, body: 'Mine reply', reply: 'mine-root', agent: false, pin: false };
  const peer = { id: 'peer-root', at: 3, body: 'Peer root', reply: null, agent: false, pin: false };
  const peerReply = { id: 'peer-reply', at: 4, body: 'Peer reply', reply: 'peer-root', agent: false, pin: false };
  const state = { enabled: true, internet: false, url: null, lan: true, defaultName: '小明',
    boards: [{ ...board('linked'),
      mine: { rev: 1, cards: [root, reply] }, other: { rev: 1, cards: [peer, peerReply] } }] };
  const page = await boot(state);
  const articles = walk(page.main, (node, out) => { if (node.tagName === 'article') out.push(node); });
  const mineArticle = articles.find(card => label(card).includes('Mine root'));
  const peerArticle = articles.find(card => label(card).includes('Peer root'));
  assert.equal(button(mineArticle, '删除'), undefined, 'no standalone delete on own cards');
  assert.equal(button(peerArticle, '编辑'), undefined, 'peer cards have no edit');
  assert.equal(button(peerArticle, '删除'), undefined, 'peer cards have no delete');
  const editButtons = walk(mineArticle, (node, out) => {
    if (node.tagName === 'button' && label(node) === '编辑') out.push(node);
  });
  assert.equal(editButtons.length, 2, 'own root and own reply both offer edit');

  editButtons[1].onclick();
  assert.equal(page.dialog.open, true);
  assert.match(label(page.dialog), /它后面的回复也会一起隐藏/);
  assert.ok(button(formOf(page.dialog), '删除'));
  button(formOf(page.dialog), '取消').onclick();
  assert.equal(page.dialog.open, false);

  editButtons[0].onclick();
  assert.equal(page.dialog.open, true);
  assert.match(label(page.dialog), /编辑/);
  assert.match(label(page.dialog), /下面的回复也会一起隐藏/);
  assert.ok(button(formOf(page.dialog), '保存'));
  const del = button(formOf(page.dialog), '删除');
  assert.equal(del.className, 'danger');
  await del.onclick();
  assert.equal(page.dialog.open, true, 'first click arms deletion only');
  assert.match(label(del), /再点一次确认/);
  assert.ok(!page.calls.some(call => call.action === 'delete'));
  await del.onclick();
  assert.equal(page.dialog.open, false);
  assert.deepEqual(page.calls.at(-1), { action: 'delete', id: 'b1', cardId: 'mine-root' });
  const after = page.view().boards[0];
  assert.deepEqual(after.mine.cards.map(card => card.id), []);
  assert.deepEqual(after.other.cards.map(card => card.id), ['peer-root', 'peer-reply']);
  assert.ok(page.replaced.length === 0);
});

test('own Pupu card edit dialog is read-only and offers delete inside', async () => {
  const agentCard = { id: 'agent-1', at: 5, body: 'Pupu note', reply: null, agent: true, pin: false };
  const page = await boot({
    enabled: true, internet: false, url: null, lan: true, defaultName: '小明',
    boards: [{ ...board('linked'), mine: { rev: 1, cards: [agentCard] }, other: { rev: 0, cards: [] } }],
  });
  const article = walk(page.main, (node, out) => { if (node.tagName === 'article') out.push(node); })[0];
  assert.equal(button(article, '删除'), undefined);
  const edit = button(article, '编辑');
  assert.ok(edit);
  edit.onclick();
  assert.match(label(page.dialog), /Pupu 发布的卡片不能修改内容，可以删除/);
  const fields = inputs(page.dialog);
  const body = fields.find(input => input.tagName === 'textarea');
  assert.equal(body.readOnly, true);
  assert.equal(fields.find(input => input.type === 'checkbox').disabled, true);
  assert.equal(button(formOf(page.dialog), '保存'), undefined);
  assert.ok(button(formOf(page.dialog), '删除'));
});

test('shared space opens create or join directly from the space menu query', async () => {
  for (const dialog of ['create', 'join']) {
    const page = await boot(
      { enabled: false, internet: false, url: null, lan: false, boards: [], defaultName: '小明' },
      { search: `?dialog=${dialog}` },
    );
    assert.equal(page.dialog.open, true, `${dialog} dialog opens once`);
    const fields = inputs(page.dialog);
    assert.equal(fields[0].value, '小明');
    assert.equal(page.replaced.length, 1, 'query is stripped so reload does not reopen');
    assert.equal(page.replaced[0][2], '/boards');
  }
  assert.match(source, /tr\('共享空间'\)/);
  assert.doesNotMatch(source, /共享看板/);
});

test('macOS in-app Shared space loads only the loopback boards page', () => {
  const swift = readFileSync(
    new URL('../../macos/Runner/PupuSpaceView.swift', import.meta.url),
    'utf8',
  );
  const mainSwift = readFileSync(
    new URL('../../macos/Runner/MainFlutterWindow.swift', import.meta.url),
    'utf8',
  );
  const remote = readFileSync(
    new URL('../remote/remote.mjs', import.meta.url),
    'utf8',
  );
  const plist = readFileSync(
    new URL('../../macos/Runner/Info.plist', import.meta.url),
    'utf8',
  );
  assert.match(swift, /args\["webURL"\]/);
  assert.match(swift, /url\.host == "127\.0\.0\.1"/);
  assert.match(swift, /url\.path == "\/boards"/);
  assert.match(swift, /if let entry = webEntryURL/);
  assert.match(swift, /webEntryURL != nil, navigationAction\.sourceFrame\.isMainFrame,[\s\S]*?navigationAction\.navigationType == \.linkActivated[\s\S]*?spaceAction\(\["type": "external"/);
  assert.match(swift, /url\.host == entry\.host, url\.port == entry\.port/);
  assert.match(swift, /static func setTheme/);
  assert.match(swift, /pupu-theme/);
  assert.match(swift, /permissionsButton\.isHidden = !detached \|\| webEntryURL != nil/);
  assert.match(mainSwift, /case "setSpaceTheme"/);
  assert.match(mainSwift, /let webURL = args\["webURL"\] as\? String/);
  assert.match(mainSwift, /!path\.isEmpty \|\| !webURL\.isEmpty/);
  assert.match(remote, /'\/boards-theme\.js'/);
  assert.match(plist, /NSAllowsLocalNetworking/);
});

function button(nodes, text) {
  return walk(nodes, (node, out) => {
    if (node.tagName === 'button' && label(node).includes(text)) out.push(node);
  })[0];
}

test('create and join forms default this side’s Pupu participation on', async () => {
  for (const joining of [false, true]) {
    const page = await boot({ enabled: true, internet: false, url: null, lan: true, boards: [], defaultName: '小明' });
    page.click(joining ? 'join' : 'create');
    assert.equal(page.dialog.open, true);
    assert.match(label(page.dialog), /直接发布留言/);
    const fields = inputs(page.dialog);
    assert.equal(fields.find(input => input.type === 'checkbox').checked, true);
    const textFields = fields.filter(input => input.type !== 'checkbox');
    assert.equal(textFields[0].value, '小明');
    if (joining) textFields[1].value = 'pupu1.example';
    else textFields[1].value = '新刊';
    await submit(page.dialog);
    assert.equal(page.dialog.open, false);
    const sent = page.calls.find(call => call.action === (joining ? 'join' : 'create'));
    assert.equal(sent.agent, true);
    assert.equal(sent.name, '小明');
    assert.equal(page.view().boards.length, 1);
  }
});

test('pin is offered on top-level cards, replies, and reply edits', async () => {
  const state = {
    enabled: true, internet: false, url: null, lan: true,
    boards: [{
      ...board('linked'),
      mine: { rev: 1, cards: [
        { id: 'a', at: Date.now(), body: 'root topic', pin: true, reply: null, agent: false },
        { id: 'r', at: Date.now() + 1, body: 'a reply', pin: true, reply: 'a', agent: false },
      ] },
    }],
  };
  const page = await boot(state);
  const replyButton = walk(page.main, (node, out) => {
    if (node.tagName === 'button' && label(node) === '回复') out.push(node);
  })[0];
  replyButton.onclick();
  assert.match(label(page.dialog), /置顶/);
  const checkbox = inputs(page.dialog).find(input => input.type === 'checkbox');
  assert.ok(checkbox);
  assert.equal(checkbox.checked, false);
  page.dialog.close();
  const write = button(page.main, '写卡片');
  write.onclick();
  assert.match(label(page.dialog), /置顶/);
  assert.ok(inputs(page.dialog).find(input => input.type === 'checkbox'));
});

test('cards credit the human name and the corresponding Pupu name separately', async () => {
  const state = {
    enabled: true, internet: false, url: null, lan: true,
    boards: [{
      ...board('linked'),
      mine: { rev: 2, cards: [
        { id: 'h1', at: Date.now(), body: 'human note', pin: false, reply: null, agent: false },
        { id: 'p1', at: Date.now() + 1, body: 'pupu draft', pin: false, reply: null, agent: true },
      ] },
      other: { rev: 1, cards: [
        { id: 'h2', at: Date.now() + 2, body: 'peer note', pin: false, reply: null, agent: false },
        { id: 'p2', at: Date.now() + 3, body: 'peer pupu', pin: false, reply: null, agent: true },
      ] },
    }],
  };
  const page = await boot(state);
  const text = label(page.main);
  assert.match(text, /我：小明/);
  assert.match(text, /对方：小红/);
  assert.match(text, /小明 · Pupu/);
  assert.match(text, /小红 · Pupu/);
});

test('replies are grouped inside the root card with drafts, collapse, and reply-to context', async () => {
  const now = Date.now();
  const card = (id, at, body, reply, agent = false) => ({ id, at, body, reply, agent, pin: false });
  const replies = [1, 2, 3, 4, 5].map(i => card('r' + i, now - 5000 + i * 100, 'reply ' + i, 'a'));
  replies[0].pin = true;
  const state = {
    enabled: true, internet: false, url: null, lan: true,
    boards: [{
      ...board('linked'),
      mine: { rev: 5, cards: [
        card('b', now - 9000, 'topic B', null),
        card('a', now - 6000, 'topic A', null),
        replies[0], replies[1], card('r6', now - 4300, 'nested response', 'r1'),
      ] },
      other: { rev: 3, cards: [replies[2], replies[3], replies[4]] },
      drafts: [
        { id: 'd-reply', body: 'pupu threaded draft', reply: 'a' },
        { id: 'd-loose', body: 'pupu loose draft' },
      ],
    }],
  };
  const page = await boot(state);
  const articles = walk(page.main, (node, out) => { if (node.tagName === 'article') out.push(node); });
  assert.equal(articles.length, 2, 'only two root topics are cards');
  assert.match(label(articles[0]), /topic A/);
  assert.match(label(articles[1]), /topic B/);
  assert.match(label(articles[0]), /6 条回复/);
  assert.match(label(articles[0]), /nested response/);
  assert.match(label(articles[0]), /回复 小明/);
  assert.match(label(articles[0]), /pupu threaded draft/);
  assert.match(label(articles[0]), /reply 1/, 'pinned replies stay visible while older unpinned replies collapse');
  assert.match(label(articles[0]), /置顶/);
  assert.doesNotMatch(label(articles[0]), /reply 2/, 'older unpinned replies are hidden');
  assert.match(label(page.main), /pupu loose draft/);
  const expand = button(page.main, '展开其余');
  assert.match(label(expand), /2 条回复/);
  expand.onclick();
  const expanded = walk(page.main, (node, out) => { if (node.tagName === 'article') out.push(node); })[0];
  assert.match(label(expanded), /reply 1/);
  assert.match(label(expanded), /reply 2/);
  assert.match(label(expanded), /reply 5/);
  const collapse = button(expanded, '收起回复');
  assert.ok(collapse);
  collapse.onclick();
  const collapsed = label(walk(page.main, (node, out) => { if (node.tagName === 'article') out.push(node); })[0]);
  assert.match(collapsed, /reply 1/, 'pinned replies remain visible after collapsing');
  assert.doesNotMatch(collapsed, /reply 2/);
});

test('shared space page has dark and light themes and follows the client', () => {
  assert.match(style, /color-scheme:dark/);
  assert.match(style, /:root\[data-theme="light"\]\{[\s\S]*?color-scheme:light/);
  assert.match(style, /--serif:/);
  assert.match(style, /--gold:/);
  assert.match(style, /article\.card/);
  assert.match(style, /--teal:/);
  assert.doesNotMatch(style, /prefers-color-scheme:light/);
  assert.match(pageHtml, /src="\/pupu-paper\.png"/, 'dark header uses the white Pupu mark');
  assert.match(pageHtml, /src="\/pupu-ink\.png"/, 'light header uses the dark Pupu mark');
  assert.match(pageHtml, /class="wordmark"/, 'header reuses the rounded Pupu wordmark');
  assert.match(pageHtml, /<script src="\/boards-theme\.js"><\/script>\s*<link rel="stylesheet" href="\/boards\.css">/);
  assert.match(style, /:root\[data-theme="light"\] \.brand img\.brand-dark\{display:none\}/);
  assert.doesNotMatch(style, /brightness\(0\) invert\(1\)/, 'mark keeps its dark eyes visible');
});

test('cards flow in independent columns so a tall thread never leaves a blank row', () => {
  assert.match(style, /\.cards-grid\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\);gap:18px;align-items:start\}/);
  assert.match(style, /\.cards-column\{display:flex;flex-direction:column;gap:18px;min-width:0\}/);
  assert.match(style, /@media\(max-width:980px\)\{[\s\S]*?\.cards-grid\{display:flex;flex-direction:column;gap:18px\}[\s\S]*?\.cards-column\{display:contents\}/);
  assert.match(source, /box\.style\.order=String\(index\)/, 'mobile columns must restore card order');
});

test('shared space theme script follows query, system changes, and client events', async () => {
  let dark = true, mediaChange, themeEvent;
  const root = { dataset: {}, style: {} };
  const win = {
    matchMedia: () => ({ get matches() { return dark; }, addEventListener: (_, fn) => { mediaChange = fn; } }),
    addEventListener: (name, fn) => { if (name === 'pupu-theme') themeEvent = fn; },
  };
  globalThis.window = win;
  globalThis.document = { documentElement: root };
  Object.defineProperty(globalThis, 'location', { value: { search: '?theme=light' }, configurable: true });
  await new Function(themeSource)();
  assert.equal(root.dataset.theme, 'light');
  assert.equal(root.style.colorScheme, 'light');
  win.pupuSharedTheme.apply('system');
  assert.equal(root.dataset.theme, 'dark');
  dark = false;
  mediaChange();
  assert.equal(root.dataset.theme, 'light', 'system mode listens to appearance changes');
  themeEvent({ detail: 'dark' });
  assert.equal(root.dataset.theme, 'dark', 'client can switch live');
  delete globalThis.window;
});

test('composer @ picker sends structured mentions and cards render all four roles', async () => {
  const now = Date.now();
  const state = { enabled: true, internet: false, url: null, lan: true,
    boards: [{ ...board('linked'),
      mine: { rev: 1, cards: [{ id: 'm1', at: now, body: 'mine', reply: null, agent: false, pin: false,
        mentions: [{ side: 1, role: 'human' }, { side: 0, role: 'pupu' }] }] },
      other: { rev: 1, cards: [{ id: 'p1', at: now + 1, body: 'peer', reply: null, agent: true, pin: false,
        mentions: [{ side: 0, role: 'human' }, { side: 1, role: 'pupu' }] }] },
    }] };
  const page = await boot(state);
  const text = label(page.main);
  assert.match(text, /@小红/);
  assert.match(text, /@小明 · Pupu/);
  assert.match(text, /@小明/);
  assert.match(text, /@小红 · Pupu/);

  button(page.main, '写卡片').onclick();
  assert.equal(page.dialog.open, true);
  const root = formOf(page.dialog);
  const chips = walk(root, (node, out) => {
    if (node.tagName === 'button' && node.className.includes('mention-choice')) out.push(node);
  });
  assert.deepEqual(chips.map(label), ['@小明 · Pupu', '@小红', '@小红 · Pupu']);
  const peerPupu = chips.find(chip => label(chip) === '@小红 · Pupu');
  peerPupu.onclick();
  assert.match(peerPupu.className, /active/);
  const textarea = inputs(root).find(node => node.tagName === 'textarea');
  textarea.value = 'hello @peer pupu';
  await submit(page.dialog);
  const write = page.calls.find(call => call.action === 'write');
  assert.ok(write);
  assert.deepEqual(write.mentions, ['peer-pupu']);
});

test('mention tips jump to the nested reply, mark it read, and approval actions work', async () => {
  const now = Date.now();
  const card = (id, at, body, reply) => ({ id, at, body, reply, agent: false, pin: false });
  const replies = [1, 2, 3, 4, 5].map(i => card('r' + i, now + i, 'reply ' + i, 'root'));
  replies[4].mentions = [{ side: 0, role: 'human' }];
  const peerRoot = card('peer-root', now, 'peer topic', null);
  peerRoot.mentions = [{ side: 0, role: 'pupu' }];
  const state = { enabled: true, internet: false, url: null, lan: true,
    boards: [{ ...board('linked'),
      mine: { rev: 2, cards: [card('root', now - 10, 'topic', null), ...replies] },
      other: { rev: 1, cards: [peerRoot] },
      inbox: {
        unread: [{ key: 'r5-key', cardId: 'r5', rootId: 'root', at: now + 5, preview: 'reply 5', fromName: '小红', fromRole: 'human' }],
        decisions: [{ key: 'peer-key', cardId: 'peer-root', rootId: 'peer-root', at: now, preview: 'peer topic', fromName: '小红', fromRole: 'human', kind: 'approval', canApprove: true }],
      },
    }] };
  const page = await boot(state);
  const tips = walk(page.main, (node, out) => { if (node.className.includes('mention-tip')) out.push(node); });
  const unreadTip = tips.find(node => node.className.includes('unread'));
  assert.ok(unreadTip);
  assert.match(label(unreadTip), /小红/);
  unreadTip.onclick();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(page.calls.some(call => call.action === 'read-mention' && call.key === 'r5-key'));
  // The old reply is nested; the click expands the collapsed thread and highlights it.
  assert.match(label(page.main), /reply 5/);
  const highlighted = walk(page.main, (node, out) => {
    if (node.dataset?.cardId === 'r5' && node.className.includes('highlight')) out.push(node);
  });
  assert.equal(highlighted.length, 1);

  // Approval actions are available on the decision row.
  const allow = button(page.main, '允许回复');
  assert.ok(allow);
  await allow.onclick();
  assert.ok(page.calls.some(call => call.action === 'mention-decision' && call.key === 'peer-key' && call.choice === 'approve'));
  assert.equal(button(page.main, '允许回复'), undefined);
});

test('board settings can always allow peer users to mention my Pupu', async () => {
  const page = await boot({
    enabled: true, internet: false, url: null, lan: true,
    boards: [{ ...board('linked'), allowPeerMentions: false, inbox: { unread: [], decisions: [] } }],
  });
  button(page.main, '看板设置').onclick();
  assert.equal(page.dialog.open, true);
  const row = walk(page.dialog, (node, out) => {
    if (node.tagName === 'label' && label(node).includes('允许对方用户直接 @ 我的 Pupu')) out.push(node);
  })[0];
  assert.ok(row);
  const checkbox = walk(row, (node, out) => { if (node.tagName === 'input') out.push(node); })[0];
  assert.equal(checkbox.checked, false);
  checkbox.checked = true;
  await submit(page.dialog);
  assert.ok(page.calls.some(call => call.action === 'mention-policy' && call.auto === true));
  assert.equal(page.view().boards[0].allowPeerMentions, true);
});

for (const state of ['linked', 'local']) {
  test(`board settings deletes a ${state} board after a second confirmation click`, async () => {
    const page = await boot({
      enabled: true, internet: false, url: null, lan: true, boards: [board(state)],
    });
    const settings = button(page.main, '看板设置');
    assert.ok(settings);
    settings.onclick();
    assert.equal(page.dialog.open, true);
    assert.match(label(page.dialog), /参与成员/);
    assert.match(label(page.dialog), /同步与连接/);
    assert.match(label(page.dialog), /对方：小红/);
    assert.match(label(page.dialog), /对方的 Pupu：参与中/);
    assert.equal(inputs(page.dialog).find(input => input.type === 'checkbox').checked, true,
      'existing board shows Pupu participation on by default');
    const remove = button(page.dialog, '删除');
    assert.ok(remove, 'delete is available for linked boards too');
    if (state === 'linked') assert.ok(button(page.dialog, '解除关联'));
    await remove.onclick();
    assert.equal(remove.textContent, '再点一次确认');
    assert.ok(!page.calls.some(call => call.action === 'remove'), 'first click only arms deletion');
    await remove.onclick();
    assert.ok(page.calls.some(call => call.action === 'remove'));
    assert.equal(page.view().boards.length, 0);
    assert.equal(page.dialog.open, false);
  });
}
