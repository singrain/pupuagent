import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory } from '../store/history.mjs';
import { sessionSummaries } from '../agent/session-summary.mjs';

const say = async (root, role, text) => {
  const pointer = JSON.parse(await readFile(join(root, 'active-session.json'), 'utf8'));
  const manager = SessionManager.open(pointer.path, join(root, 'sessions'), root);
  manager.appendMessage({ role, content: text, timestamp: Date.now() });
};

/// The new lightweight scan must give the same list as per-session full parsing.
///
/// Replacing SessionManager.list (which read every session whole) is only worth it if
/// titles, times and counts stay right: compare real files.
test('the light summary says the same thing as the full read', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-summary-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const directory = join(root, 'sessions');

  // Three sessions: one explicitly renamed, one titled by the first user message.
  const first = await history.create();
  await say(root, 'user', '帮我整理一下这周的安排');
  await say(root, 'assistant', '好的，我来看看');

  const second = await history.create();
  await say(root, 'user', '换个话题');
  await say(root, 'assistant', '你说');
  await history.rename(second.id, '自己起的名字');

  const third = await history.create();
  await say(root, 'user', '第三段开始');
  await say(root, 'assistant', '在');

  const full = await SessionManager.list(root, directory);
  const light = await sessionSummaries(directory);

  assert.equal(light.length, full.length, 'no session may be dropped');
  const byId = new Map(light.map(entry => [entry.id, entry]));
  for (const expected of full) {
    const actual = byId.get(expected.id);
    assert.ok(actual, `session ${expected.id} is missing from the light scan`);
    assert.equal(actual.name, expected.name, `name for ${expected.id}`);
    assert.equal(actual.messageCount, expected.messageCount, `messageCount for ${expected.id}`);
    assert.equal(actual.modified.getTime(), expected.modified.getTime(), `modified for ${expected.id}`);
    assert.equal(actual.created.getTime(), expected.created.getTime(), `created for ${expected.id}`);
    assert.equal(actual.firstMessage, expected.firstMessage, `firstMessage for ${expected.id}`);
  }
  assert.equal(first.id.length > 0, true);
  assert.equal(third.id.length > 0, true);
});

/// Long session title and time must land in head/tail windows.
test('a long session keeps its title and its latest activity', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-summary-long-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const chat = await history.create();
  await say(root, 'user', '这是一段很长的对话的开头');

  // Exceed the head window so the last line falls in the tail window.
  const filler = '填充内容'.repeat(200);
  for (let turn = 0; turn < 400; turn++) {
    await say(root, 'assistant', `${filler}${turn}`);
  }
  const last = Date.now();
  await say(root, 'assistant', '最后一句');

  const [summary] = await sessionSummaries(join(root, 'sessions'));
  assert.equal(summary.id, chat.id);
  assert.equal(summary.firstMessage, '这是一段很长的对话的开头');
  assert.ok(
    summary.modified.getTime() >= last - 5000,
    'the tail scan has to pick up the newest activity time',
  );
});
