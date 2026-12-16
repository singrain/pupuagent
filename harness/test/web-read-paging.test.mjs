import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NetworkAccess, WEB_READ_CHARS } from '../tool/network.mjs';

const payload = reply => JSON.parse(reply.content[0].text);

// One long page: first half all A, second half all B — easy to see which part was read.
const longPage = (network, body) => {
  const read = network.tools().find(tool => tool.name === 'web_read');
  return args => read.execute('web', { url: 'https://example.com/long', ...args }).then(payload);
};

test('a long page can be read to the end, one window at a time', async () => {
  const body = 'A'.repeat(WEB_READ_CHARS * 2) + 'B'.repeat(WEB_READ_CHARS);
  const network = new NetworkAccess(async url => ({ url, fetchedAt: '2026-11-19T00:00:00Z', type: 'text/plain', body }));
  const read = longPage(network, body);

  const first = await read({});
  assert.equal(first.text.length, WEB_READ_CHARS);
  assert.equal(first.total, body.length);
  assert.equal(first.truncated, true);
  assert.equal(first.nextOffset, WEB_READ_CHARS);
  assert.equal(first.offset, undefined, 'the first window does not need an offset');

  const second = await read({ offset: first.nextOffset });
  assert.equal(second.offset, WEB_READ_CHARS);
  assert.ok(second.text.startsWith('A'), 'still inside the first half');
  assert.equal(second.nextOffset, WEB_READ_CHARS * 2);

  const third = await read({ offset: second.nextOffset });
  assert.ok(third.text.startsWith('B'));
  assert.equal(third.truncated, false);
  assert.equal(third.nextOffset, undefined, 'nothing left to ask for');
  assert.equal(third.total, body.length);

  // The three parts must concatenate to exactly the whole, in order.
  assert.equal(first.text + second.text + third.text, body);
});

test('a short page says it is complete instead of asking for another window', async () => {
  const body = 'short page';
  const network = new NetworkAccess(async url => ({ url, fetchedAt: '2026-11-19T00:00:00Z', type: 'text/plain', body }));
  const page = await longPage(network, body)({});
  assert.equal(page.text, body);
  assert.equal(page.truncated, false);
  assert.equal(page.nextOffset, undefined);
  assert.equal(page.offset, undefined);
});

test('an offset past the end comes back empty rather than thrown', async () => {
  const body = 'tiny';
  const network = new NetworkAccess(async url => ({ url, fetchedAt: '2026-11-19T00:00:00Z', type: 'text/plain', body }));
  const page = await longPage(network, body)({ offset: 9_999 });
  assert.equal(page.text, '');
  assert.equal(page.truncated, false);
  assert.equal(page.nextOffset, undefined);
});

test('the same offset twice returns the same text, so a retry is safe', async () => {
  const body = 'x'.repeat(WEB_READ_CHARS + 500);
  const network = new NetworkAccess(async url => ({ url, fetchedAt: '2026-11-19T00:00:00Z', type: 'text/plain', body }));
  const read = longPage(network, body);
  const a = await read({ offset: 100 });
  const b = await read({ offset: 100 });
  assert.equal(a.text, b.text);
  assert.equal(a.nextOffset, b.nextOffset);
});
