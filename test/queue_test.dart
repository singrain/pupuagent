import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// A harness whose replies are completed by the test, so the "turn is running"
/// state can be held open while more input arrives.
class _QueueHarness extends CompanionHarness {
  final received = <String>[];
  final replies = <Completer<CompanionReply>>[];
  bool cancelled = false;

  @override
  Future<CompanionReply> respond(String message) {
    received.add(message);
    final completer = Completer<CompanionReply>();
    replies.add(completer);
    return completer.future;
  }

  @override
  Future<void> cancel() async {
    cancelled = true;
  }
}

void main() {
  const desktop = MethodChannel('pupu/desktop');
  setUp(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (_) async => null);
  });
  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, null);
  });

  Future<void> openChat(WidgetTester tester) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
  }

  Future<void> send(WidgetTester tester, String text) async {
    await tester.enterText(find.byType(TextField), text);
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
  }

  testWidgets('a message sent mid-turn is queued and then sent automatically', (
    tester,
  ) async {
    final harness = _QueueHarness();
    await tester.pumpWidget(PupuApp(harness: harness));
    await openChat(tester);

    await send(tester, '第一条');
    expect(harness.received, ['第一条']);
    expect(find.byTooltip('停止'), findsOneWidget, reason: 'the turn is running');

    // The second message must be accepted while the first reply is still pending.
    await send(tester, '第二条');
    expect(
      harness.received,
      ['第一条'],
      reason: 'a queued message must not interrupt the running turn',
    );
    expect(find.textContaining('已排队 1 条'), findsOneWidget);
    expect(find.byTooltip('停止'), findsOneWidget);

    // Finishing the first turn hands the queued message over without user action.
    harness.replies.removeAt(0).complete(
      const CompanionReply('第一条的回复', PupuMood.idle),
    );
    await tester.pump();
    await tester.pump();
    expect(harness.received, ['第一条', '第二条']);
    expect(find.textContaining('第一条的回复'), findsOneWidget);

    harness.replies.removeAt(0).complete(
      const CompanionReply('第二条的回复', PupuMood.idle),
    );
    await tester.pump();
    await tester.pump();
    expect(find.textContaining('第二条的回复'), findsOneWidget);
    expect(find.byTooltip('发送'), findsOneWidget, reason: 'the queue drained');
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('stopping a turn returns queued text to the input box', (
    tester,
  ) async {
    final harness = _QueueHarness();
    await tester.pumpWidget(PupuApp(harness: harness));
    await openChat(tester);

    await send(tester, '第一条');
    await send(tester, '第二条');
    expect(harness.received, ['第一条']);

    await tester.tap(find.byTooltip('停止'));
    await tester.pump();
    expect(harness.cancelled, isTrue);
    final field = tester.widget<TextField>(find.byType(TextField));
    expect(
      field.controller!.text,
      '第二条',
      reason: 'stopping cancels the queue but must not discard what was typed',
    );

    // Let the cancelled turn settle; nothing may be sent afterwards.
    harness.replies.removeAt(0).complete(
      const CompanionReply('好，先停在这里。', PupuMood.listen),
    );
    await tester.pump();
    await tester.pump();
    expect(harness.received, ['第一条']);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });
}
