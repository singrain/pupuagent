import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildUserMessage, undeliverableAttachments } from '../pi-engine.mjs';

// The submit shape is the part most likely to be got wrong, so it is asserted directly rather
// than inferred from "a request was sent". Offline: no model, no network, no SDK session.

const PNG = { name: 'photo.png', mime: 'image/png', bytesBase64: 'AAAABBBB' };
const PDF = { name: 'doc.pdf', mime: 'application/pdf', bytesBase64: 'AAAABBBB' };

test('an image-capable model receives the image as a flat content block', () => {
  const message = buildUserMessage('看看这张', [PNG], true);

  assert.equal(message.role, 'user', 'submitted as a user message object');
  assert.equal(typeof message.timestamp, 'number');
  assert.deepEqual(message.content[0], { type: 'text', text: '看看这张' });
  assert.deepEqual(
    message.content[1],
    { type: 'image', data: 'AAAABBBB', mimeType: 'image/png' },
    'the image rides as the flat block shape the session layer stores and replays',
  );
});

test('a text-only model gets the plain string, with nothing invented', () => {
  assert.equal(
    buildUserMessage('看看这张', [PNG], false),
    '看看这张',
    'no placeholder may be fabricated on the user behalf',
  );
});

test('non-image attachments never become image blocks', () => {
  assert.equal(buildUserMessage('读一下', [PDF], true), '读一下');

  const mixed = buildUserMessage('读一下', [PDF, PNG], true);
  assert.equal(mixed.content.length, 2, 'text plus the image only');
  assert.equal(mixed.content[1].mimeType, 'image/png');
});

test('malformed entries are ignored rather than guessed at', () => {
  assert.equal(buildUserMessage('x', [{ mime: 'image/png' }], true), 'x', 'no bytes: unusable');
  assert.equal(buildUserMessage('x', [{ bytesBase64: 'AA', mime: 'image/png' }], true).role, 'user');
  assert.equal(buildUserMessage('x', null, true), 'x');
  assert.equal(buildUserMessage('x', undefined, true), 'x');
  assert.equal(buildUserMessage('x', ['nonsense'], true), 'x');
});

test('nothing is dropped in silence: every undeliverable file gets a reason', () => {
  const rejected = undeliverableAttachments([PDF, PNG], true);
  assert.deepEqual(rejected, [
    { name: 'doc.pdf', reason: '暂不支持这种类型（application/pdf）' },
  ], 'the pdf is named and explained, not quietly ignored');

  const noVision = undeliverableAttachments([PNG], false);
  assert.deepEqual(noVision, [{ name: 'photo.png', reason: '当前模型看不到图片' }]);

  const empty = undeliverableAttachments([{ name: 'empty.png', mime: 'image/png', bytesBase64: '' }], true);
  assert.deepEqual(empty, [{ name: 'empty.png', reason: '内容为空或读取失败' }]);

  assert.deepEqual(undeliverableAttachments([PNG], true), [], 'a deliverable image is not reported');
  assert.deepEqual(undeliverableAttachments(null, true), []);
});
