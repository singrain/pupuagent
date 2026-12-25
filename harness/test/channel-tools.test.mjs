import assert from 'node:assert/strict';
import test from 'node:test';
import { PiEngine, chatReachable } from '../agent/pi-engine.mjs';

// Chat channels are text-only, so visible and doable must be counted separately:
// reactions and images can't be drawn there.
function toolNames(tools) { return tools.map(tool => tool.name); }

test('a chat channel keeps the tools that still mean something there', () => {
  const tools = [{ name: 'react' }, { name: 'send_image' }, { name: 'ask_choice' }, { name: 'run_command' }];
  assert.deepEqual(toolNames(chatReachable(tools, { channelId: 'wecom' })), ['ask_choice', 'run_command']);
  // The local UI has no such limit: same tool batch returned.
  assert.deepEqual(toolNames(chatReachable(tools, null)), toolNames(tools));
});

test('shared_board is available on desktop, paired Linux web, and owner single chat, not groups', () => {
  const engine = {
    store: { hostPlatform: 'mac', abilities: null },
    boards: { tools: authorized => authorized() ? [{ name: 'shared_board' }] : [] },
  };
  const names = options => PiEngine.prototype.finishTools.call(engine, {}, options, {}, []).map(tool => tool.name);
  assert.ok(names({}).includes('shared_board'));
  assert.ok(names({ remoteUser: true, boardAccess: () => true }).includes('shared_board'));
  assert.ok(!names({ remoteUser: true, boardAccess: () => false }).includes('shared_board'));
  assert.ok(names({ channel: { channelId: 'weixin', chatType: 'single' } }).includes('shared_board'));
  assert.ok(!names({ channel: { channelId: 'wecom', chatType: 'group' } }).includes('shared_board'));
  assert.ok(names({ taskId: 'nightly' }).includes('shared_board'), 'scheduled tasks can read and write shared boards');
  assert.ok(!names({ notification: true }).includes('shared_board'));
  assert.ok(!names({ background: true }).includes('shared_board'));
});

test('ask_choice asks by numbered text on a chat channel instead of drawing a card', async () => {
  const entries = [];
  const asked = [];
  const [tool] = PiEngine.prototype.choiceTools.call({}, {
    manager: { appendCustomEntry: (type, data) => entries.push({ type, data }) },
    options: { channelAsk: async question => { asked.push(question); return 1; } },
  });
  const result = await tool.execute('call-1', {
    question: '要现在发布还是等明天？',
    options: [{ id: 'A', label: '现在发布' }, { id: 'B', label: '等明天', hint: '周三流量低' }],
  });
  // Same question, options become "1. / 2."; a digit reply continues.
  assert.match(asked[0].title, /要现在发布还是等明天/);
  assert.match(asked[0].title, /1\. 现在发布/);
  assert.match(asked[0].title, /2\. 等明天（周三流量低）/);
  assert.deepEqual(asked[0].options, ['现在发布', '等明天']);
  // On the Mac a record stays, so history shows what was asked.
  assert.equal(entries[0].type, 'pupu-choice');
  assert.match(result.content[0].text, /等明天/);
});

test('ask_choice treats a channel timeout as no answer, not as an excuse to ask again', async () => {
  const [tool] = PiEngine.prototype.choiceTools.call({}, {
    manager: { appendCustomEntry: () => {} },
    options: { channelAsk: async () => -1 },
  });
  const result = await tool.execute('call-1', { question: '选哪个', options: [{ id: 'A', label: '一' }, { id: 'B', label: '二' }] });
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.answer, '');
  assert.match(payload.note, /没选/);
  assert.doesNotMatch(payload.note, /再问一次/);
});

test('request_folder never opens a Finder panel for a turn nobody is watching', async () => {
  const calls = [];
  const files = { host: async () => calls.push('host'), setRoots: async roots => calls.push(roots), roots: ['/a'] };
  const build = options => PiEngine.prototype.folderTools.call({}, { files, options })[0];

  const remote = JSON.parse((await build({ remoteUser: true }).execute('c1', { reason: '看简历', path: '/b' })).content[0].text);
  assert.equal(calls.length, 0, 'a remote turn must not raise the native panel');
  assert.deepEqual(remote.granted, []);
  assert.match(remote.note, /\/b/);

  const chat = JSON.parse((await build({ channel: { channelId: 'wecom' }, channelAsk: async () => -1 }).execute('c2', { reason: '看简历', path: '/b' })).content[0].text);
  assert.deepEqual(chat.granted, []);
  assert.equal(calls.length, 0);
});

test('request_folder grants the named path when the chat owner answers yes', async () => {
  const stumps = [];
  const files = { host: async () => { throw new Error('native panel must not open'); }, setRoots: async roots => stumps.push(roots), roots: ['/a'] };
  const [tool] = PiEngine.prototype.folderTools.call({}, { files, options: { channel: { channelId: 'wecom' }, channelAsk: async () => 0 } });
  const payload = JSON.parse((await tool.execute('c1', { reason: '看简历', path: '/b' })).content[0].text);
  assert.deepEqual(payload.granted, ['/b']);
  assert.deepEqual(stumps.at(-1), ['/a', '/b']);
});
