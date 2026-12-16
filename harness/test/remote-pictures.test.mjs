import assert from 'node:assert/strict';
import { test } from 'node:test';
import { request as httpRequest } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RemoteBridge } from '../remote/remote.mjs';

// Images reached the web page via message.images; without projection they'd never arrive.
async function fixture(t, messages) {
  const root = await mkdtemp(join(tmpdir(), 'pics-'));
  const bridge = new RemoteBridge({
    root, port: 0, available: () => true, folders: () => [], revision: () => null,
    dispatch: (request, query) => (query && request.method === 'open_session'
      ? { id: 's1', title: 'One', messages, total: messages.length, revision: 1 }
      : undefined),
  });
  const info = await bridge.enable();
  t.after(async () => { await bridge.disable(); await rm(root, { recursive: true, force: true }); });
  const base = info.localURL;
  let cookie = '', csrf = '';
  const post = (path, body) => new Promise((resolve, reject) => {
    const req = httpRequest(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base, 'X-Pupu-CSRF': csrf, Cookie: cookie },
    }, response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, value: JSON.parse(text || '{}'), headers: response.headers }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
  const paired = await post('/api/pair', { code: info.code });
  cookie = paired.headers['set-cookie'][0].split(';')[0];
  csrf = paired.value.csrf;
  return post;
}

test('image blocks are announced with their index, without the bytes', async t => {
  const post = await fixture(t, [
    { role: 'assistant', content: [{ type: 'text', text: '看这个' }] },
    { role: 'user', content: [
      { type: 'text', text: '两张图' },
      { type: 'image', mimeType: 'image/png', data: 'AAA' },
      { type: 'image', mimeType: 'image/jpeg', data: 'BBB' },
    ] },
  ]);
  const result = await post('/api/query', { method: 'open_session', sessionId: 's1' });
  assert.equal(result.status, 200);
  const [, second] = result.value.messages;
  assert.deepEqual(second.images, [{ index: 1 }, { index: 2 }], 'index points at the block position');
  assert.equal(JSON.stringify(result.value).includes('BBB'), false, 'bytes stay out of the payload');
  assert.equal(result.value.messages[0].images, undefined, 'text-only messages keep their shape');
});

test('the shape history already sends survives untouched', async t => {
  // history.open already gives { id, role, text, images: [{index, mimeType, bytes}] };
  // this layer must not touch it or the page sees no images.
  const post = await fixture(t, [
    { id: 'm1', role: 'assistant', text: '看这个', images: [{ index: 0, mimeType: 'image/png', bytes: 1234 }] },
  ]);
  const result = await post('/api/query', { method: 'open_session', sessionId: 's1' });
  assert.equal(result.status, 200);
  assert.deepEqual(result.value.messages[0].images, [{ index: 0, mimeType: 'image/png', bytes: 1234 }]);
});
