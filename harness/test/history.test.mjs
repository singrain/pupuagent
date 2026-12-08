import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory, withIndex } from '../store/history.mjs';
import { writeJson } from '../store.mjs';

// 大图被缩放时，SDK 会在消息里插一段尺寸换算说明。它是给模型看的，不是用户打的字。
// 留着它，同一句话在界面上会变成两条：本地那条是原文，后端这条多了这一段，
// 对齐靠 role + text 对不上，就当成本地更新又追加一份。
test('a resized picture does not add words the user never typed', async t => {
  const note = '[Image: original 2120x1520, displayed at 2000x1434. Multiply coordinates by 1.06 to map to original image.]';
  const root = await mkdtemp(join(tmpdir(), 'pupu-history-dimension-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const session = await history.create();
  const pointer = JSON.parse(await readFile(join(root, 'active-session.json'), 'utf8'));
  const manager = SessionManager.open(pointer.path, join(root, 'sessions'), root);
  manager.appendMessage({
    role: 'user',
    content: [
      { type: 'text', text: `这个问题怎么弄？\n${note}` },
      { type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' },
    ],
    timestamp: Date.now(),
  });
  const page = await history.open(session.id);
  const message = page.messages[0];
  assert.equal(message.text, '这个问题怎么弄？');
  assert.equal(message.images.length, 1);
});

test('history creates, resumes and switches PI sessions without erasing memories', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-history-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeJson(join(root, 'memory.json'), [{ text: '测试偏好' }]);
  const history = new SessionHistory(root);
  const one = await history.create();
  const pointer = JSON.parse(await readFile(join(root, 'active-session.json'), 'utf8'));
  const manager = SessionManager.open(pointer.path, join(root, 'sessions'), root);
  manager.appendMessage({ role: 'user', content: '第一段聊天', timestamp: Date.now() });
  manager.appendMessage({ role: 'assistant', content: [{ type: 'thinking', thinking: '不可显示' }, { type: 'text', text: '**回答**' }], timestamp: Date.now() });
  const two = await history.create();
  assert.notEqual(one.id, two.id);
  const list = await history.list();
  assert.equal(list.items.find(s => s.id === two.id).title, '新对话');
  assert.equal(list.activeId, two.id); assert.equal(list.items.length, 2);
  assert.ok(!JSON.stringify(list).includes('path'));
  const restored = await history.open(one.id, true);
  assert.deepEqual(restored.messages.map(m => m.text), ['第一段聊天', '**回答**']);
  assert.equal((await history.list()).activeId, one.id);
  assert.equal(JSON.parse(await readFile(join(root, 'memory.json'), 'utf8'))[0].text, '测试偏好');
  await assert.rejects(history.open('../../private/file', true), /SESSION_NOT_FOUND/);
  await writeJson(join(root, 'task-session-test.json'), { path: pointer.path });
  assert.equal((await history.open(one.id)).kind, 'task');
  await assert.rejects(history.open(one.id, true), /TASK_SESSION_READ_ONLY/);
  assert.equal((await new SessionHistory(root).list()).items.length, 2);
});


test('a manual session title is stored, wins over derived names, and task rows stay read-only', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-history-rename-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const chat = await history.create();
  const pointer = JSON.parse(await readFile(join(root, 'active-session.json'), 'utf8'));
  const manager = SessionManager.open(pointer.path, join(root, 'sessions'), root);
  manager.appendMessage({ role: 'user', content: '这是第一句话，会被当成标题', timestamp: Date.now() });
  const renamed = await history.rename(chat.id, '  广告素材  讨论  ');
  assert.deepEqual(renamed, { id: chat.id, title: '广告素材 讨论' });
  // The override survives a restart and applies to both list and open.
  assert.equal((await new SessionHistory(root).list()).items.find(s => s.id === chat.id).title, '广告素材 讨论');
  const reopened = await history.open(chat.id);
  assert.equal(reopened.title, '广告素材 讨论');
  // A rename never touches the messages themselves.
  assert.deepEqual(reopened.messages.map(m => m.text), ['这是第一句话，会被当成标题']);
  await assert.rejects(history.rename(chat.id, '   '), /SESSION_TITLE_REQUIRED/);
  await assert.rejects(history.rename('../../memory.json', 'x'), /SESSION_NOT_FOUND/);
  // Deleting only hides, so the chosen name comes back with the session.
  const second = await history.create();
  await history.rename(second.id, '第二次对话');
  await history.remove(second.id);
  await history.restore(second.id);
  assert.equal((await history.list()).items.find(s => s.id === second.id).title, '第二次对话');
  // Task rows belong to their task, not to the user.
  await writeJson(join(root, 'task-session-sample.json'), pointer);
  await assert.rejects(history.rename(chat.id, '改名任务'), /SESSION_RENAME_READ_ONLY/);
});

test('session deletion protects the first chat, restores safely and keeps memories and task pointers', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-history-delete-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeJson(join(root, 'memory.json'), { sentinel: 'keep' });
  const history = new SessionHistory(root);
  const first = await history.create();
  const second = await history.create();
  const pointer = JSON.parse(await readFile(join(root, 'active-session.json'), 'utf8'));
  const log = await readFile(pointer.path, 'utf8');
  const list = await history.list();
  assert.equal(list.items[0].id, first.id);
  assert.equal(list.items[0].isDefault, true);
  await assert.rejects(history.remove(first.id), /DEFAULT_SESSION_PROTECTED/);
  await assert.rejects(history.remove('../../memory.json'), /SESSION_NOT_FOUND/);
  await history.remove(second.id);
  assert.equal((await history.list()).activeId, first.id);
  // 同一个会话再删一次：它已经隐起来了，结果和第一次一样，不该报错。
  // 忙碌时点一下、忙完再点一下就会走到这里。
  await history.remove(second.id);
  assert.equal((await new SessionHistory(root).list()).items.length, 1);
  await assert.rejects(history.open(second.id, true), /SESSION_NOT_FOUND/);
  assert.equal(await readFile(pointer.path, 'utf8'), log);
  assert.equal(JSON.parse(await readFile(join(root, 'memory.json'), 'utf8')).sentinel, 'keep');
  await history.restore(second.id);
  assert.equal((await history.list()).items.length, 2);
  await writeJson(join(root, 'task-session-sample.json'), pointer);
  await history.remove(second.id);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'task-session-sample.json'), 'utf8')), pointer);
  assert.equal((await history.list()).defaultId, first.id);
});

test('a project is the same conversation with two facts attached, and removing it keeps the history', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-project-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeJson(join(root, 'memory.json'), [{ text: '测试偏好' }]);
  const history = new SessionHistory(root);
  // 第一条是主会话，它不能当项目；要升格的是第二条普通对话。
  await history.create();
  const chat = await history.create();
  const sessions = join(root, 'sessions');
  const manager = SessionManager.open((await history.target(chat.id)).path, sessions, root);
  manager.appendMessage({ role: 'user', content: '把结算改成按距离算分', timestamp: Date.now() });
  manager.appendMessage({ role: 'assistant', content: '好，已经改好。', timestamp: Date.now() });

  // 升格前就是一条普通对话。
  assert.equal((await history.inventory()).items.find(s => s.id === chat.id).kind, 'chat');

  const saved = await history.setProject(chat.id, { root: '/tmp/../tmp', brief: '  打水漂   的玩法  ' });
  assert.deepEqual(saved.project, { root: '/tmp', brief: '打水漂 的玩法' });

  const upgraded = (await history.inventory()).items.find(s => s.id === chat.id);
  assert.equal(upgraded.kind, 'project');
  assert.deepEqual(upgraded.project, { root: '/tmp', brief: '打水漂 的玩法' });
  // 没有手动标题时，标题取自第一条消息；升格不会给它另起一个名字。
  assert.equal(upgraded.title, '把结算改成按距离算分');

  // 历史原封不动：升格只动索引，不剪接也不重写会话文件。
  const opened = await history.open(chat.id, true);
  assert.equal(opened.kind, 'project');
  assert.deepEqual(opened.messages.map(m => m.text), ['把结算改成按距离算分', '好，已经改好。']);
  // 项目会话仍然是能激活、能改名的会话，只有任务会话是只读的。
  await history.rename(chat.id, '打水漂小游戏');
  assert.equal((await history.inventory()).items.find(s => s.id === chat.id).title, '打水漂小游戏');

  await history.clearProject(chat.id);
  const back = (await history.inventory()).items.find(s => s.id === chat.id);
  assert.equal(back.kind, 'chat');
  assert.equal(back.project, null);
  assert.deepEqual((await history.open(chat.id)).messages.map(m => m.text), ['把结算改成按距离算分', '好，已经改好。']);

  // 相对路径会被解释成进程 cwd，不是用户选的那个目录，所以直接拒。
  await assert.rejects(history.setProject(chat.id, { root: 'relative/dir' }), /PROJECT_ROOT_INVALID/);
  await assert.rejects(history.setProject('../../memory.json', { root: '/tmp' }), /SESSION_NOT_FOUND/);
  await assert.rejects(history.setProject('00000000-0000-0000-0000-000000000000'), /SESSION_NOT_FOUND/);

  // 主会话是派活的那一方，不能自己变成项目。
  const { defaultId } = await history.inventory();
  await assert.rejects(
    history.setProject(defaultId, { root: '/tmp', brief: '不该成' }),
    /DEFAULT_SESSION_NOT_PROJECT/,
  );
  assert.equal((await history.inventory()).items.find(s => s.id === defaultId).kind, 'chat');
});

test('deleting the open session hands the window to another one and stays gone', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-history-active-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const first = await history.create();
  const second = await history.create();
  // second 是当前打开的（create 会把 active 指过去）。
  const afterDelete = await history.remove(second.id);
  assert.equal(afterDelete.activeId, first.id);
  assert.equal(afterDelete.items.some(item => item.id === second.id), false);
  // 再读一次，模拟下一次刷新：已删的会话不能回来。
  const again = await history.list();
  assert.equal(again.items.some(item => item.id === second.id), false);
  assert.equal(again.activeId, first.id);
  // 重启后也一样，索引是落到磁盘上的。
  const reopened = new SessionHistory(root);
  assert.equal((await reopened.list()).items.some(item => item.id === second.id), false);
});

test('a delete survives updates that run at the same time', async t => {
  // 真机上「删了又出来了」：删除和标已读几乎同时落盘。两个都先读索引再写回，
  // 后写的那个拿着旧副本把 deleted 抹掉，几秒后刷新那一行就回来了。
  const root = await mkdtemp(join(tmpdir(), 'pupu-history-race-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  await history.create();
  const doomed = await history.create();

  // 不 await：让它们真的交叠。
  await Promise.all([
    history.remove(doomed.id),
    history.markRead(doomed.id),
    history.markRead('some-other-session'),
  ]);

  // 看磁盘上的索引本身：deleted 不能被同时发生的 readAt 抹掉。
  const index = JSON.parse(await readFile(join(root, 'session-history.json'), 'utf8'));
  assert.ok(
    index.deleted.includes(doomed.id),
    'a concurrent markRead must not drop the delete record',
  );
  assert.ok(index.readAt?.[doomed.id], 'the read mark must still be written too');

  const list = await history.list();
  assert.equal(
    list.items.some(item => item.id === doomed.id),
    false,
    'the deleted session must stay gone after concurrent writes',
  );
});

test('overlapping index updates never lose each other', async t => {
  // 这里是确定性的：两次更新都先把 index 读到手、再改、再写。
  // 没有串行化时，后写的那个拿的是自己那份旧副本，会把前一笔抹掉；
  // 串行化之后，后一次读到的就是前一次刚写完的结果。
  const root = await mkdtemp(join(tmpdir(), 'pupu-index-lock-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'session-history.json');

  const first = withIndex(path, async index => {
    await new Promise(resolve => setTimeout(resolve, 10));
    return { ...index, deleted: [...(index.deleted || []), 'a'] };
  });
  const second = withIndex(path, async index => {
    await new Promise(resolve => setTimeout(resolve, 10));
    return {
      ...index,
      deleted: [...(index.deleted || []), 'b'],
      readAt: { ...(index.readAt || {}), b: 'now' },
    };
  });
  await Promise.all([first, second]);

  const index = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(
    [...index.deleted].sort(),
    ['a', 'b'],
    'both updates have to survive: the later one must see the earlier write',
  );
  assert.equal(index.readAt.b, 'now');
});
