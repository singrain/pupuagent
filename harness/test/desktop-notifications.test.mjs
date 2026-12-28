import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const repo = new URL('../../', import.meta.url);
const read = path => readFile(new URL(path, repo), 'utf8');

test('原生侧用系统通知中心，并处理点击', async () => {
  const swift = await read('macos/Runner/MainFlutterWindow.swift');
  assert.match(swift, /UNUserNotificationCenter\.current\(\)\.requestAuthorization/);
  assert.match(swift, /case "showNotification"/);
  // A notification click opens its session, so userInfo carries the id.
  assert.match(swift, /userInfo = \["sessionId"/);
  assert.match(swift, /invokeMethod\("notificationClicked"/);
});

test('通知只在“新变未读”时发，不是每次刷新都发', async () => {
  const main = await read('lib/main.dart');
  // Remember notified sessions, or every few seconds re-notifies the same unread.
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
  const block = main.slice(main.indexOf('Notifications: unset means on'), main.indexOf('return;', main.indexOf('Notifications: unset means on')));
  // Default true + never asking = silent failure; the user thinks it's on.
  assert.match(block, /if \(_notificationsEnabled\)\s+unawaited\(_native\('requestNotificationAuth'\)\)/);
});

test('原生 case 必须挂在 pupu/desktop 通道上', async () => {
  const swift = await read('macos/Runner/MainFlutterWindow.swift');
  // Dart's _native uses pupu/desktop; registered on pupu/data it throws
  // MissingPluginException and is swallowed — "nothing happens".
  const desktopAt = swift.indexOf('FlutterMethodChannel(name: "pupu/desktop"');
  assert.ok(desktopAt > 0, '找不到 pupu/desktop 通道');
  // The channel is defined near the top, handlers at the end: slice from definition to end.
  const desktopHandler = swift.slice(desktopAt);
  for (const method of ['requestNotificationAuth', 'showNotification', 'setUiLocale', 'openLocalPath']) {
    assert.ok(desktopHandler.includes(`case "${method}"`), `${method} 没挂在 pupu/desktop 上`);
  }
});

test('客户端消息里的本机路径在访达中打开或定位', async () => {
  const swift = await read('macos/Runner/MainFlutterWindow.swift');
  assert.match(swift, /case "openLocalPath":/);
  assert.match(swift, /NSWorkspace\.shared\.activateFileViewerSelecting/);
  const main = await read('lib/main.dart');
  assert.match(main, /_desktop\.invokeMethod<void>\('openLocalPath'/);
  assert.match(main, /uri\.host == 'local-path'/);
  assert.match(main, /localPathLinks: true/);
  const markdown = await read('lib/widgets/message_markdown.dart');
  assert.match(markdown, /linkLocalPathsIn/);
});

test('Windows 客户端本机路径经桌面宿主在资源管理器定位', async () => {
  const cpp = await read('windows/runner/desktop_host.cpp');
  assert.match(cpp, /method == "openLocalPath"/);
  assert.match(cpp, /SHOpenFolderAndSelectItems/);
  assert.match(cpp, /FILE_NOT_FOUND/);
  const shell = await read('lib/agent/windows_shell.dart');
  assert.match(shell, /invokeMethod<void>\('openLocalPath'/);
  const chat = await read('lib/widgets/windows_chat.dart');
  assert.match(chat, /WindowsShell\.openLocalPath/);
  assert.match(chat, /windowsLocalPaths: true/);
});

test('单实例的锁抢在 NSApplicationMain 之前', async () => {
  const main = await read('macos/Runner/main.swift');
  const lock = await read('macos/Runner/SingleInstance.swift');
  // MainFlutterWindow in the nib builds the FlutterViewController first, so
  // willFinish/didFinish are too late — the lock must go before NSApplicationMain.
  const lockAt = main.indexOf('PupuInstanceLock(');
  const mainAt = main.indexOf('NSApplicationMain(');
  assert.ok(lockAt >= 0, 'main.swift 里应该有锁');
  assert.ok(mainAt > lockAt, '锁必须在 NSApplicationMain 之前');
  // The file lock is independent of code signing; works with ad-hoc.
  assert.match(lock, /flock\(descriptor, LOCK_EX \| LOCK_NB\)/);
  // Duplicate launch isn't immediate exit: the system delivers notification responses
  // to the new process; forward windowlessly, wait a bit, then exit.
  assert.match(main, /PupuNotificationRelay/);
  assert.match(main, /enqueue\(sessionID:/);
});
