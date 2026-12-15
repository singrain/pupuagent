import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { RemoteBridge } from '../remote/remote.mjs';
import { TemporaryTunnel } from '../remote/remote-tunnel.mjs';

function fixture(t) {
  const processes = [], urls = [];
  const tunnel = new TemporaryTunnel(url => urls.push(url), { spawnProcess: () => {
    const child = new EventEmitter(); child.stderr = new EventEmitter();
    child.kill = () => { child.killed = true; };
    processes.push(child); return child;
  } });
  t.after(() => tunnel.stop());
  const publish = (index, name) => processes[index].stderr.emit('data', Buffer.from(`https://${name}.trycloudflare.com`));
  return { tunnel, processes, urls, publish };
}

test('explicit renewal replaces a live tunnel; late old exit cannot erase the new URL', async t => {
  const f = fixture(t);
  const first = f.tunnel.start(1234); f.publish(0, 'first'); await first;
  assert.equal(await f.tunnel.start(1234), 'https://first.trycloudflare.com');
  const renewed = f.tunnel.start(1234, { renew: true });
  assert.equal(f.processes[0].killed, true);
  assert.equal(f.tunnel.start(1234, { renew: true }), renewed);
  f.publish(1, 'second');
  assert.equal(await renewed, 'https://second.trycloudflare.com');
  f.processes[0].emit('exit', 0);
  assert.equal(f.urls.at(-1), 'https://second.trycloudflare.com');
});

test('failed generation can retry and stopping a pending generation settles its request', async t => {
  const f = fixture(t);
  const failed = f.tunnel.start(1234);
  f.processes[0].emit('error', new Error('fixture failure'));
  await assert.rejects(failed, /TUNNEL_UNAVAILABLE/);
  const retry = f.tunnel.start(1234);
  f.tunnel.stop();
  await assert.rejects(retry, /TUNNEL_UNAVAILABLE/);
  const final = f.tunnel.start(1234); f.publish(2, 'recovered');
  assert.equal(await final, 'https://recovered.trycloudflare.com');
});

// Startup reuses an in-flight tunnel; only the explicit settings action renews it.
test('bridge passes renewal through and preserves paired devices', async () => {
  const bridge = new RemoteBridge({ port: 1234 });
  bridge.enabled = true;
  bridge.devices.set('fixture', { id: 'fixture', expires: null });
  const options = [];
  bridge.tunnel = { start: async (port, opts) => {
    assert.equal(port, 1234); options.push(opts);
    bridge.publicURL = `https://fixture-${options.length}.trycloudflare.com`;
  } };
  await bridge.temporaryURL();
  const renewed = await bridge.temporaryURL({ renew: true });
  assert.deepEqual(options, [{ renew: false }, { renew: true }]);
  assert.equal(renewed.publicURL, 'https://fixture-2.trycloudflare.com');
  assert.equal(renewed.devices.length, 1);
});

test('a rate limited tunnel says so instead of looking like a random failure', async t => {
  const f = fixture(t);
  const pending = f.tunnel.start(1234);
  f.processes[0].stderr.emit('data', Buffer.from(
    'ERR quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed',
  ));
  await assert.rejects(pending, /TUNNEL_RATE_LIMITED/);
});

test('failed temporary switch keeps the fixed origin, clearing temporary stops the tunnel', async () => {
  const bridge = new RemoteBridge({port:0});
  bridge.enabled = true;
  bridge.setURL('https://mac.example');
  const tunnel = bridge.tunnel;
  tunnel.start = async () => { tunnel.stop(); throw Error('TUNNEL_RATE_LIMITED'); };
  await assert.rejects(bridge.temporaryURL({ renew:true }), /TUNNEL_RATE_LIMITED/);
  assert.equal(bridge.status().publicURL,'https://mac.example');
  tunnel.start = async () => { tunnel.onURL('https://test.trycloudflare.com'); };
  await bridge.temporaryURL();
  assert.equal(bridge.status().temporary,true);
  let stopped = false;
  tunnel.stop = () => { stopped = true; tunnel.onURL(null); };
  bridge.setURL('');
  assert.equal(stopped,true);
  assert.equal(bridge.status().temporary,false);
  assert.equal(bridge.status().publicURL,null);
});
