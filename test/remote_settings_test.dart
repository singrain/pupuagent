import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/widgets/remote_settings.dart';

class RemoteFake extends PreviewHarness {
  final calls = <String>[];
  bool enabled = false;
  @override
  Future<Map<String, dynamic>> remoteControl(
    String action, {
    String? url,
    String? deviceId,
  }) async {
    calls.add(action);
    if (action == 'enable') enabled = true;
    if (action == 'disable') enabled = false;
    return {
      'enabled': enabled,
      'localURL': 'http://127.0.0.1:39431',
      'devices': [],
      if (action == 'enable') 'code': '123456789012',
      if (action == 'tunnel') 'publicURL': 'https://fixture.example',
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
      expect(find.text('https://fixture.example'), findsOneWidget);
      expect(find.text('123456789012'), findsOneWidget);
      await tester.tap(find.byType(SwitchListTile));
      await tester.pumpAndSettle();
      expect(find.text('123456789012'), findsNothing);
      expect(harness.calls, ['status', 'enable', 'tunnel', 'disable']);
    },
  );
}
