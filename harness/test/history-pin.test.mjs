import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory } from '../store/history.mjs';

const say = async (root, role, text) => {
  const pointer = JSON.parse(await readFile(join(root, 'active-session.json'), 'utf8'));
  const manager = SessionManager.open(pointer.path, join(root, 'sessions'), root);
  manager.appendMessage({ role, content: text, timestamp: Date.now() });
};

async function threeSessions(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-pin-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const first = await history.create();
  await say(root, 'user', '第一条');
  const second = await history.create();
  await say(root, 'user', '第二条');
  const third = await history.create();
  await say(root, 'user', '第三条');
  return { root, history, first, second, third };
}

test('a pinned session jumps the queue and goes back when unpinned', async t => {
  const { history, first, second, third } = await threeSessions(t);
  const before = (await history.inventory()).items.map(s => s.id);
  // Main session first, the rest newest first.
  assert.deepEqual(before, [first.id, third.id, second.id]);

  await history.setPinned(second.id, true);
  const after = await history.inventory();
  assert.equal(after.items[0].id, second.id);
  assert.equal(after.items[0].pinned, true);
  assert.equal(after.items[1].id, first.id, 'default session keeps its place among the rest');
  assert.equal(after.items[2].id, third.id);

  await history.setPinned(second.id, false);
  assert.deepEqual((await history.inventory()).items.map(s => s.id), before);
});

test('two pins keep the order they were pinned in', async t => {
  const { history, first, second, third } = await threeSessions(t);
  await history.setPinned(second.id, true);
  await history.setPinned(third.id, true);
  const items = (await history.inventory()).items;
  assert.deepEqual(items.map(s => s.id), [third.id, second.id, first.id]);
  assert.equal(items.filter(s => s.pinned).length, 2);
});

test('pinning changes nothing about the session itself', async t => {
  const { history, second } = await threeSessions(t);
  const before = (await history.inventory()).items.find(s => s.id === second.id);
  await history.setPinned(second.id, true);
  const after = (await history.inventory()).items.find(s => s.id === second.id);
  assert.equal(after.title, before.title);
  assert.equal(after.kind, before.kind);
  assert.equal(after.updatedAt, before.updatedAt);
  assert.equal(after.messageCount, before.messageCount);
  assert.equal(after.isDefault, before.isDefault);
});

test('deleting a pinned session drops its pin', async t => {
  const { root, history, second } = await threeSessions(t);
  await history.setPinned(second.id, true);
  await history.remove(second.id);
  const index = JSON.parse(await readFile(join(root, 'session-history.json'), 'utf8'));
  assert.deepEqual(index.pinned || [], []);
  assert.ok(!(await history.inventory()).items.some(s => s.id === second.id));
});

test('an unknown or malformed id is refused', async t => {
  const { history } = await threeSessions(t);
  await assert.rejects(() => history.setPinned('no-such-session', true), /SESSION_NOT_FOUND/);
  await assert.rejects(() => history.setPinned('../escape', true), /SESSION_NOT_FOUND/);
});
