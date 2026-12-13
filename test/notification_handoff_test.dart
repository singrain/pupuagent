import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

class _NotificationHarness extends CompanionHarness {
  final initialized = Completer<void>();
  final opened = <String>[];

  @override
  Future<void> initialize() => initialized.future;

  @override
  Future<CompanionHistory> listSessions() async => const CompanionHistory([
    CompanionSession(id: 'main', title: '主对话', isDefault: true),
    CompanionSession(id: 'notified', title: '通知会话'),
  ], 'main');

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async {
    opened.add(id);
    return [CompanionMessage('user', '来自通知的历史', id: 'message-$id')];
  }

  @override
  Future<CompanionReply> respond(String message) async =>
      const CompanionReply('好呀', PupuMood.idle);
}

void main() {
  testWidgets(
    'notification handoff waits for harness and uses desktop channel',
    (tester) async {
      tester.view.physicalSize = const Size(1280, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      const desktop = MethodChannel('pupu/desktop');
      final calls = <String>[];
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(desktop, (call) async {
        calls.add(call.method);
        return null;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(desktop, null));
      final harness = _NotificationHarness();
      await tester.pumpWidget(PupuApp(harness: harness));
      await tester.pump();
      expect(calls, isNot(contains('notificationHandlerReady')));
      harness.initialized.complete();
      await tester.pump();
      expect(
        calls.where((method) => method == 'notificationHandlerReady'),
        hasLength(1),
      );
      await messenger.handlePlatformMessage(
        desktop.name,
        const StandardMethodCodec().encodeMethodCall(
          const MethodCall('notificationClicked', 'notified'),
        ),
        (_) {},
      );
      await tester.pump();
      expect(harness.opened, contains('notified'));
      await tester.pumpWidget(const SizedBox.shrink());
    },
  );
}
