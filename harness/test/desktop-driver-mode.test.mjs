import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const src = await readFile(new URL('../computer/computer-use.mjs', import.meta.url), 'utf8');

test('驱动以 embedded 方式跑，权限才记在 pupu 名下', () => {
  // bundled 模式经 LaunchServices 拉起 CuaDriver.app，TCC 会记在 com.trycua.driver 上，
  // 用户在系统设置里看到的是一个自己没装过的应用。
  assert.match(src, /mode: 'path'/);
  assert.match(src, /'--embedded'/);
});

test('不再经由 open 启动那个 .app', () => {
  assert.ok(!src.includes("'/usr/bin/open'"));
});

test('我们自己起的 daemon 要自己收尾', () => {
  // 由 LaunchServices 托管时进程不归我们；现在是子进程，socket 上停不掉就得 kill。
  assert.match(src, /this\.daemon\?\.kill\(\)/);
});
