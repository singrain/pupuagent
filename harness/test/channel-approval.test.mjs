import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChannelGateway, parseChoice } from '../channels/gateway.mjs';
import { approveCommand, commandOptions } from '../channels/approval.mjs';
import { SessionHistory } from '../store/history.mjs';

const message = (id, text) => ({ messageId: id, reqId: `r-${id}`, chatKey: 'single:zhangsan', chatType: 'single', chatId: null, userId: 'zhangsan', text });

/// Fake bot records traffic only, no protocol checks (that's channels.test.mjs).
function fakeBot() {
  const replies = [];
  return { replies,
    replyStream: (reqId, streamId, content, finish) => replies.push({ reqId, content, finish }),
    final: () => replies.filter(item => item.finish).map(item => item.content) };
}

test('parseChoice accepts numbers and plain yes/no but not a sentence', () => {
  assert.equal(parseChoice('2', 3), 1);
  assert.equal(parseChoice(' 3。', 3), 2);
  assert.equal(parseChoice('允许', 3), 0);
  assert.equal(parseChoice('拒绝', 3), 2);
  assert.equal(parseChoice('no', 2), 1);
  // Out of range, sentences, blanks are not choices: ask again rather than guess.
  assert.equal(parseChoice('4', 3), null);
  assert.equal(parseChoice('0', 3), null);
  assert.equal(parseChoice('不用管我', 3), null);
  assert.equal(parseChoice('', 3), null);
});

test('an approval asked in chat waits for the reply instead of starting a new turn', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-channel-ask-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const bot = fakeBot();
  const turns = [];
  let asked;
  const asked0 = new Promise(resolve => { asked = resolve; });
  const gateway = new ChannelGateway({ root, history,
    runTurn: async ({ text, ask }) => {
      turns.push(text);
      const choice = await ask({ title: '要运行这条命令吗？', detail: '命令：\ngit status', options: commandOptions(false) });
      return `选择=${choice}`;
    } });
  const first = gateway.handleMessage('wecom', message('1', '帮我看下状态'), bot);
  // Wait for the question in the stream, then reply with a digit.
  while (!bot.replies.some(item => item.content.includes('要运行这条命令吗？'))) await new Promise(done => setTimeout(done, 2));
  asked();
  await gateway.handleMessage('wecom', message('2', '1'), bot);
  await first;
  assert.deepEqual(turns, ['帮我看下状态'], '答案不应该变成新一轮对话');
  assert.ok(bot.replies.some(item => item.content === '收到，继续。'));
  assert.ok(bot.final().includes('选择=0'));
  assert.ok(bot.replies.some(item => item.content.includes('1. 允许这一次')));
});

test('a reply that is not a choice is re-asked, and a silent one is a refusal', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-channel-ask2-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const bot = fakeBot();
  const gateway = new ChannelGateway({ root, history,
    runTurn: async ({ ask }) => `选择=${await ask({ title: '确认？', detail: '细节', options: commandOptions(false), timeoutMs: 60 })}` });
  const first = gateway.handleMessage('wecom', message('1', '动手'), bot);
  while (!bot.replies.some(item => item.content.includes('确认？'))) await new Promise(done => setTimeout(done, 2));
  await gateway.handleMessage('wecom', message('2', '随便吧'), bot);
  assert.ok(bot.replies.some(item => item.content.includes('没看懂')), '看不懂时要再问一次');
  await first; // no answer: timeout counts as refusal
  assert.ok(bot.final().includes('选择=-1'));
});

test('an approved channel command tells the Mac not to ask again', async () => {
  const calls = [];
  const runDirect = (method, args) => { calls.push({ method, args }); return { ok: true }; };
  const approved = await approveCommand({ ask: async () => 0 }, { command: 'ls', cwd: '/x', reason: '看目录' }, runDirect);
  assert.deepEqual(approved, { ok: true });
  assert.equal(calls[0].args._channelApproved, true);
  assert.equal(calls[0].args._channelTrust, false, '允许一次不应该顺手记住文件夹');
  await approveCommand({ ask: async () => 1 }, { command: 'ls', cwd: '/x', reason: '看目录' }, runDirect);
  assert.equal(calls[1].args._channelApproved, true);
  assert.equal(calls[1].args._channelTrust, true, '选择第二项要写进和 Mac 同一份信任列表');
  await assert.rejects(approveCommand({ ask: async () => 2 }, { command: 'ls', cwd: '/x', reason: '看目录' }, runDirect), /拒绝/);
  await assert.rejects(approveCommand({ ask: async () => -1 }, { command: 'ls', cwd: '/x', reason: '看目录' }, runDirect), /没有在聊天里收到确认/);
  assert.equal(calls.length, 2, '被拒绝或超时都不能落到原生层');
  // Sandbox-external commands have no always-allow: host trust can't come from a chat sentence.
  const outside = await approveCommand({ ask: async () => 0 }, { command: 'ls', cwd: '/x', reason: 'r', execution: 'host' }, runDirect);
  assert.deepEqual(outside, { ok: true });
  assert.equal(calls[2].args._channelTrust, false);
  assert.equal(commandOptions(true).length, 2);
});

test('a folder the user already trusted is not asked about again in chat', async () => {
  const calls = [];
  const runDirect = (method, args) => { calls.push({ method, args }); return { ok: true }; };
  let asked = 0;
  const ask = async () => { asked += 1; return 0; };
  // Trusted: run directly without _channelApproved (native skips the dialog).
  await approveCommand({ ask }, { command: 'ls', cwd: '/x', reason: 'r' }, runDirect, async () => true);
  assert.equal(asked, 0, '“始终允许”过的文件夹不能再问');
  assert.equal(calls[0].args._channelApproved, undefined);
  // Sandbox-external always needs separate approval: host doesn't use folder trust.
  await approveCommand({ ask }, { command: 'ls', cwd: '/x', reason: 'r', execution: 'host' }, runDirect, async () => true);
  assert.equal(asked, 1);
  assert.equal(calls[1].args._channelApproved, true);
  // Untrusted: ask as usual.
  await approveCommand({ ask }, { command: 'ls', cwd: '/x', reason: 'r' }, runDirect, async () => false);
  assert.equal(asked, 2);
});
