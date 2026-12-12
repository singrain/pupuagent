import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const repo = new URL('../../', import.meta.url);
const read = path => readFile(new URL(path, repo), 'utf8');

test('权限弹窗说的是 pupu，不是用户没装过的那个驱动', async () => {
  const swift = await read('macos/Runner/MainFlutterWindow.swift');
  // 权限现在记在宿主名下，再把用户引去添加 CuaDriver.app 就是错的：
  // 那个条目即使开着也不会让 pupu 拿到授权。
  const block = swift.slice(swift.indexOf('case "desktopPermissionHelp"'), swift.indexOf('case "desktopApplications"'));
  assert.ok(!block.includes('Cua Driver'), '权限弹窗仍在提 Cua Driver');
  assert.match(block, /pupu 需要辅助功能权限/);
});

test('点“去授权”要真的把系统授权框叫出来', async () => {
  const swift = await read('macos/Runner/MainFlutterWindow.swift');
  // 断言限定在弹窗那段里：只看整个文件的话，注释或别处的提及就能让测试白过。
  const block = swift.slice(swift.indexOf('case "desktopPermissionHelp"'), swift.indexOf('case "desktopApplications"'));
  // 只打开设置列表是不够的：开关显示开着、实际对不上，正是这次踩的坑。
  assert.match(block, /AXIsProcessTrustedWithOptions\(/);
  assert.match(block, /CGRequestScreenCaptureAccess\(\)/);
});

test('只读与控制两条路径失败时都会给出授权入口', async () => {
  const readOnly = await read('harness/computer/computer-use.mjs');
  const control = await read('harness/computer/desktop-control.mjs');
  assert.match(readOnly, /ask\('desktopPermissionHelp'/);
  assert.match(control, /ask\('desktopPermissionHelp'/);
});

test('设置页留了一个手动入口', async () => {
  const settings = await read('lib/widgets/pupu_settings.dart');
  assert.match(settings, /onRequestScreenPermission/);
  assert.match(settings, /屏幕操作/);
});

test('desktop_call 读到空窗口树时也要给出授权入口', async () => {
  const full = await read('harness/computer/computer-full.mjs');
  // 这条路径不报错，只返回 degraded_reason；不识别它，用户就只看得到“没元素”。
  assert.match(full, /ax_window_unresolved/);
  assert.match(full, /ask\('desktopPermissionHelp'/);
});
