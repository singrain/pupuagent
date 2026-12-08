import assert from 'node:assert/strict';
import {test} from 'node:test';
import {inlineTextAttachments, undeliverableAttachments} from '../agent/pi-engine.mjs';

// The per-file ceiling is not a budget: one request can carry many files that are each small enough
// on their own and still add up to more text than belongs in the context. The whole request is
// bounded, and whatever crosses the line is explained rather than quietly trimmed.

test('text inlined for one request is bounded in aggregate, and the excess is explained', () => {
  const body = 'A'.repeat(250 * 1024);
  const items = Array.from({length: 33}, (_, index) => ({
    id: `att-${index}`,
    name: `part-${index}.txt`,
    mime: 'text/plain',
    bytesBase64: Buffer.from(body, 'utf8').toString('base64'),
  }));
  const inline = inlineTextAttachments(items);
  const total = inline.reduce((sum, part) => sum + Buffer.byteLength(part.text, 'utf8'), 0);
  assert.ok(inline.length < items.length, 'the request does not carry everything it was handed');
  assert.ok(total <= 8 * 1024 * 1024, `the aggregate stays under the ceiling (was ${total})`);
  const rejected = undeliverableAttachments(items, true);
  assert.ok(rejected.length >= 1, 'what the budget kept out is reported, not silently dropped');
  assert.match(rejected[0].reason, /合计上限/, 'and the reason blames the total, not the file');
});

test('a PDF the system parser read is carried and does not inflate past the same budget', () => {
  const small = {
    id: 'pdf-small',
    name: 'brief.pdf',
    mime: 'application/pdf',
    bytesBase64: Buffer.from('%PDF-1.4 fake', 'latin1').toString('base64'),
    pdfText: '一句话的正文',
  };
  assert.equal(inlineTextAttachments([small]).length, 1, 'the extracted text is carried');

  const huge = {...small, id: 'pdf-huge', pdfText: 'A'.repeat(9 * 1024 * 1024)};
  assert.deepEqual(inlineTextAttachments([huge]), [], 'an extraction that alone busts the budget is not carried');
  const rejected = undeliverableAttachments([huge], true);
  assert.equal(rejected.length, 1, 'and it is reported instead of being trimmed in silence');
  assert.match(rejected[0].reason, /合计上限/);
});
