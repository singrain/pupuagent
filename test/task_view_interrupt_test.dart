import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// A harness whose reply stays pending, so the test can act while a turn is running.
class _BusyHarness extends CompanionHarness {
  final received = <String>[];
  final replies = <Completer<CompanionReply>>[];
  int cancelCalls = 0;

  @override
  Future<CompanionReply> respond(String message) {
    received.add(message);
    final completer = Completer<CompanionReply>();
    replies.add(completer);
    return completer.future;
  }

  @override
  Future<void> cancel() async => cancelCalls += 1;

  @override
  Future<CompanionHistory> listSessions() async => CompanionHistory(const [
    CompanionSession(id: 'live', title: '当前会话', isDefault: true),
    // Sidebar no longer lists task records (Tasks page only); use an ordinary history
    // session to check that browsing history while busy must not clobber the running turn.
    CompanionSession(id: 'task', title: '任务记录样本'),
  ], 'live');

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async => const [CompanionMessage('assistant', '后台任务结果')];
}

void main() {
  const desktop = MethodChannel('pupu/desktop');

  Future<_BusyHarness> pumpChat(WidgetTester tester) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (call) async {
          if (call.method == 'setExpanded') {
            tester.view.physicalSize = call.arguments == true
                ? const Size(1000, 720)
                : const Size(380, 524);
          }
          return null;
        });
    addTearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, null);
    });
    final harness = _BusyHarness();
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    return harness;
  }

  testWidgets('viewing a task record while busy must not interrupt the turn', (
    tester,
  ) async {
    final harness = await pumpChat(tester);

    await tester.enterText(find.byType(TextField), '开始一个长任务');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    expect(harness.received, ['开始一个长任务']);
    expect(find.byTooltip('停止'), findsOneWidget, reason: 'the turn is running');

    // Open the large window and pick the history row: this is the user's report.
    await tester.tap(find.byTooltip('展开窗口'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    await tester.tap(find.text('任务记录样本'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));

    expect(
      harness.cancelCalls,
      0,
      reason: 'looking at a task record is a read-only preview, not a cancel',
    );

    // The running turn must still complete and deliver its reply.
    harness.replies
        .removeAt(0)
        .complete(const CompanionReply('任务结束', PupuMood.idle));
    await tester.pump();
    await tester.pump();
    expect(harness.received, ['开始一个长任务']);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'the running turn keeps its progress state while a task is previewed',
    (tester) async {
      final harness = await pumpChat(tester);

      await tester.enterText(find.byType(TextField), '长任务二');
      await tester.testTextInput.receiveAction(TextInputAction.send);
      await tester.pump();

      await tester.tap(find.byTooltip('展开窗口'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      await tester.tap(find.text('任务记录样本'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));

      // Either the chat is still shown, or the task view is explicitly a preview; what may
      // not happen is the app pretending nothing is running.
      final stopVisible = find.byTooltip('停止').evaluate().isNotEmpty;
      final previewVisible = find.text('后台任务结果').evaluate().isNotEmpty;
      expect(
        stopVisible || previewVisible,
        true,
        reason: 'while a turn runs, the UI must still show it either as running or as a preview',
      );
      expect(harness.cancelCalls, 0);
      harness.replies
          .removeAt(0)
          .complete(const CompanionReply('结束', PupuMood.idle));
      await tester.pump();
      await tester.pump();
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );
}
