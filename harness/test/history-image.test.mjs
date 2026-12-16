import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory } from '../store/history.mjs';

// Sent images vanished from history: text blocks only and image-only messages dropped by
// `.filter(m => m.text.trim())`. Pin two things: 1) metadata on the message,
// 2) bytes fetchable by message id.

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function sessionWithImage(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-history-image-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const chat = await history.create();
  const { items } = await history.inventory();
  const path = items.find(item => item.id === chat.id).path;
  SessionManager.open(path, join(root, 'sessions'), root).appendMessage({
    role: 'user',
    content: [
      { type: 'text', text: '这张图是什么' },
      { type: 'image', data: PNG, mimeType: 'image/png' },
    ],
    timestamp: Date.now(),
  });
  return { history, chatId: chat.id };
}

test('an image sent by the user shows up in the message list', async t => {
  const { history, chatId } = await sessionWithImage(t);

  const { messages } = await history.open(chatId);
  const mine = messages.find(m => m.role === 'user');

  assert.equal(mine.text, '这张图是什么');
  assert.equal(mine.images.length, 1, 'the picture is part of the message, not dropped');
  assert.equal(mine.images[0].mimeType, 'image/png');
  assert.ok(mine.images[0].bytes > 0, 'its size is reported without shipping the bytes');
  assert.equal(mine.images[0].data, undefined,
    'the base64 stays out of the list: one picture is近 1MB and the list is polled');
});

test('a picture sent with no text is a message of its own, not a dropped one', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-history-image-only-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const chat = await history.create();
  const { items } = await history.inventory();
  const path = items.find(item => item.id === chat.id).path;
  SessionManager.open(path, join(root, 'sessions'), root).appendMessage({
    role: 'user',
    content: [{ type: 'image', data: PNG, mimeType: 'image/png' }],
    timestamp: Date.now(),
  });

  const { messages } = await history.open(chat.id);
  assert.equal(messages.length, 1, 'an image-only message is still a message');
  assert.equal(messages[0].text, '');
  assert.equal(messages[0].images.length, 1);
});

test('the picture itself comes back by message id', async t => {
  const { history, chatId } = await sessionWithImage(t);
  const { messages } = await history.open(chatId);
  const mine = messages.find(m => m.role === 'user');

  const image = await history.messageImage(chatId, mine.id, 0);
  assert.equal(image.mimeType, 'image/png');
  assert.equal(image.data, PNG, 'the exact bytes the user sent');
});

test('an unknown session or message is refused instead of guessed', async t => {
  const { history, chatId } = await sessionWithImage(t);
  await assert.rejects(() => history.messageImage('../escape', 'x', 0));
  await assert.rejects(() => history.messageImage(chatId, 'no-such-message', 0));
});
