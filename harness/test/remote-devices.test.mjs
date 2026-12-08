import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RemoteBridge } from '../remote/remote.mjs';

const DAY = 24 * 60 * 60 * 1000;

function bridgeAt(clock) {
  return new RemoteBridge({ port: 0, clock, available: () => true, folders: () => [], revision: () => null, dispatch: () => undefined });
}

test('devices untouched for a month drop out of the list', () => {
  const now = 1_700_000_000_000;
  const bridge = bridgeAt(() => now);
  bridge.devices.set('stale', { id: 'stale', createdAt: now - 60 * DAY, lastSeen: now - 31 * DAY, expires: null });
  bridge.devices.set('fresh', { id: 'fresh', createdAt: now - 60 * DAY, lastSeen: now - 2 * DAY, expires: null });

  const ids = bridge.status().devices.map(device => device.id);
  assert.deepEqual(ids, ['fresh']);
});

test('a device that keeps talking stays, and its last seen moves', () => {
  const clock = { now: 1_700_000_000_000 };
  const bridge = bridgeAt(() => clock.now);
  bridge.devices.set('live', { id: 'live', createdAt: clock.now - 60 * DAY, lastSeen: clock.now - 40 * DAY, expires: null });

  clock.now += 1000;
  const device = bridge.touchDevice('live');
  assert.ok(device, 'the device is still recognised');
  assert.equal(device.lastSeen, clock.now);
  assert.deepEqual(bridge.status().devices.map(each => each.id), ['live']);
});

test('status reports when a device was last seen', () => {
  const now = 1_700_000_000_000;
  const bridge = bridgeAt(() => now);
  bridge.devices.set('a', { id: 'a', createdAt: now - 5 * DAY, lastSeen: now - DAY, expires: null });
  const [device] = bridge.status().devices;
  assert.equal(device.lastSeen, now - DAY);
});

test('pairing records what the browser says it is', async t => {
  const seen = [];
  const bridge = new (await import('../remote/remote.mjs')).RemoteBridge({
    root: await (await import('node:fs/promises')).mkdtemp(
      (await import('node:path')).join((await import('node:os')).tmpdir(), 'ua-'),
    ),
    port: 0, available: () => true, folders: () => [], revision: () => null, dispatch: () => {},
  });
  const info = await bridge.enable();
  t.after(() => bridge.disable());
  const base = info.localURL;
  const pair = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Origin: base,
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
    },
    body: JSON.stringify({ code: info.code }),
  });
  assert.equal(pair.status, 200);
  const status = bridge.status();
  seen.push(status.devices[0].label);
  assert.equal(seen[0], 'macOS · Chrome');
});
