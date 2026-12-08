import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { PiEngine } from '../agent/pi-engine.mjs';
import { AppStore } from '../store.mjs';

// The delivery report must say "delivered" when the provider accepted the request, even if the run
// then ended through a path that is not a clean success. This is the bug the user reported: a PDF
// arrived, the model answered, and the UI still said the attachment had not been delivered.
// Offline: no model, no network beyond localhost, no user files.

async function fakeProvider({ finishReason = 'stop', status = 200 } = {}) {
  const seen = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    seen.push(raw);
    if (status !== 200) {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'fixture unauthorized' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: 'r', object: 'chat.completion.chunk', created: 1, model: 'fixture',
      choices: [{ index: 0, delta: { role: 'assistant', content: 'seen' }, finish_reason: finishReason }] })}\n\ndata: [DONE]\n\n`);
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
  return { engine, config: { provider: 'pupu-custom', model: 'fixture', baseUrl } };
}

const TXT = Buffer.from('夹具正文，不含任何真实内容。', 'utf8').toString('base64');

test('a delivered attachment stays delivered when the run ends truncated', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-attach-confirm-'));
  const provider = await fakeProvider({ finishReason: 'length' });
  t.after(async () => { provider.close(); await rm(root, { recursive: true, force: true }); });

  const { engine, config } = await engineFor(root, provider.baseUrl);
  let results = [];
  await engine.run(config, 'test-only', '读一下这个文件', () => {}, false, {
    attachments: [{ id: 'att-txt-1', name: 'fixture.txt', mime: 'text/plain', bytesBase64: TXT }],
    onAttachmentResult: value => { results = value; },
  }).then(
    () => { throw new Error('the fixture ends truncated, so run() must reject'); },
    () => {},
  );

  const delivered = results.filter(entry => entry.delivered === true);
  assert.equal(delivered.length, 1, 'the file entered the request the provider answered');
  assert.equal(delivered[0].id, 'att-txt-1', 'matched by the id the caller assigned, never by name');
  const request = JSON.parse(provider.seen[0]);
  const sentText = request.messages
    .flatMap(message => Array.isArray(message.content) ? message.content : [message.content])
    .map(part => (part && typeof part === 'object' ? part.text : part))
    .filter(part => typeof part === 'string')
    .join('\n');
  assert.ok(sentText.includes('夹具正文'), 'and its text really was in the payload the provider received');
});

test('a refused request never claims delivery', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-attach-confirm-401-'));
  const provider = await fakeProvider({ status: 401 });
  t.after(async () => { provider.close(); await rm(root, { recursive: true, force: true }); });

  const { engine, config } = await engineFor(root, provider.baseUrl);
  let results = [];
  await engine.run(config, 'test-only', '读一下这个文件', () => {}, false, {
    attachments: [{ id: 'att-txt-2', name: 'fixture.txt', mime: 'text/plain', bytesBase64: TXT }],
    onAttachmentResult: value => { results = value; },
  }).catch(() => {});

  assert.equal(results.some(entry => entry.delivered === true), false,
    'no assistant-side event happened, so nothing may be reported as delivered');
});
