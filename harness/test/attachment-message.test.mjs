import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deliverableImages, undeliverableAttachments, validateAttachments, inlineTextAttachments } from '../pi-engine.mjs';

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

test('the backend refuses oversized or mislabelled attachments on its own', () => {
  const big = { name: 'big.png', mime: 'image/png', bytesBase64: Buffer.alloc(11 * 1024 * 1024).toString('base64') };
  assert.match(validateAttachments([big])[0].reason, /超过 10MB/);

  // Declared as a png but the bytes are text: the magic number does not match.
  const liar = { name: 'fake.png', mime: 'image/png', bytesBase64: Buffer.from('not an image').toString('base64') };
  assert.match(validateAttachments([liar])[0].reason, /与声明的图片类型不一致/);

  const many = Array.from({ length: 6 }, (_, i) => ({ name: `f${i}.png`, mime: 'image/png', bytesBase64: PNG.bytesBase64 }));
  assert.match(validateAttachments(many).at(-1).reason, /最多 5 个/);

  // A real one-pixel PNG, so "a valid image passes" is tested with something that actually is one.
  const realPng = { name: 'ok.png', mime: 'image/png',
    bytesBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4X8AAAAASUVORK5CYII=' };
  assert.deepEqual(validateAttachments([realPng]), [], 'a valid image passes its own check');

  // A PNG header that declares an enormous image: refused from the header alone, before anything
  // would try to decode it.
  const bomb = Buffer.from(realPng.bytesBase64, 'base64');
  bomb.writeUInt32BE(100000, 16);
  bomb.writeUInt32BE(100000, 20);
  const bombDraft = { name: 'bomb.png', mime: 'image/png', bytesBase64: bomb.toString('base64') };
  assert.match(validateAttachments([bombDraft])[0].reason, /图片太大/);
});

test('small text files are inlined as text instead of being called undeliverable', () => {
  const txt = { name: 'notes.txt', mime: 'text/plain', bytesBase64: Buffer.from('第一行\n第二行').toString('base64') };
  const parts = inlineTextAttachments([txt]);

  assert.equal(parts.length, 1);
  assert.equal(parts[0].id, 'name:notes.txt', 'each inlined part carries a stable identity');
  assert.ok(parts[0].text.includes('notes.txt'), 'the file is named');
  assert.ok(parts[0].text.includes('第一行'), 'and its text is carried');

  // Not text after all: repeated replacement characters mean it must not be pasted in as if it were.
  const binary = { name: 'blob.txt', mime: 'text/plain', bytesBase64: Buffer.from([0xff, 0xfe, 0x00, 0x01]).toString('base64') };
  assert.deepEqual(inlineTextAttachments([binary]), [], 'invalid UTF-8 is never smuggled in as text');

  const huge = { name: 'huge.txt', mime: 'text/plain', bytesBase64: Buffer.alloc(70 * 1024, 0x61).toString('base64') };
  assert.deepEqual(inlineTextAttachments([huge]), [], 'too large is not truncated, it is reported');
});
