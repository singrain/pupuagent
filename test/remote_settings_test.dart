import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/widgets/remote_settings.dart';

class RemoteFake extends PreviewHarness {
  final calls = <String>[];
  final devices = <Map<String, dynamic>>[];
  bool enabled = false;
  bool failTunnel = false;
  bool delayTunnel = false;
  bool reconnecting = false;
  bool temporary = false;
  String? address, checkingURL;
  int? expires;
  @override
  Future<Map<String, dynamic>> remoteControl(
    String action, {
    String? url,
    String? deviceId,
  }) async {
    calls.add(action);
    if (action == 'tunnel') {
      if (failTunnel) {
        if (temporary) address = null;
        throw StateError('fixture failure');
      }
      temporary = true;
      reconnecting = delayTunnel;
      address = delayTunnel
          ? null
          : 'https://fixture-${calls.where((call) => call == 'tunnel').length}.example';
    }
    if (action == 'url') {
      temporary = false;
      address = url!.isEmpty ? null : url;
    }
    if (action == 'enable' || action == 'pair') {
      expires = DateTime.now().millisecondsSinceEpoch + 300000;
    }
    if (action == 'disable') expires = null;
    if (action == 'enable') enabled = true;
    if (action == 'disable') enabled = false;
    if (action == 'revoke') {
      if (deviceId == null) {
        devices.clear();
      } else {
        devices.removeWhere((device) => device['id'] == deviceId);
      }
    }
    return {
      'enabled': enabled,
      'localURL': 'http://127.0.0.1:39431',
      'devices': devices,
      if (action == 'enable' || action == 'pair') 'code': '123456789012',
      'codeExpires': expires,
      'temporary': temporary,
      'reconnecting': reconnecting,
      'generating': delayTunnel && reconnecting && checkingURL == null,
      'checkingURL': checkingURL,
      'publicURL': address,
    };
  }
}

Future<void> confirm(WidgetTester tester) async {
  await tester.pumpAndSettle();
  await tester.tap(
    find.descendant(
      of: find.byType(AlertDialog),
      matching: find.byType(FilledButton),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('dialog shows progress immediately and retries before DNS settles', (tester) async {
    final harness = RemoteFake()
      ..enabled = true
      ..delayTunnel = true;
    await tester.pumpWidget(
      MaterialApp(home: Scaffold(body: RemoteSettings.dialog(harness: harness))),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('生成临时链接'));
    await tester.pump();
    await tester.pump();
    expect(find.textContaining('正在申请临时链接'), findsOneWidget);
    expect(find.byType(LinearProgressIndicator), findsOneWidget);
    await tester.pump(const Duration(seconds: 1));
    expect(find.textContaining('已等待 1 秒'), findsOneWidget);
    await tester.tap(find.text('重试'));
    await tester.pump();
    await tester.pump();
    expect(harness.calls.where((call) => call == 'tunnel'), hasLength(2));
    expect(find.textContaining('已等待 0 秒'), findsOneWidget);
    harness.checkingURL = 'https://second.example';
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();
    expect(find.text('https://second.example'), findsOneWidget);
    expect(find.byType(LinearProgressIndicator), findsNothing);
  });

  testWidgets(
    'unverified URLs are hidden and the recovered address appears on refresh',
    (tester) async {
      final harness = RemoteFake()
        ..enabled = true
        ..temporary = true
        ..reconnecting = true
        ..address = 'https://dead.example';
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: RemoteSettings(harness: harness),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('https://dead.example'), findsNothing);
      expect(find.text('正在检查公网连接，恢复后会自动显示可用地址。'), findsOneWidget);
      harness.checkingURL = 'https://registered.example';
      await tester.pump(const Duration(seconds: 5));
      await tester.pumpAndSettle();
      expect(find.text('https://registered.example'), findsOneWidget);
      expect(find.textContaining('公网访问尚未验证'), findsOneWidget);
      expect(find.text('https://dead.example'), findsNothing);
      expect(find.byType(LinearProgressIndicator), findsNothing);
      harness
        ..checkingURL = null
        ..address = 'https://live.example'
        ..reconnecting = false;
      await tester.pump(const Duration(seconds: 5));
      await tester.pumpAndSettle();
      expect(find.text('https://live.example'), findsOneWidget);
    },
  );
  testWidgets(
    'pair code survives link generation and is cleared when remote access is disabled',
    (tester) async {
      final harness = RemoteFake();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: RemoteSettings(harness: harness),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(harness.calls, ['status']);
      await tester.tap(find.byType(SwitchListTile));
      await tester.pumpAndSettle();
      expect(find.text('1234 5678 9012'), findsOneWidget);
      await tester.tap(find.text('生成临时链接'));
      await tester.pumpAndSettle();
      expect(find.text('https://fixture-1.example'), findsOneWidget);
      expect(find.text('1234 5678 9012'), findsOneWidget);
      await tester.tap(find.text('重新获取临时链接'));
      await confirm(tester);
      expect(find.text('https://fixture-2.example'), findsOneWidget);
      expect(find.text('https://fixture-1.example'), findsNothing);
      expect(find.text('新的连接地址已生成，请复制到浏览器打开。'), findsOneWidget);
      expect(find.text('1234 5678 9012'), findsOneWidget);
      harness.failTunnel = true;
      await tester.tap(find.text('重新获取临时链接'));
      await confirm(tester);
      expect(find.text('https://fixture-2.example'), findsNothing);
      expect(find.text('临时链接生成失败，旧临时链接已停止，请重试。'), findsOneWidget);
      expect(find.text('生成临时链接'), findsOneWidget);
      harness.failTunnel = false;
      await tester.tap(find.text('生成临时链接'));
      await tester.pumpAndSettle();
      expect(find.text('https://fixture-4.example'), findsOneWidget);
      await tester.tap(find.byType(SwitchListTile));
      await confirm(tester);
      expect(find.text('1234 5678 9012'), findsNothing);
      expect(harness.calls, [
        'status',
        'enable',
        'tunnel',
        'tunnel',
        'tunnel',
        'tunnel',
        'disable',
      ]);
    },
  );

  testWidgets('revokes every remembered device in one go', (tester) async {
    // New browsers or cleared caches add a permanent login each; they pile up.
    final harness = RemoteFake()..enabled = true;
    harness.devices.addAll([
      {'id': 'a' * 64, 'expires': null},
      {'id': 'b' * 64, 'expires': null},
    ]);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(child: RemoteSettings(harness: harness)),
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('全部撤销'), findsOneWidget);

    await tester.ensureVisible(find.text('全部撤销'));
    await tester.tap(find.text('全部撤销'));
    await tester.pumpAndSettle();
    expect(harness.devices, hasLength(2));
    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('全部撤销'));
    await confirm(tester);

    expect(harness.calls, contains('revoke'));
    expect(harness.devices, isEmpty);
  });

  testWidgets(
    'fixed origins are edited explicitly and bad input leaves the old URL intact',
    (tester) async {
      final harness = RemoteFake()
        ..enabled = true
        ..address = 'https://one.example';
      tester.view.physicalSize = const Size(360, 500);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(body: RemoteSettings.dialog(harness: harness)),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('编辑固定域名'));
      await tester.pumpAndSettle();
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        harness.address,
      );
      await tester.enterText(
        find.byType(TextField),
        'http://invalid.test/path',
      );
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('保存地址'));
      await tester.tap(find.text('保存地址'));
      await tester.pumpAndSettle();
      expect(harness.calls, isNot(contains('url')));
      expect(find.textContaining('请输入固定'), findsOneWidget);
      await tester.enterText(find.byType(TextField), 'https://two.example');
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('保存地址'));
      await tester.tap(find.text('保存地址'));
      await confirm(tester);
      expect(harness.address, 'https://two.example');
      expect(find.text('https://two.example'), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'used codes disappear and connected devices update without reopening',
    (tester) async {
      final harness = RemoteFake();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(body: RemoteSettings.dialog(harness: harness)),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byType(SwitchListTile));
      await tester.pumpAndSettle();
      expect(find.byTooltip('复制配对码'), findsOneWidget);
      String? clipboard;
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') {
          clipboard = call.arguments['text'];
        }
        return null;
      });
      addTearDown(
        () => messenger.setMockMethodCallHandler(SystemChannels.platform, null),
      );
      await tester.tap(find.byTooltip('复制配对码'));
      await tester.pump();
      expect(clipboard, '123456789012');
      expect(find.byTooltip('已复制'), findsOneWidget);
      harness.expires = null;
      harness.devices.add({'id': 'test', 'label': 'iPhone'});
      await tester.pump(const Duration(seconds: 5));
      await tester.pump();
      expect(find.text('1234 5678 9012'), findsNothing);
      expect(find.textContaining('iPhone'), findsOneWidget);
    },
  );

  test('开关用和设置页一样的样式，不要 adaptive 的 Cupertino 皮', () {
    // SwitchListTile.adaptive becomes CupertinoSwitch on macOS: colours differ from
    // other switches. Use Material Switch.
    final source = File('lib/widgets/remote_settings.dart').readAsStringSync();
    expect(source.contains('.adaptive'), isFalse);
  });
}
