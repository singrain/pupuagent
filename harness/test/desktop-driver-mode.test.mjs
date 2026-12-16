import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const src = await readFile(new URL('../computer/computer-use.mjs', import.meta.url), 'utf8');

test('驱动以 embedded 方式跑，权限才记在 pupu 名下', () => {
  // bundled mode launches CuaDriver.app via LaunchServices; TCC credits com.trycua.driver,
  // seen in Settings as an app never installed.
  assert.match(src, /mode: 'path'/);
  assert.match(src, /'--embedded'/);
});

test('不再经由 open 启动那个 .app', () => {
  assert.ok(!src.includes("'/usr/bin/open'"));
});

test('我们自己起的 daemon 要自己收尾', () => {
  // Under LaunchServices it isn't our child; now it is, so if socket stop fails, kill it.
  assert.match(src, /this\.daemon\?\.kill\(\)/);
});
