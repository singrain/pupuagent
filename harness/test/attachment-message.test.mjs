import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deliverableImages, undeliverableAttachments, validateAttachments, inlineTextAttachments } from '../agent/pi-engine.mjs';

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
    { name: 'doc.pdf', reason: '这个 PDF 的文字没能读出来（本机没有给出解析结果，不猜内容）' },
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

  // Real binary, with no BOM to justify a decoding: replacement characters mean it must not be
  // pasted in as if it were text.
  const binary = { name: 'blob.txt', mime: 'text/plain', bytesBase64: Buffer.from([0x00, 0x01, 0x02, 0xff, 0x00, 0x10]).toString('base64') };
  assert.deepEqual(inlineTextAttachments([binary]), [], 'bytes that are not text are never smuggled in');

  // UTF-16 with a BOM is a real spreadsheet export, so it is text and must be readable now that
  // 64KB is no longer the ceiling on what counts as a usable attachment.
  const utf16 = { name: 'export.csv', mime: 'text/csv', bytesBase64: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('列A,列B\n1,2', 'utf16le')]).toString('base64') };
  const utf16Parts = inlineTextAttachments([utf16]);
  assert.equal(utf16Parts.length, 1, 'a UTF-16 export is text');
  assert.ok(utf16Parts[0].text.includes('列A'), 'and its characters survive');

  // PDFs: the text comes from the desktop app's system parser and is carried as pdfText. Without
  // it the file is refused here on purpose — a partial decode that looked complete was the bug.
  const pdfBody = [
    '%PDF-1.4',
    '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
    '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
    '3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj',
    '4 0 obj<</Length 44>>stream',
    'BT /F1 12 Tf 72 720 Td (Hello PDF) Tj ET',
    'endstream endobj',
    'trailer<</Root 1 0 R>>',
  ].join('\n');
  const pdf = { name: 'report.pdf', mime: 'application/pdf', bytesBase64: Buffer.from(pdfBody, 'latin1').toString('base64') };
  // A raw PDF is refused here: this side has no trustworthy reader of its own, so it carries the
  // system parser's result and nothing else.
  assert.deepEqual(inlineTextAttachments([pdf]), [], 'a PDF without a system extraction is refused');
  assert.equal(undeliverableAttachments([pdf], true).length, 1, 'and it is explained, not dropped');
  const parsed = { ...pdf, pdfText: 'Hello PDF' };
  const pdfParts = inlineTextAttachments([parsed]);
  assert.equal(pdfParts.length, 1, 'a PDF the system parser read is carried');
  assert.ok(pdfParts[0].text.includes('Hello PDF'), 'its text is carried');
  assert.ok(pdfParts[0].text.includes('report.pdf'), 'and it is named, so the model knows the source');

  // Larger than the old 64KB ceiling but within the new one: this is the size complaint itself.
  const large = { name: 'large.txt', mime: 'text/plain', bytesBase64: Buffer.alloc(200 * 1024, 0x61).toString('base64') };
  assert.equal(inlineTextAttachments([large]).length, 1, '200KB of text is no longer refused');

  const huge = { name: 'huge.txt', mime: 'text/plain', bytesBase64: Buffer.alloc(300 * 1024, 0x61).toString('base64') };
  assert.deepEqual(inlineTextAttachments([huge]), [], 'beyond the ceiling is still reported, not truncated');
});
