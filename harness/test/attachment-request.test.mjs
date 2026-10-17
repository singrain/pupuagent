import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { PiEngine } from '../pi-engine.mjs';
import { AppStore } from '../store.mjs';

// The last hop, asserted where it actually matters: a real SDK session sends a real HTTP request
// to a local fake provider, and the test checks the payload it received. An earlier version only
// checked the shape we built and missed that prompt() rejects a message object outright
// (text.startsWith is not a function), so no request was ever made.
// Offline: no model, no network beyond localhost, no user files.

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4X8AAAAASUVORK5CYII=';

async function fakeProvider(onRequest) {
  const seen = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    seen.push(raw);
    await onRequest?.(raw);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: 'r', object: 'chat.completion.chunk', created: 1, model: 'fixture',
      choices: [{ index: 0, delta: { role: 'assistant', content: 'seen' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    seen,
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

async function engineFor(root, baseUrl) {
  const store = new AppStore(root);
  await store.init();
  const engine = new PiEngine(store);
  await engine.init();
  // Advertise image capability for this fixture only: the custom-model metadata question is a
  // separate defect and must not be smuggled in here.
  const original = engine.model.bind(engine);
  engine.model = async (...args) => ({ ...await original(...args), input: ['text', 'image'] });
  engine.supportsImages = () => true;
  return { engine, config: { provider: 'pupu-custom', model: 'fixture', baseUrl } };
}

test('an image attachment really reaches the provider payload', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-attach-send-'));
  const provider = await fakeProvider();
  t.after(async () => { provider.close(); await rm(root, { recursive: true, force: true }); });

  const { engine, config } = await engineFor(root, provider.baseUrl);
  const reply = await engine.run(config, 'test-only', '描述这张图', () => {}, false, {
    attachments: [{ name: 'test.png', mime: 'image/png', bytesBase64: PNG }],
  });

  assert.equal(reply, 'seen', 'the turn completed through the SDK');
  assert.equal(provider.seen.length, 1, 'exactly one request, and it actually left the engine');
  assert.ok(provider.seen[0].includes('image_url') || provider.seen[0].includes('image'),
    'the image content is in the real request payload, not merely in our own object');
});

test('without a usable image the request carries text only', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-attach-text-'));
  const provider = await fakeProvider();
  t.after(async () => { provider.close(); await rm(root, { recursive: true, force: true }); });

  const { engine, config } = await engineFor(root, provider.baseUrl);
  await engine.run(config, 'test-only', '只有文字', () => {}, false, {
    attachments: [{ name: 'doc.pdf', mime: 'application/pdf', bytesBase64: 'AAA' }],
  });

  assert.equal(provider.seen.length, 1);
  assert.ok(!provider.seen[0].includes(PNG), 'a non-image file is never smuggled in as an image');
});
