import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const repo = new URL('../../', import.meta.url);
const read = path => readFile(new URL(path, repo), 'utf8');

test('权限弹窗说的是 pupu，不是用户没装过的那个驱动', async () => {
  const swift = await read('macos/Runner/MainFlutterWindow.swift');
  // 权限现在记在宿主名下，再把用户引去添加 CuaDriver.app 就是错的：
  // 那个条目即使开着也不会让 pupu 拿到授权。
  const block = swift.slice(swift.indexOf('private func presentPermissionHelp'), swift.indexOf('private func showDesktopAlert'));
  assert.ok(!block.includes('Cua Driver'), '权限弹窗仍在提 Cua Driver');
  assert.match(block, /pupu 需要辅助功能权限/);
});

test('点“去授权”要真的把系统授权框叫出来', async () => {
  const swift = await read('macos/Runner/MainFlutterWindow.swift');
  // 断言限定在弹窗那段里：只看整个文件的话，注释或别处的提及就能让测试白过。
  const block = swift.slice(swift.indexOf('private func presentPermissionHelp'), swift.indexOf('private func showDesktopAlert'));
  // 只打开设置列表是不够的：开关显示开着、实际对不上，正是这次踩的坑。
  assert.match(block, /AXIsProcessTrustedWithOptions\(/);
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

test('权限缺失时，驱动给的是空树加结构化原因，不是文字', async () => {
  const { needsAccessibilityPermission } = await import('../computer/computer-full.mjs');
  // 这组数据是实测抓下来的：content 里只有 elements=0，
  // 那句 degraded_reason 是外层渲染补的，驱动自己没写过。
  const real = {
    content: [{ type: 'text', text: 'window_id=51 pid=739 elements=0\n\n' }],
    structuredContent: {
      app_name: 'Safari浏览器',
      background_input: { exact_window: { pid: 739, status: 'ax_unresolved', window_id: 51 } },
    },
  };
  assert.equal(needsAccessibilityPermission(real), true);
});

test('正常读到的窗口不会被误判成缺权限', async () => {
  const { needsAccessibilityPermission } = await import('../computer/computer-full.mjs');
  const ok = {
    content: [{ type: 'text', text: 'window_id=51 elements=22\n\n- [0] AXWindow "Safari"' }],
    structuredContent: { background_input: { exact_window: { status: 'ok' } } },
  };
  assert.equal(needsAccessibilityPermission(ok), false);
});

test('驱动直接报 NOT granted 也认得出来', async () => {
  const { needsAccessibilityPermission } = await import('../computer/computer-full.mjs');
  assert.equal(needsAccessibilityPermission({ content: [{ type: 'text', text: '❌ Accessibility: NOT granted.' }] }), true);
});

test('读不到窗口时，整条链路真的会发出授权请求', async () => {
  const { FullComputerUse } = await import('../computer/computer-full.mjs');
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const calls = [];
  const host = async method => {
    calls.push(method);
    if (method === 'desktopConfirmTool') return { approved: true, targets: [{ pid: 739 }] };
    return {};
  };
  // 驱动在缺权限时不会报错，只回一个空树加结构化原因——照实模拟。
  const fake = {
    start: async () => {},
    close: async () => {},
    call: async name => {
      if (name === 'check_permissions') return { content: [{ type: 'text', text: '❌ Accessibility: NOT granted.' }], structuredContent: { accessibility: false } };
      if (name === 'get_window_state') return { content: [{ type: 'text', text: 'window_id=51 pid=739 elements=0\n\n' }],
        structuredContent: { background_input: { exact_window: { status: 'ax_unresolved' } } } };
      return { content: [{ type: 'text', text: '[]' }] };
    },
  };
  const root = await mkdtemp(join(tmpdir(), 'pupu-e2e-'));
  const desk = new FullComputerUse(root, host, () => fake);
  await desk.catalogExecute({ name: 'get_window_state', arguments: { pid: 739, window_id: 51 }, goal: '看窗口' },
    { provider: 'test', files: { roots: [], check: () => true }, imagesSupported: false });
  assert.ok(calls.includes('desktopPermissionHelp'), '没有发出授权请求');
});

test('正常读到窗口时不会弹授权框', async () => {
  const { FullComputerUse } = await import('../computer/computer-full.mjs');
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const calls = [];
  const host = async method => {
    calls.push(method);
    if (method === 'desktopConfirmTool') return { approved: true, targets: [{ pid: 739 }] };
    return {};
  };
  const fake = {
    start: async () => {},
    close: async () => {},
    call: async name => {
      if (name === 'check_permissions') return { content: [{ type: 'text', text: '✅ Accessibility: granted.' }], structuredContent: { accessibility: true } };
      if (name === 'get_window_state') return { content: [{ type: 'text', text: 'window_id=51 elements=22\n\n- [0] AXWindow "Safari"' }],
        structuredContent: { background_input: { exact_window: { status: 'ok' } } } };
      return { content: [{ type: 'text', text: '[]' }] };
    },
  };
  const root = await mkdtemp(join(tmpdir(), 'pupu-e2e-ok-'));
  const desk = new FullComputerUse(root, host, () => fake);
  await desk.catalogExecute({ name: 'get_window_state', arguments: { pid: 739, window_id: 51 }, goal: '看窗口' },
    { provider: 'test', files: { roots: [], check: () => true }, imagesSupported: false });
  assert.ok(!calls.includes('desktopPermissionHelp'), '正常读取不该弹授权框');
});

test('权限说明框不会给自己留一个“始终允许”', async () => {
  const swift = await read('macos/Runner/MainFlutterWindow.swift');
  const block = swift.slice(swift.indexOf('private func presentPermissionHelp'), swift.indexOf('private func showDesktopAlert'));
  // 记下来只会让下次不再提醒，权限却一点没给——这次就是这么被绕过去的。
  assert.match(block, /args\["_notice"\]\s*=\s*true/);
  // 通知类弹窗不读已有信任，否则被缓存过一次就再也不弹。
  assert.match(swift, /let savedGrant: \[String: Any\]\? = isNotice \? nil : saved/);
  assert.match(swift, /if key != nil && !isNotice \{ alert\.addButton/);
});

test('“去授权”会先清掉旧授权，再叫系统框、开设置', async () => {
  const swift = await read('macos/Runner/MainFlutterWindow.swift');
  const block = swift.slice(swift.indexOf('private func presentPermissionHelp'), swift.indexOf('private func showDesktopAlert'));
  // ad-hoc 下每次构建都换身份：旧记录留着，系统就以为已授权而不弹框，
  // 列表里那个开关看着是开的却对不上当前二进制。
  assert.match(block, /resetGrant/);
  // 两个权限都要清：屏幕录制也会粘旧记录，只清辅助功能就会变成
  // “辅助功能能用、截屏静默失败”。
  assert.match(block, /resetGrant\("Accessibility"/);
  assert.match(block, /resetGrant\("ScreenCapture"/);
  assert.match(block, /AXIsProcessTrustedWithOptions/);
  assert.match(block, /NSWorkspace\.shared\.open/);
  // 读树、点击、输入只需要辅助功能。在这里要屏幕录制，用户会看到
  // “想录制你的屏幕”的框，而当下并不需要它。
  // 要屏幕录制是可以的，但得先看真的缺（Preflight），否则已授权时又弹一次。
  const preflight = block.indexOf('CGPreflightScreenCaptureAccess');
  const request = block.indexOf('CGRequestScreenCaptureAccess');
  assert.ok(preflight >= 0, '没有先用 Preflight 判断');
  assert.ok(request > preflight, '请求屏幕录制前没检查是否已授权');
});

test('系统授权提示必须在主线程发起', async () => {
  const swift = await read('macos/Runner/MainFlutterWindow.swift');
  const block = swift.slice(swift.indexOf('private func presentPermissionHelp'), swift.indexOf('private func showDesktopAlert'));
  // 弹窗回调不在主线程。不在主线程发起的话，系统提示框不发也不报错：
  // 设置页开了，pupu 还是关的，用户只能自己找。
  const promptAt = block.indexOf('AXIsProcessTrustedWithOptions');
  const mainAt = block.indexOf('DispatchQueue.main.async');
  assert.ok(mainAt >= 0, '没有切到主线程');
  assert.ok(promptAt > mainAt, '系统提示不在主线程里');
});

test('窗口在别的桌面时，空树不会误报成缺权限', async () => {
  const { FullComputerUse } = await import('../computer/computer-full.mjs');
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const calls = [];
  const host = async method => {
    calls.push(method);
    if (method === 'desktopConfirmTool') return { approved: true, targets: [{ pid: 739 }] };
    return {};
  };
  // 同样的空树 + ax_unresolved，但权限是有的——那就是窗口不在这里，别去打扰用户。
  const fake = {
    start: async () => {},
    close: async () => {},
    call: async name => {
      if (name === 'check_permissions') return { content: [{ type: 'text', text: '✅ Accessibility: granted.' }], structuredContent: { accessibility: true } };
      return { content: [{ type: 'text', text: 'window_id=51 pid=739 elements=0\n\n' }],
        structuredContent: { background_input: { exact_window: { status: 'ax_unresolved' } } } };
    },
  };
  const root = await mkdtemp(join(tmpdir(), 'pupu-e2e-space-'));
  const desk = new FullComputerUse(root, host, () => fake);
  await desk.catalogExecute({ name: 'get_window_state', arguments: { pid: 739, window_id: 51 }, goal: '看窗口' },
    { provider: 'test', files: { roots: [], check: () => true }, imagesSupported: false });
  assert.ok(!calls.includes('desktopPermissionHelp'), '窗口在别处时不该弹权限框');
});

test('权限状态只看结构化字段也能认出来', async () => {
  const { FullComputerUse } = await import('../computer/computer-full.mjs');
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const calls = [];
  const host = async method => {
    calls.push(method);
    if (method === 'desktopConfirmTool') return { approved: true, targets: [{ pid: 739 }] };
    return {};
  };
  // 文本里没有任何 NOT granted 字样，只有结构化字段说 false。
  const fake = {
    start: async () => {},
    close: async () => {},
    call: async name => {
      if (name === 'check_permissions') return { content: [{ type: 'text', text: 'permissions' }], structuredContent: { accessibility: false } };
      return { content: [{ type: 'text', text: 'window_id=51 pid=739 elements=0\n\n' }],
        structuredContent: { background_input: { exact_window: { status: 'ax_unresolved' } } } };
    },
  };
  const root = await mkdtemp(join(tmpdir(), 'pupu-e2e-struct-'));
  const desk = new FullComputerUse(root, host, () => fake);
  await desk.catalogExecute({ name: 'get_window_state', arguments: { pid: 739, window_id: 51 }, goal: '看窗口' },
    { provider: 'test', files: { roots: [], check: () => true }, imagesSupported: false });
  assert.ok(calls.includes('desktopPermissionHelp'), '结构化字段说没权限，却没弹框');
});
