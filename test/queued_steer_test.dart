import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// A message written while a turn is running waits its turn. The queued row also offers
/// to push that one message into the live turn instead — the backend is stubbed here so
/// the test can see exactly what left the queue.
class _QueuedSteerHarness extends CompanionHarness {
  final replies = <Completer<CompanionReply>>[];
  final steered = <String>[];
  final steeredAttachments = <List<CompanionAttachmentDraft>>[];
  CompanionSteerResult steerResult = const CompanionSteerResult(
    accepted: true,
    reason: null,
    duplicate: false,
  );

  @override
  Future<CompanionReply> respond(String message) {
    final completer = Completer<CompanionReply>();
    replies.add(completer);
    return completer.future;
  }

  // The real backend supplies these; the test needs the mode chip to exist.
  @override
  List<String> get suggestions => const ['计划', '三思', '我的能力'];

  @override
  Future<CompanionHistory> listSessions() async => CompanionHistory(const [
    CompanionSession(id: 'live', title: '当前会话', isDefault: true),
  ], 'live');

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async => const [];

  @override
  Future<CompanionSteerResult> steer({
    required String guidanceId,
    required String text,
    required String sessionId,
    required String targetRunId,
    required int runEpoch,
    List<CompanionAttachmentDraft> attachments = const [],
  }) async {
    steered.add(text);
    steeredAttachments.add([...attachments]);
    return steerResult;
  }
}

void main() {
  const desktop = MethodChannel('pupu/desktop');

  Future<_QueuedSteerHarness> pumpChat(WidgetTester tester) async {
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
    final harness = _QueuedSteerHarness();
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    return harness;
  }

  Future<void> send(WidgetTester tester, String text) async {
    await tester.enterText(find.byType(TextField), text);
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
  }

  /// Opens a turn and queues [queued] behind it, which is the state the row lives in.
  Future<void> startThenQueue(
    WidgetTester tester,
    _QueuedSteerHarness harness, {
    required String queued,
  }) async {
    await send(tester, '先跑这一轮');
    harness.onRun!(
      const CompanionRun(requestId: 'r1', sessionId: 'live', epoch: 1),
    );
    await tester.pump();
    await send(tester, queued);
    await tester.pump();
    expect(find.text(queued), findsOneWidget, reason: 'the row is showing');
  }

  testWidgets('a queued message can be pushed into the running turn', (
    tester,
  ) async {
    final harness = await pumpChat(tester);
    await startThenQueue(tester, harness, queued: '改成按天统计');

    await tester.tap(find.byTooltip('改成引导'));
    await tester.pump();
    await tester.pump();

    expect(harness.steered, ['改成按天统计']);
    expect(
      find.text('改成按天统计'),
      findsNothing,
      reason: 'it left the queue once the turn took it',
    );
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a queued message carrying a mode keeps its own turn', (
    tester,
  ) async {
    final harness = await pumpChat(tester);
    // The mode chips live on the expanded composer, not on the compact card.
    await tester.tap(find.byTooltip('展开窗口'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    await send(tester, '先跑这一轮');
    harness.onRun!(
      const CompanionRun(requestId: 'r1', sessionId: 'live', epoch: 1),
    );
    await tester.pump();
    await tester.tap(find.text('三思'), warnIfMissed: false);
    await tester.pump();
    await send(tester, '再想一遍');
    await tester.pump();

    final button = tester.widget<IconButton>(
      find.ancestor(
        of: find.byTooltip('挂着模式的消息只能整轮发'),
        matching: find.byType(IconButton),
      ),
    );
    expect(
      button.onPressed,
      isNull,
      reason: 'a mode changes the whole turn and cannot join one already running',
    );
    expect(harness.steered, isEmpty);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a refused guidance leaves the message in the queue', (
    tester,
  ) async {
    final harness = await pumpChat(tester);
    harness.steerResult = const CompanionSteerResult(
      accepted: false,
      reason: 'NOT_ACTIVE',
      duplicate: false,
    );
    await startThenQueue(tester, harness, queued: '改成按天统计');

    await tester.tap(find.byTooltip('改成引导'));
    await tester.pump();
    await tester.pump();

    expect(harness.steered, ['改成按天统计']);
    expect(
      find.text('改成按天统计'),
      findsOneWidget,
      reason: 'a refusal must not eat the message',
    );
    expect(find.textContaining('引导没成功'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
}
