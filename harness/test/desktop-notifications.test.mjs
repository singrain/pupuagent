import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const repo = new URL('../../', import.meta.url);
const read = path => readFile(new URL(path, repo), 'utf8');

test('原生侧用系统通知中心，并处理点击', async () => {
  const swift = await read('macos/Runner/MainFlutterWindow.swift');
  assert.match(swift, /UNUserNotificationCenter\.current\(\)\.requestAuthorization/);
  assert.match(swift, /case "showNotification"/);
  // 点通知要能回到对应会话，所以 userInfo 得带上 id。
  assert.match(swift, /userInfo = \["sessionId"/);
  assert.match(swift, /invokeMethod\("notificationClicked"/);
});

test('通知只在“新变未读”时发，不是每次刷新都发', async () => {
  const main = await read('lib/main.dart');
  // 记住发过的会话：否则每几秒就重复提醒一遍同样的未读。
  assert.match(main, /_notifiedSessions/);
  assert.match(main, /if \(total > was\) unawaited\(_notifyNewUnread\(\)\)/);
});

test('正在看的那个会话不弹通知', async () => {
  const main = await read('lib/main.dart');
  assert.match(main, /session\.id == _activeSessionId && _chat/);
});

test('设置页有通知开关', async () => {
  const settings = await read('lib/widgets/pupu_settings.dart');
  assert.match(settings, /tr\("新消息提醒"\)/);
  assert.match(settings, /onNotifications/);
});

test('开关开着就要确保系统授权，不能只显示开着', async () => {
  const main = await read('lib/main.dart');
  const block = main.slice(main.indexOf('通知开关：没存过就是开'), main.indexOf('return;', main.indexOf('通知开关：没存过就是开')));
  // 默认 true + 从不请求授权 = 通知静默发不出去，用户以为自己开了。
  assert.match(block, /if \(_notificationsEnabled\) unawaited\(_native\('requestNotificationAuth'\)\)/);
});

test('原生 case 必须挂在 pupu/desktop 通道上', async () => {
  const swift = await read('macos/Runner/MainFlutterWindow.swift');
  // Dart 的 _native 走 pupu/desktop。写在 pupu/data 的 handler 里，
  // 调用会得到 MissingPluginException 并被静默吞掉——表现就是“什么都没发生”。
  const desktopAt = swift.indexOf('FlutterMethodChannel(name: "pupu/desktop"');
  assert.ok(desktopAt > 0, '找不到 pupu/desktop 通道');
  // 通道定义在文件前部、handler 在末尾，所以从定义处取到结尾。
  const desktopHandler = swift.slice(desktopAt);
  for (const method of ['requestNotificationAuth', 'showNotification', 'setUiLocale']) {
    assert.ok(desktopHandler.includes(`case "${method}"`), `${method} 没挂在 pupu/desktop 上`);
  }
});

test('单实例靠文件锁，且硬退兜底', async () => {
  const swift = await read('macos/Runner/AppDelegate.swift');
  // NSRunningApplication 在 ad-hoc 签名下不一定查得到另一个实例，
  // 而文件锁只看谁拿着这个文件，跟签名无关。
  assert.match(swift, /flock\(instanceLock, LOCK_EX \| LOCK_NB\)/);
  // 在 willFinishLaunching 里判断：晚一步窗口和 Flutter 就起来了。
  assert.match(swift, /applicationWillFinishLaunching/);
  // terminate 排不上队时硬退，否则还可能醒着去抢数据目录。
  assert.match(swift, /exit\(0\)/);
});
