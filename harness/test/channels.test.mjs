import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WecomBot, incomingMessage, parseFrame, streamReplyFrame } from '../channels/wecom-aibot.mjs';
import { ChannelGateway, splitReply } from '../channels/gateway.mjs';
import { ChannelRegistry } from '../channels/registry.mjs';
import { SessionHistory } from '../store/history.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';
import { AbilityCenter } from '../channels/ability-center.mjs';
import { capabilityMode, interactionContext } from '../tool/capabilities.mjs';

class FakeSocket extends EventEmitter {
  constructor() { super(); this.sent = []; this.closed = false; }
  send(value) { this.sent.push(JSON.parse(value)); }
  close() { this.closed = true; this.emit('close'); }
  // Test helper: drive the server side.
  push(value) { this.emit('message', Buffer.from(JSON.stringify(value))); }
}

const socketFactory = (sockets) => () => { const socket = new FakeSocket(); sockets.push(socket); return socket; };

test('wecom long connection subscribes, keeps alive, and answers with the callback req_id', async () => {
  const sockets = [];
  const statuses = [];
  const messages = [];
  const bot = new WecomBot({ botId: 'bot-1', secret: 's-1', socketFactory: socketFactory(sockets),
    heartbeatMs: 5, onStatus: status => statuses.push(status.status), onMessage: message => messages.push(message) });
  const connecting = bot.connect();
  const socket = sockets[0];
  socket.emit('open');
  await new Promise(done => setTimeout(done, 0));
  assert.deepEqual(socket.sent[0], { cmd: 'aibot_subscribe', headers: { req_id: socket.sent[0].headers.req_id }, body: { bot_id: 'bot-1', secret: 's-1' } });
  socket.push({ headers: { req_id: socket.sent[0].headers.req_id }, errcode: 0, errmsg: 'ok' });
  await connecting;
  assert.equal(bot.status, 'online');
  // Heartbeat proves the connection is kept alive without waiting for traffic.
  await new Promise(done => setTimeout(done, 20));
  assert.ok(socket.sent.some(frame => frame.cmd === 'ping'));

  socket.push({ cmd: 'aibot_msg_callback', headers: { req_id: 'cb-1' },
    body: { msgid: 'm-1', chattype: 'single', from: { userid: 'zhangsan' }, msgtype: 'text', text: { content: ' 你好 ' } } });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].chatKey, 'single:zhangsan');
  assert.equal(messages[0].text, '你好');

  bot.replyStream('cb-1', 'stream-1', '收到', true);
  const reply = socket.sent.at(-1);
  assert.equal(reply.cmd, 'aibot_respond_msg');
  assert.equal(reply.headers.req_id, 'cb-1'); // must echo the callback's req_id
  assert.deepEqual(reply.body.stream, { id: 'stream-1', finish: true, content: '收到' });
  bot.close();
  assert.equal(bot.status, 'idle');
  assert.ok(statuses.includes('online'));
});

test('wecom message normalization separates a group from a direct chat', () => {
  const group = incomingMessage(parseFrame(JSON.stringify({ cmd: 'aibot_msg_callback', headers: { req_id: 'r1' },
    body: { msgid: 'm1', chatid: 'chat-9', chattype: 'group', from: { userid: 'u1' }, msgtype: 'text', text: { content: '@Pupu 今天几号' } } })));
  assert.equal(group.chatKey, 'group:chat-9');
  assert.equal(group.text, '今天几号');
  const direct = incomingMessage(parseFrame(JSON.stringify({ cmd: 'aibot_msg_callback', headers: { req_id: 'r2' },
    body: { msgid: 'm2', chattype: 'single', from: { userid: 'u1' }, msgtype: 'image', image: { url: 'x' } } })));
  assert.equal(direct.chatKey, 'single:u1');
  assert.equal(direct.unsupported, true);
  assert.equal(incomingMessage(parseFrame('not json')), null);
  assert.equal(streamReplyFrame('r', 's', 'x', false).body.stream.finish, false);
});

test('long answers are split on UTF-8 boundaries, never inside a character', () => {
  const text = '你好世界'.repeat(2000); // 8 bytes per 4 characters
  const chunks = splitReply(text, 1000);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.join(''), text);
  for (const chunk of chunks) assert.ok(Buffer.byteLength(chunk, 'utf8') <= 1000);
});

test('a channel session is created once per chat and turns never interleave', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-channel-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const gateway = new ChannelGateway({ root, history, runTurn: async ({ text }) => `答：${text}` });
  const replies = [];
  const bot = { replyStream: (reqId, streamId, content, finish) => { if (finish) replies.push(content); } };
  const message = (id, text) => ({ messageId: id, reqId: `r-${id}`, chatKey: 'single:zhangsan', chatType: 'single', chatId: null, userId: 'zhangsan', text });
  await Promise.all([gateway.handleMessage('wecom', message('1', '一'), bot), gateway.handleMessage('wecom', message('2', '二'), bot)]);
  const bindings = await new ChannelRegistry(root).bindings();
  assert.equal(bindings.length, 1, '同一个人只应有一条渠道会话');
  assert.match(bindings[0].title, /企业微信/);
  assert.deepEqual(replies.sort(), ['答：一', '答：二']);
  // Redelivered callback must not be answered twice.
  await gateway.handleMessage('wecom', message('1', '一'), bot);
  assert.equal(replies.length, 2);
});

test('channel credentials are stored apart from config and masked in state', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-channel-reg-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const registry = new ChannelRegistry(root);
  await registry.save('wecom', { botId: 'bot-9', secret: 'super-secret-value', enabled: true });
  const config = JSON.parse(await readFile(join(root, 'channels.json'), 'utf8'));
  assert.equal(config.channels.wecom.botId, 'bot-9');
  assert.equal(JSON.stringify(config).includes('super-secret-value'), false, '配置里不能出现 Secret');
  assert.equal((await registry.secret('wecom')), 'super-secret-value');
  const gateway = new ChannelGateway({ root, history: { target: async () => null, createDetached: async () => ({ id: 'x' }) }, runTurn: async () => '' });
  const state = await gateway.state();
  const wecom = state.channels.find(item => item.channelId === 'wecom');
  assert.equal(wecom.secret, '****alue');
  assert.equal(wecom.configured, true);
  await registry.clear('wecom');
  assert.equal(await registry.secret('wecom'), null);
});

test('createDetached labels the source without hijacking the open conversation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-channel-history-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const foreground = await history.create();
  const detached = await history.createDetached({ title: '企业微信 · 张三', source: { channelId: 'wecom', chatKey: 'single:zhangsan', label: '企业微信' } });
  const active = JSON.parse(await readFile(join(root, 'active-session.json'), 'utf8'));
  assert.equal(active.path, (await history.target(foreground.id)).path, '渠道会话不能抢走当前会话');
  const list = await history.list();
  const item = list.items.find(entry => entry.id === detached.id);
  assert.equal(item.title, '企业微信 · 张三');
  assert.deepEqual(item.source, { channelId: 'wecom', chatKey: 'single:zhangsan', label: '企业微信' });
  assert.equal(list.items.find(entry => entry.id === foreground.id).source, null);
});

test('a channel turn is labelled and gets the same tools as the Mac and the phone', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-channel-tools-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const center = new AbilityCenter(root); await center.init();
  const engine = new PiEngine({ abilities: center });
  const channel = { channelId: 'wecom', chatKey: 'single:zhangsan', userId: 'zhangsan', chatType: 'single' };
  const context = {
    commandTools: [{ name: 'run_command', parameters: {}, execute: async () => '' }],
    desktopTools: [{ name: 'desktop_call', parameters: {}, execute: async () => '' }],
  };
  const names = options => engine.collectTools({}, { ...context, options }).map(tool => tool.name).sort();
  const local = names({});
  const phone = names({ remoteUser: true });
  const chat = names({ channel });
  // Alignment: a channel is not a reduced account — same tool set as Mac and phone.
  assert.deepEqual(chat, local);
  assert.deepEqual(chat, phone);
  assert.ok(chat.includes('run_command'));
  assert.ok(chat.includes('desktop_call'));
  assert.equal(interactionContext({ channel }).transport, 'wecom-bot');
  assert.equal(interactionContext({ channel }).approvalSource, 'native-host-via-chat-channel');
  assert.equal(interactionContext({ channel }).systemPermissions, 'macOS-local');
  assert.match(capabilityMode({ channel }), /渠道对话/);
});

test('a WeCom connection is only saved after a real handshake, and disconnecting keeps it', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-channel-connect-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sockets = [];
  const history = new SessionHistory(root);
  const gateway = new ChannelGateway({ root, history, runTurn: async () => '', socketFactory: socketFactory(sockets) });
  const connecting = gateway.connect('wecom', { botId: 'bot-7', secret: 'key-7' });
  // connect() reads disk before connecting, so socket is not built synchronously.
  while (!sockets.length) await new Promise(done => setTimeout(done, 2));
  const socket = sockets[0];
  socket.emit('open');
  await new Promise(done => setTimeout(done, 0));
  socket.push({ headers: { req_id: socket.sent[0].headers.req_id }, errcode: 0 });
  const state = await connecting;
  const wecom = state.channels.find(item => item.channelId === 'wecom');
  assert.equal(wecom.status, 'online');
  assert.equal(wecom.configured, true);
  assert.equal(wecom.secret, '****ey-7');
  assert.equal(JSON.stringify(JSON.parse(await readFile(join(root, 'channels.json'), 'utf8'))).includes('key-7'), false);
  const afterStop = await gateway.disconnect('wecom');
  assert.equal(afterStop.channels.find(item => item.channelId === 'wecom').status, 'disabled');
  assert.equal(afterStop.channels.find(item => item.channelId === 'wecom').configured, true, '断开不应该把机器人忘掉');
  const afterForget = await gateway.disconnect('wecom', { forget: true });
  assert.equal(afterForget.channels.find(item => item.channelId === 'wecom').configured, false);
  // A failed connect must not persist bad credentials, or the next launch retries with them.
  const failing = gateway.connect('wecom', { botId: 'bot-8', secret: 'bad' });
  while (sockets.length < 2) await new Promise(done => setTimeout(done, 2));
  const dead = sockets[1];
  dead.emit('open');
  await new Promise(done => setTimeout(done, 0));
  dead.push({ headers: { req_id: dead.sent[0].headers.req_id }, errcode: 40001, errmsg: 'invalid secret' });
  await assert.rejects(failing, /WECOM_SUBSCRIBE_FAILED/);
  assert.equal((await new ChannelRegistry(root).secret('wecom')), null);
});
