import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AppStore } from '../store.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';

async function engine(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-abort-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new AppStore(root);
  await store.init();
  const instance = new PiEngine(store);
  await instance.init();
  return instance;
}

test('stopping a turn does not wait for desktop control to close', async t => {
  const instance = await engine(t);
  let aborted = false;
  instance.session = { abort: async () => { aborted = true; } };
  // When driver exit or window confirm stalls, this Promise never resolves; previously abort hung here forever.
  instance.desktop = { closeControl: () => new Promise(() => {}) };
  const started = Date.now();
  await instance.abort();
  const waited = Date.now() - started;
  assert.equal(aborted, true, '模型请求必须先停');
  assert.ok(waited < 3000, `中断不能被电脑控制拖住，实际等了 ${waited}ms`);
});

test('a desktop control that closes normally still gets closed before abort returns', async t => {
  const instance = await engine(t);
  let aborted = false, closed = false;
  instance.session = { abort: async () => { aborted = true; } };
  instance.desktop = { closeControl: async () => { closed = true; } };
  await instance.abort();
  assert.equal(aborted, true);
  assert.equal(closed, true);
});
