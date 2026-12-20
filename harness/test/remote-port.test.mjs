import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RemoteBridge } from '../remote/remote.mjs';

// Exit isn't always ⌘Q: a kill, crash or shutdown can leave a harness holding
// the port without answering.
async function bridgeAt(port) {
  const root = await mkdtemp(join(tmpdir(), 'port-'));
  const bridge = new RemoteBridge({
    root, port, available: () => true, folders: () => [], revision: () => null, dispatch: () => {},
  });
  return { bridge, root };
}

test('a listener that answers is left alone', async t => {
  let probes = 0;
  const busy = createServer((req, res) => { probes++; res.end('alive'); });
  await new Promise(resolve => busy.listen(0, '127.0.0.1', resolve));
  const port = busy.address().port;
  const { bridge, root } = await bridgeAt(port);

  // Someone serving normally: retries still fail but never kill it.
  await assert.rejects(bridge.listen(), error => error.code === 'EADDRINUSE');
  assert.equal(probes, 0, 'port ownership never depends on a probe to the other service');
  const still = await new Promise(resolve => {
    fetch(`http://127.0.0.1:${port}/`).then(() => resolve(true), () => resolve(false));
  });
  assert.equal(still, true, 'the live listener survives');

  busy.close();
  await rm(root, { recursive: true, force: true });
  t.diagnostic('ok');
});

test('a port that frees up is picked up on retry', async t => {
  const busy = createServer((req, res) => res.end('alive'));
  await new Promise(resolve => busy.listen(0, '127.0.0.1', resolve));
  const port = busy.address().port;
  const { bridge, root } = await bridgeAt(port);

  const pending = bridge.listen();
  // After the first failure it waits to retry; free the port then.
  await new Promise(resolve => setTimeout(resolve, 300));
  await new Promise(resolve => busy.close(resolve));
  await pending;

  const response = await fetch(`http://127.0.0.1:${bridge.port}/api/hub`);
  assert.ok([200, 403, 401].includes(response.status), `served ${response.status}`);
  await bridge.disable();
  await rm(root, { recursive: true, force: true });
});
