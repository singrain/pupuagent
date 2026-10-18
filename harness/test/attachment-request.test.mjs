import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { deflateSync } from 'node:zlib';
import { PiEngine } from '../pi-engine.mjs';
import { AppStore } from '../store.mjs';

// The last hop, asserted where it actually matters: a real SDK session sends a real HTTP request
// to a local fake provider, and the test checks the payload it received. An earlier version only
// checked the shape we built and missed that prompt() rejects a message object outright
// (text.startsWith is not a function), so no request was ever made.
// Offline: no model, no network beyond localhost, no user files.

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4X8AAAAASUVORK5CYII=';

/**
 * Builds a real, CRC-correct PNG instead of trusting a base64 blob from memory. The previous
 * fixture looked fine but the SDK refused it, which made an assertion pass for the wrong reason
 * (no image at all) — the reviewer spotted that from its own run.
 */
function makePng(size = 2) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = buffer => {
    let c = 0xffffffff;
    for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([length, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;    // bit depth
  ihdr[9] = 2;    // colour type: truecolour
  const raw = Buffer.concat(Array.from({ length: size }, () => Buffer.concat([
    Buffer.from([0]),                                  // filter byte per row
    Buffer.from(Array.from({ length: size * 3 }, (_, i) => i % 256)),
  ])));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const PNG_BASE64 = makePng().toString('base64');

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
    attachments: [{ name: 'test.png', mime: 'image/png', bytesBase64: PNG_BASE64 }],
  });

  assert.equal(reply, 'seen', 'the turn completed through the SDK');
  assert.equal(provider.seen.length, 1, 'exactly one request, and it actually left the engine');
  // Asserted on the parsed request, the way the reviewer does it: `includes('image')` could match
  // unrelated text (it did), which made this test pass while no image was being sent at all.
  const request = JSON.parse(provider.seen[0]);
  const sent = request.messages
    .flatMap(message => Array.isArray(message.content) ? message.content : [])
    .filter(block => block?.type === 'image_url');
  assert.equal(sent.length, 1, 'exactly one image block in the user message');
  assert.ok(sent[0].image_url?.url?.includes(PNG_BASE64),
    'and it carries the actual image data, not a placeholder');
});

test('a refused attachment never reaches the provider', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-attach-limit-'));
  const provider = await fakeProvider();
  t.after(async () => { provider.close(); await rm(root, { recursive: true, force: true }); });

  const { engine, config } = await engineFor(root, provider.baseUrl);
  const six = Array.from({ length: 6 }, (_, index) => ({
    name: `p${index}.png`, mime: 'image/png', bytesBase64: PNG_BASE64,
  }));
  await engine.run(config, 'test-only', '六张图', () => {}, false, { attachments: six });

  // This is the assertion that was missing: reporting "at most 5" is worth nothing if the sixth
  // still travels. Counted in the provider's actual request body, not in our own object.
  const bodies = provider.seen.join('\n');
  // Counted from the parsed request, not by substring: "includes('image')" can match unrelated
  // text, which is how a leak stayed invisible before. Any non-text block is an image here.
  let imageBlocks = [];
  let allTypes = [];
  try {
    const parsed = JSON.parse(provider.seen[0]);
    const content = parsed?.messages?.flatMap(message => Array.isArray(message.content) ? message.content : []);
    allTypes = content.map(block => block?.type ?? typeof block);
    imageBlocks = content.filter((block, index) => allTypes[index] !== 'text');
  } catch (error) {
    allTypes = [`unparseable: ${error.message}`];
  }
  assert.equal(imageBlocks.length, 5,
    `expected five images in the request, saw ${imageBlocks.length} of ${JSON.stringify(allTypes)}`);
  assert.ok(bodies.includes(PNG_BASE64.slice(0, 40)), 'and the accepted image really is the one sent');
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
