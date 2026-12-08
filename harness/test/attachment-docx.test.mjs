import assert from 'node:assert/strict';
import {test} from 'node:test';
import {inlineTextAttachments, undeliverableAttachments} from '../agent/pi-engine.mjs';

// A .docx used to arrive as application/octet-stream: the file was accepted, carried nowhere, and
// reported as "this type is not supported". The desktop app now reads Word documents with the same
// system reader it uses for PDFs, so these guard the two halves of that contract: text that is
// there gets inlined, and a document with no text is explained per item instead of disappearing.

const WORD_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function wordItem(extra = {}) {
  return {
    id: 'att-word',
    name: 'Remote新老包买量差异专项调研报告.docx',
    mime: WORD_MIME,
    bytesBase64: Buffer.from('PK\u0003\u0004 word bytes', 'utf8').toString('base64'),
    ...extra,
  };
}

test('a Word document contributes the text the system reader extracted', () => {
  const body = '结论：新包 3.0 更贵，主要体现为同一投放网络内部的点击成本更高。';
  const inline = inlineTextAttachments([wordItem({docxText: body})]);
  assert.equal(inline.length, 1);
  assert.match(inline[0].text, /\.docx（Word 提取的文字）/);
  assert.ok(inline[0].text.includes(body), 'the extracted text travels with the message');
});

test('a Word file named .docx is recognised even without the exact mime', () => {
  const inline = inlineTextAttachments([wordItem({mime: 'application/octet-stream', docxText: '正文'})]);
  assert.equal(inline.length, 1, 'the extension alone is enough to carry the text');
});

test('a Word document with no extractable text is explained, not silently dropped', () => {
  const refused = undeliverableAttachments(
    [wordItem({docxTextError: '里面没有可提取的文字'})],
    false,
  );
  assert.equal(refused.length, 1);
  assert.match(refused[0].reason, /Word/);
  assert.match(refused[0].reason, /里面没有可提取的文字/);
});

test('the same Word item is never both delivered and refused', () => {
  const item = wordItem({docxText: '正文'});
  assert.equal(inlineTextAttachments([item]).length, 1);
  assert.equal(undeliverableAttachments([item], false).length, 0);
});
