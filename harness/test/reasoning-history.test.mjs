import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory } from '../store/history.mjs';

/// 思考链的落盘与投影。
///
/// 它写在回答之前（先想后说），所以投影时不能自己变成一条消息——
/// 那样对话里会凭空多出一段没人说的话。它挂在后面那条回答上。

async function seed() {
  const root = await mkdtemp(join(tmpdir(), 'pupu-reasoning-'));
  const history = new SessionHistory(root);
  const session = await history.create();
  const item = (await history.inventory()).items.find(s => s.id === session.id);
  const manager = SessionManager.open(item.path, join(root, 'sessions'), root);
  return { root, history, session, manager };
}

test('思考挂到它后面那条回答上', async () => {
  const { history, session, manager } = await seed();
  manager.appendCustomEntry('pupu-reasoning', { text: '先算 6 乘 7' });
  manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: '答案是 42' }] });

  const opened = await history.open(session.id);
  const answer = opened.messages.find(m => m.role === 'assistant');
  assert.equal(answer.text, '答案是 42');
  assert.equal(answer.reasoning, '先算 6 乘 7');
});

test('只有思考、后面还没有回答时，不凭空多出一条消息', async () => {
  const { history, session, manager } = await seed();
  manager.appendCustomEntry('pupu-reasoning', { text: '先算 6 乘 7' });

  const opened = await history.open(session.id);
  assert.equal(opened.messages.filter(m => m.reasoning).length, 0);
});

test('一段思考只挂一条回答，不会重复挂到后面的每一条', async () => {
  const { history, session, manager } = await seed();
  manager.appendCustomEntry('pupu-reasoning', { text: '想一次' });
  manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: '第一句' }] });
  manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: '第二句' }] });

  const opened = await history.open(session.id);
  const answers = opened.messages.filter(m => m.role === 'assistant');
  assert.equal(answers[0].reasoning, '想一次');
  assert.equal(answers[1].reasoning, undefined);
});

test('用户消息不会领走思考内容', async () => {
  const { history, session, manager } = await seed();
  manager.appendCustomEntry('pupu-reasoning', { text: '想一次' });
  manager.appendMessage({ role: 'user', content: [{ type: 'text', text: '你好' }] });
  manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: '你好呀' }] });

  const opened = await history.open(session.id);
  const user = opened.messages.find(m => m.role === 'user');
  const answer = opened.messages.find(m => m.role === 'assistant');
  assert.equal(user.reasoning, undefined);
  assert.equal(answer.reasoning, '想一次');
});
