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

/// 新的轻量扫描必须和原来那份逐会话全文解析得出同样的列表。
///
/// 换掉 SessionManager.list 的理由是它把每个会话从头读到尾；但如果为了快就把
/// 标题、时间、条数读错，那还不如不换。这里拿真实写出来的会话文件对一遍：
/// 读的方式不同，答案必须一致。
test('the light summary says the same thing as the full read', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-summary-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const directory = join(root, 'sessions');

  // 三段会话，其中一段带显式改名，一段靠第一句用户消息当标题。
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

/// 长会话的标题和时间要落在首尾两段里，而不是因为“没读全文”就退化。
test('a long session keeps its title and its latest activity', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-summary-long-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const chat = await history.create();
  await say(root, 'user', '这是一段很长的对话的开头');

  // 撑过首段窗口，让最后一行落在尾部窗口里。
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
