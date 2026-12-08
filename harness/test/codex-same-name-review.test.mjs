import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { deflateSync } from 'node:zlib';
import { PiEngine } from '../agent/pi-engine.mjs';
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

async function fakeProvider(onRequest, status = 200) {
  const seen = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    seen.push(raw);
    await onRequest?.(raw);
    if (status !== 200) {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'fixture unauthorized' } }));
      return;
    }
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

test('same-name attachments keep independent rejection and delivery by stable id', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-same-name-'));
  const provider = await fakeProvider();
  t.after(async () => { provider.close(); await rm(root, { recursive: true, force: true }); });
  const {engine, config} = await engineFor(root, provider.baseUrl);
  let results=[];
  await engine.run(config,'fixture-key','read the valid attachment',()=>{},false,{
    attachments:[
      {id:'valid',name:'same.txt',mime:'text/plain',bytesBase64:Buffer.from('VALID_DISTINCT_CONTENT').toString('base64')},
      {id:'empty',name:'same.txt',mime:'text/plain',bytesBase64:''},
    ],onAttachmentResult:r=>{results=r;}
  });
  assert.ok(provider.seen[0].includes('VALID_DISTINCT_CONTENT'),'valid file was actually sent');
  assert.equal(results.find(r=>r.id==='empty').delivered,false);
  assert.equal(results.find(r=>r.id==='valid').delivered,true,'a different same-name refusal must not overwrite delivered item');
});
