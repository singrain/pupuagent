import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deliverableImages, undeliverableAttachments } from '../pi-engine.mjs';

// The submit shape is the part most likely to be got wrong, so it is asserted directly rather
// than inferred from "a request was sent". Offline: no model, no network, no SDK session.

const PNG = { name: 'photo.png', mime: 'image/png', bytesBase64: 'AAAABBBB' };
const PDF = { name: 'doc.pdf', mime: 'application/pdf', bytesBase64: 'AAAABBBB' };

test('an image-capable model gets {data, mimeType} entries for the prompt option', () => {
  const images = deliverableImages([PNG], true);

  // The prompt call is prompt(text, options) and its entries are {data, mimeType} — read out of
  // the installed package. Passing a message object instead threw text.startsWith is not a
  // function, so no request reached the model at all.
  assert.deepEqual(images, [{ data: 'AAAABBBB', mimeType: 'image/png' }]);
});

test('a text-only model gets no images option, with nothing invented', () => {
  assert.deepEqual(deliverableImages([PNG], false), [],
    'no placeholder may be fabricated on the user behalf');
});

test('non-image attachments never become images', () => {
  assert.deepEqual(deliverableImages([PDF], true), []);
  assert.deepEqual(deliverableImages([PDF, PNG], true), [{ data: 'AAAABBBB', mimeType: 'image/png' }],
    'only the image rides along');
});

test('malformed entries are ignored rather than guessed at', () => {
  assert.deepEqual(deliverableImages([{ mime: 'image/png' }], true), [], 'no bytes: unusable');
  assert.deepEqual(deliverableImages([{ bytesBase64: '', mime: 'image/png' }], true), []);
  assert.deepEqual(deliverableImages(null, true), []);
  assert.deepEqual(deliverableImages(undefined, true), []);
  assert.deepEqual(deliverableImages(['nonsense'], true), []);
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
