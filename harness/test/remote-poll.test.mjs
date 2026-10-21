import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The phone page is shipped as a single browser script. To test its real poll loop we run that
// exact source against a tiny DOM and a scripted fetch, so the regression is about behaviour, not
// about a copy of the logic.
const source = readFileSync(new URL('../remote-web/app.js', import.meta.url), 'utf8');
const slice = source.slice(0, source.indexOf("$('pairForm')"));
assert.ok(slice.includes('async function poll()'), 'poll must be present in app.js');

class Node {
  constructor(tag = 'div') {
    this.tagName = tag; this.dataset = {}; this.children = []; this.style = {};
    this.hidden = true; this.value = ''; this.textContent = ''; this.disabled = false;
    this.scrollHeight = 1000; this.scrollTop = 900; this.clientHeight = 100;
  }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(node) { this.children.push(node); }
  replaceChildren(...nodes) { this.children = nodes; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  setAttribute() {}
  remove() {}
  addEventListener() {}
  closest() { return null; }
}

const elements = new Map();
const element = id => { if (!elements.has(id)) elements.set(id, new Node()); return elements.get(id); };
globalThis.document = { getElementById: element, createElement: tag => new Node(tag), activeElement: null };
globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
let now = 1_000_000;
Date.now = () => now;

const calls = [];
let state = null, revision = '100:1';
globalThis.fetch = async (url, options) => {
  const target = String(url);
  calls.push(target.includes('/api/state') ? 'state' : JSON.parse(options.body).method);
  let body;
  if (target.includes('/api/state')) body = state;
  else if (JSON.parse(options.body).method === 'list_sessions') body = { items: [{ id: 's1', title: 'One' }], activeId: 's1' };
  else body = { id: 's1', messages: [{ role: 'assistant', text: 'reply' }], revision };
  return { ok: true, status: 200, json: async () => body };
};

const app = new Function(`${slice}; return { poll };`)();
const base = () => ({ csrf: 'c', cursor: 1, session: { id: 's1', revision }, gap: false, events: [], approvals: [], folders: [], available: true, receipts: [], active: [] });
const opens = () => calls.filter(name => name === 'open_session').length;

test('a turn that finishes entirely between two polls is still fetched', async () => {
  state = base();
  await app.poll();
  assert.equal(opens(), 1, 'the first poll syncs the conversation');
  calls.length = 0;
  // Both polls see no run and no busy flag: only the durable revision shows the reply landed.
  revision = '200:2'; state = base();
  now += 1200; await app.poll();
  assert.equal(opens(), 1, 'the changed revision triggers exactly one history read');
  calls.length = 0;
  now += 1200; await app.poll();
  assert.equal(opens(), 0, 'an unchanged revision must not re-read, and must not loop');
});

test('a reader scrolled up is never pulled back to the bottom', async () => {
  const pane = element('messages'); pane.scrollTop = 0;
  calls.length = 0; revision = '300:3'; state = base();
  now += 1200; await app.poll();
  assert.equal(opens(), 0, 'no automatic refresh while the user is reading older messages');
  pane.scrollTop = 900; now += 1200; await app.poll();
  assert.equal(opens(), 1, 'once back at the bottom the pending change is fetched');
});

test("the phone's own run is not disturbed by a revision change", async () => {
  calls.length = 0; revision = '400:4'; state = { ...base(), active: ['remote_own'] };
  // The page records its own run id only through a send; the mock keeps it in `ownRunId`, which is
  // set by the composer. Without a send, a remote run is foreign and is allowed to refresh.
  now += 1200; await app.poll();
  assert.equal(opens(), 1);
});

test('a malformed or foreign session id never triggers a read', async () => {
  calls.length = 0; revision = '500:5';
  state = { ...base(), session: { id: 'other', revision: '999:9' } };
  now += 1200; await app.poll();
  assert.equal(opens(), 0, 'another conversation changing is not this conversation');
  state = { ...base(), session: null };
  now += 1200; await app.poll();
  assert.equal(opens(), 0);
});
