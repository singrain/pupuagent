import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/widgets/remote_settings.dart';

class RemoteFake extends PreviewHarness {
  final calls = <String>[];
  final devices = <Map<String, dynamic>>[];
  bool enabled = false;
  bool failTunnel = false;
  @override
  Future<Map<String, dynamic>> remoteControl(
    String action, {
    String? url,
    String? deviceId,
  }) async {
    calls.add(action);
    if (action == 'tunnel' && failTunnel) throw StateError('fixture failure');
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
      if (action == 'enable') 'code': '123456789012',
      if (action == 'tunnel')
        'publicURL':
            'https://fixture-${calls.where((call) => call == 'tunnel').length}.example',
    };
  }
}

void main() {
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
      expect(find.text('123456789012'), findsOneWidget);
      await tester.tap(find.text('生成手机临时链接'));
      await tester.pumpAndSettle();
      expect(find.text('https://fixture-1.example'), findsOneWidget);
      expect(find.text('123456789012'), findsOneWidget);
      await tester.tap(find.text('重新获取临时链接'));
      await tester.pumpAndSettle();
      expect(find.text('https://fixture-2.example'), findsOneWidget);
      expect(find.text('https://fixture-1.example'), findsNothing);
      expect(find.text('新的连接地址已生成，请复制到手机打开。'), findsOneWidget);
      expect(find.text('123456789012'), findsOneWidget);
      harness.failTunnel = true;
      await tester.tap(find.text('重新获取临时链接'));
      await tester.pumpAndSettle();
      expect(find.text('https://fixture-2.example'), findsNothing);
      expect(find.text('临时链接生成失败，旧临时链接已停止，请重试。'), findsOneWidget);
      expect(find.text('生成手机临时链接'), findsOneWidget);
      harness.failTunnel = false;
      await tester.tap(find.text('生成手机临时链接'));
      await tester.pumpAndSettle();
      expect(find.text('https://fixture-4.example'), findsOneWidget);
      await tester.tap(find.byType(SwitchListTile));
      await tester.pumpAndSettle();
      expect(find.text('123456789012'), findsNothing);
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
    // 换浏览器、清缓存都会多出一条「永久登录」，久了就积一堆。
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

    await tester.tap(find.text('全部撤销'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    expect(harness.calls, contains('revoke'));
    expect(harness.devices, isEmpty);
  });
}
