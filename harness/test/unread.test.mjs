import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory } from '../store/history.mjs';

const settle = () => new Promise(resolve => setTimeout(resolve, 5));

/// Append one message to the active session file. Use a real Date for timestamp: read times are wall clock.
async function say(root, role, text) {
  const pointer = JSON.parse(await readFile(join(root, 'active-session.json'), 'utf8'));
  const manager = SessionManager.open(pointer.path, join(root, 'sessions'), root);
  manager.appendMessage({ role, content: text, timestamp: Date.now() });
}

test('a conversation with anything new counts once, not once per reply', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-unread-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const chat = await history.create();

  // A fresh session with no replies must not show a dot.
  assert.equal(await history.unreadTotal(), 0);
  assert.equal((await history.list()).items.find(s => s.id === chat.id).unread, 0);

  // The user's own words don't count: only that one reply → 1.
  await say(root, 'user', '你好');
  await say(root, 'assistant', '在的');
  assert.equal(await history.unreadTotal(), 1);

  // Three more replies in the same task: must not add up to 4, still one thing.
  await say(root, 'assistant', '第二句');
  await say(root, 'assistant', '第三句');
  await say(root, 'assistant', '第四句');
  assert.equal(await history.unreadTotal(), 1);
  assert.equal((await history.list()).items.find(s => s.id === chat.id).unread, 1);

  // Opening a session = seeing it, resets to zero.
  await history.open(chat.id, true);
  assert.equal(await history.unreadTotal(), 0);

  // Only the user's own words afterwards must not light it again.
  await say(root, 'user', '嗯');
  assert.equal(await history.unreadTotal(), 0);

  // A reply counts again.
  await settle();
  await say(root, 'assistant', '新回复');
  assert.equal(await history.unreadTotal(), 1);
});

test('unread counts conversations, and the count survives a restart', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-unread-multi-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const first = await history.create();
  await say(root, 'assistant', 'a1');
  await say(root, 'assistant', 'a2');
  const second = await history.create();
  await say(root, 'assistant', 'b1');
  await history.open(second.id, true);

  // Second session read, first still has content: one session unread → 1, not 2 replies.
  assert.equal(await history.unreadTotal(), 1);

  // A third session: across sessions, two unread sessions = 2.
  const third = await history.create();
  await say(root, 'assistant', 'c1');
  assert.equal(await history.unreadTotal(), 2);

  // A new instance reads the same dir: read position is on disk, not memory.
  assert.equal(await new SessionHistory(root).unreadTotal(), 2);
  assert.equal((await history.list()).items.find(s => s.id === first.id).unread, 1);
  assert.equal((await history.list()).items.find(s => s.id === third.id).unread, 1);
});

test('reading without activating does not mark anything read', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-unread-preview-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const chat = await history.create();
  await say(root, 'assistant', '等着你看');
  assert.equal(await history.unreadTotal(), 1);
  // Sidebar previews and background cleanup use this path; must not clear unread.
  await history.open(chat.id, false);
  assert.equal(await history.unreadTotal(), 1);
});

test('a conversation that was never opened does not count all of its old history', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-unread-legacy-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const chat = await history.create();
  // Simulate an old session from before the upgrade: no readAt, hundreds of turns.
  for (let i = 0; i < 40; i += 1) await say(root, 'assistant', `旧回复 ${i}`);
  // Never read = unread, but one slot, not 40.
  assert.equal(await history.unreadTotal(), 1);
  await history.open(chat.id, true);
  assert.equal(await history.unreadTotal(), 0);
});
