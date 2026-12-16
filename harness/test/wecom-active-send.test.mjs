import test from 'node:test';
import assert from 'node:assert/strict';
import { activeSendFrame, WecomBot } from '../channels/wecom-aibot.mjs';
import { ChannelGateway } from '../channels/gateway.mjs';

// Single chats have no chatid, only from.userid. Docs (path/101837):
// chatid = userid with chat_type = 1.
// if (!chatId) previously blocked single chats.
test('a single chat pushes to the sender userid with chat_type 1', () => {
  const frame = activeSendFrame('r1', { chatId: 'DengYuXing', chatType: 'single', content: '到时间啦：喝水' });
  assert.equal(frame.cmd, 'aibot_send_msg');
  assert.equal(frame.body.chatid, 'DengYuXing');
  assert.equal(frame.body.chat_type, 1, '不写或不等于 1 会被按群聊解析，返回 93006');
});

test('a group chat pushes to the chatid with chat_type 2', () => {
  const frame = activeSendFrame('r2', { chatId: 'g-123', chatType: 'group', content: 'hi' });
  assert.equal(frame.body.chatid, 'g-123');
  assert.equal(frame.body.chat_type, 2);
});

// Proactive push is one-shot markdown, not stream (the server rejects stream).
test('an active push is markdown, not a stream reply', () => {
  const frame = activeSendFrame('r3', { chatId: 'u1', chatType: 'single', content: '内容' });
  assert.equal(frame.body.msgtype, 'markdown');
  assert.equal(frame.body.markdown.content, '内容');
  assert.equal(frame.body.stream, undefined);
});

test('sendActive refuses only when there is no target at all', () => {
  const bot = new WecomBot({ botId: 'b', secret: 's' });
  bot._send = () => true;
  assert.equal(bot.sendActive({ chatId: 'DengYuXing', chatType: 'single', content: 'x' }), true);
  assert.equal(bot.sendActive({ chatId: '', chatType: 'single', content: 'x' }), false);
});

// Report why if it can't be sent; never pretend sent.
test('the gateway reports why a push could not go out', async () => {
  const registry = {
    binding: async (channelId, chatKey) => (chatKey === 'single:DengYuXing'
      ? { channelId, chatKey, userId: 'DengYuXing' } : null),
  };
  const gateway = new ChannelGateway({ root: '/nonexistent', history: {}, runTurn: async () => {} });
  gateway.registry = registry;

  assert.deepEqual(await gateway.sendToChat({ channelId: 'wecom', chatKey: 'single:DengYuXing', content: 'x' }),
    { ok: false, reason: 'CHANNEL_OFFLINE' });

  gateway.connections.set('wecom', { bot: { sendActive: () => true } });
  assert.deepEqual(await gateway.sendToChat({ channelId: 'wecom', chatKey: 'single:DengYuXing', content: 'x' }), { ok: true });

  assert.deepEqual(await gateway.sendToChat({ channelId: 'wecom', chatKey: 'single:SomeoneElse', content: 'x' }),
    { ok: false, reason: 'NO_BINDING' });

  gateway.connections.set('wecom', { bot: { sendActive: () => false } });
  assert.deepEqual(await gateway.sendToChat({ channelId: 'wecom', chatKey: 'single:DengYuXing', content: 'x' }),
    { ok: false, reason: 'SEND_FAILED' });
});
