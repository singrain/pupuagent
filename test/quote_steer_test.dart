import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';
import 'package:pupu/widgets/message_markdown.dart';

class SteerFixture extends PreviewHarness {
  String? guidance;
  bool accept = true;
  Completer<CompanionSteerResult>? gate;

  @override
  Future<CompanionHistory> listSessions() async => CompanionHistory(const [
    CompanionSession(id: 'live', title: '当前会话', isDefault: true),
  ], 'live');

  @override
  Future<CompanionSteerResult> steer({
    required String guidanceId,
    required String text,
    required String sessionId,
    required String targetRunId,
    required int runEpoch,
  }) async {
    guidance = text;
    if (gate != null) return gate!.future;
    return accept
        ? const CompanionSteerResult(
            accepted: true,
            reason: null,
            duplicate: false,
          )
        : const CompanionSteerResult(
            accepted: false,
            reason: '这一轮已经结束了',
            duplicate: false,
          );
  }
}

Future<void> _boot(WidgetTester tester, SteerFixture harness) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(380, 524);
  addTearDown(tester.view.resetDevicePixelRatio);
  addTearDown(tester.view.resetPhysicalSize);
  const desktop = MethodChannel('pupu/desktop');
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
      .setMockMethodCallHandler(desktop, (_) async => null);
  addTearDown(
    () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, null),
  );
  await tester.pumpWidget(PupuApp(harness: harness));
  await tester.tapAt(const Offset(190, 464));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
}

Future<void> _stageQuote(WidgetTester tester, String text) async {
  tester
      .widget<MessageMarkdown>(find.byType(MessageMarkdown).first)
      .onQuote!(text);
  await tester.pump();
}

Future<void> _steer(WidgetTester tester) async {
  await tester.sendKeyDownEvent(LogicalKeyboardKey.meta);
  await tester.sendKeyEvent(LogicalKeyboardKey.enter);
  await tester.sendKeyUpEvent(LogicalKeyboardKey.meta);
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
}

void main() {
  testWidgets('steering carries the staged quote instead of dropping it', (
    tester,
  ) async {
    final harness = SteerFixture();
    await _boot(tester, harness);
    await _stageQuote(tester, 'IMPORTANT_QUOTE');

    harness.onRun!(
      const CompanionRun(requestId: 'r1', sessionId: 'live', epoch: 1),
    );
    await tester.pump();
    await tester.enterText(find.byType(TextField), '按照这里继续');
    await _steer(tester);

    expect(harness.guidance, contains('IMPORTANT_QUOTE'));
    expect(harness.guidance, contains('按照这里继续'));
    expect(find.textContaining('IMPORTANT_QUOTE'), findsNothing);
  });

  testWidgets('a refused steer keeps the quote and the typed draft', (
    tester,
  ) async {
    final harness = SteerFixture()..accept = false;
    await _boot(tester, harness);
    await _stageQuote(tester, 'KEEP_ME');

    harness.onRun!(
      const CompanionRun(requestId: 'r1', sessionId: 'live', epoch: 1),
    );
    await tester.pump();
    await tester.enterText(find.byType(TextField), '这段没发出去');
    await _steer(tester);

    expect(harness.guidance, contains('KEEP_ME'));
    expect(find.text('引用：KEEP_ME'), findsOneWidget);
    expect(find.text('这段没发出去'), findsOneWidget);
  });

  testWidgets('editing while the ACK is in flight keeps the new text', (
    tester,
  ) async {
    final harness = SteerFixture()..gate = Completer<CompanionSteerResult>();
    await _boot(tester, harness);
    await _stageQuote(tester, 'ACK_QUOTE');

    harness.onRun!(
      const CompanionRun(requestId: 'r1', sessionId: 'live', epoch: 1),
    );
    await tester.pump();
    await tester.enterText(find.byType(TextField), '先发这句');
    await tester.sendKeyDownEvent(LogicalKeyboardKey.meta);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.meta);
    await tester.pump();

    // The user keeps typing before the ACK lands.
    await tester.enterText(find.byType(TextField), '还没发出去的补充');
    await tester.pump();

    harness.gate!.complete(
      const CompanionSteerResult(accepted: true, reason: null, duplicate: false),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));

    expect(harness.guidance, contains('ACK_QUOTE'));
    // The quote was delivered, so it must not ride along with the next message.
    expect(find.text('引用：ACK_QUOTE'), findsNothing);
    expect(find.text('还没发出去的补充'), findsOneWidget);
  });
}
