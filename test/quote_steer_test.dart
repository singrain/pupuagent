import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';
import 'package:pupu/widgets/message_markdown.dart';

class SteerFixture extends PreviewHarness {
  String? guidance;
  List<CompanionAttachmentDraft> steeredAttachments = const [];
  bool accept = true;
  Completer<CompanionSteerResult>? gate;
  String active = 'live';

  @override
  Future<CompanionHistory> listSessions() async => CompanionHistory(const [
    CompanionSession(id: 'live', title: '当前会话', isDefault: true),
    CompanionSession(id: 'other', title: '另一个会话'),
  ], active);

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async {
    if (activate) active = id;
    return [CompanionMessage('assistant', 'Reply for $id')];
  }

  @override
  Future<CompanionSteerResult> steer({
    required String guidanceId,
    required String text,
    required String sessionId,
    required String targetRunId,
    required int runEpoch,
    List<CompanionAttachmentDraft> attachments = const [],
  }) async {
    guidance = text;
    steeredAttachments = [...attachments];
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
      .setMockMethodCallHandler(desktop, (call) async {
        if (call.method == 'setExpanded') {
          tester.view.physicalSize = call.arguments == true
              ? const Size(1000, 720)
              : const Size(380, 524);
        }
        return null;
      });
  addTearDown(
    () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, null),
  );
  await tester.pumpWidget(PupuApp(harness: harness));
  await tester.tapAt(const Offset(190, 464));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
}

Future<void> _expand(WidgetTester tester) async {
  await tester.tap(find.byTooltip('展开窗口'));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
}

Future<void> _stageQuote(WidgetTester tester, String text) async {
  tester
      .widget<MessageMarkdown>(find.byType(MessageMarkdown).first)
      .onQuote!(text);
  await tester.pump();
}

Future<void> _startSteer(WidgetTester tester) async {
  await tester.sendKeyDownEvent(LogicalKeyboardKey.meta);
  await tester.sendKeyEvent(LogicalKeyboardKey.enter);
  await tester.sendKeyUpEvent(LogicalKeyboardKey.meta);
  await tester.pump();
}

Future<void> _settle(WidgetTester tester) async {
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
}

Future<void> _run(WidgetTester tester, SteerFixture harness) async {
  harness.onRun!(
    const CompanionRun(requestId: 'r1', sessionId: 'live', epoch: 1),
  );
  await tester.pump();
}

void main() {
  testWidgets('steering carries the staged quote instead of dropping it', (
    tester,
  ) async {
    final harness = SteerFixture();
    await _boot(tester, harness);
    await _stageQuote(tester, 'IMPORTANT_QUOTE');

    await _run(tester, harness);
    await tester.enterText(find.byType(TextField), '按照这里继续');
    await _startSteer(tester);
    await _settle(tester);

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

    await _run(tester, harness);
    await tester.enterText(find.byType(TextField), '这段没发出去');
    await _startSteer(tester);
    await _settle(tester);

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

    await _run(tester, harness);
    await tester.enterText(find.byType(TextField), '先发这句');
    await _startSteer(tester);
    await tester.pump();

    // The user keeps typing before the ACK lands.
    await tester.enterText(find.byType(TextField), '还没发出去的补充');
    await tester.pump();

    harness.gate!.complete(
      const CompanionSteerResult(accepted: true, reason: null, duplicate: false),
    );
    await _settle(tester);

    expect(harness.guidance, contains('ACK_QUOTE'));
    // The quote was delivered, so it must not ride along with the next message.
    expect(find.text('引用：ACK_QUOTE'), findsNothing);
    expect(find.text('还没发出去的补充'), findsOneWidget);
  });

  testWidgets('a quote staged while the ACK is in flight is not consumed', (
    tester,
  ) async {
    final harness = SteerFixture()..gate = Completer<CompanionSteerResult>();
    await _boot(tester, harness);
    await _stageQuote(tester, 'ACK_QUOTE');

    await _run(tester, harness);
    await tester.enterText(find.byType(TextField), '先发这句');
    await _startSteer(tester);
    await tester.pump();

    // Taken after the guidance was already submitted — never sent, so it must stay.
    await _stageQuote(tester, 'UNSENT_NEW_QUOTE');

    harness.gate!.complete(
      const CompanionSteerResult(accepted: true, reason: null, duplicate: false),
    );
    await _settle(tester);

    expect(harness.guidance, contains('ACK_QUOTE'));
    expect(harness.guidance, isNot(contains('UNSENT_NEW_QUOTE')));
    expect(find.text('引用：ACK_QUOTE'), findsNothing);
    expect(find.text('引用：UNSENT_NEW_QUOTE'), findsOneWidget);
  });

  testWidgets('switching chats during the ACK keeps the old draft intact', (
    tester,
  ) async {
    final harness = SteerFixture()..gate = Completer<CompanionSteerResult>();
    await _boot(tester, harness);
    await _expand(tester);
    await _stageQuote(tester, 'SWITCH_QUOTE');

    await _run(tester, harness);
    await tester.enterText(find.byType(TextField), '切走前发一句');
    await _startSteer(tester);
    await tester.pump();

    await tester.tap(find.text('另一个会话'));
    await _settle(tester);

    harness.gate!.complete(
      const CompanionSteerResult(accepted: true, reason: null, duplicate: false),
    );
    await _settle(tester);

    // The delivered quote belonged to the other chat and must be gone there too.
    await tester.tap(find.text('当前会话'));
    await _settle(tester);
    expect(find.text('引用：SWITCH_QUOTE'), findsNothing);
    expect(find.text('引用：SWITCH_QUOTE'), findsNothing);
  });

  testWidgets('deleting and re-adding the same text survives a late ACK', (
    tester,
  ) async {
    final harness = SteerFixture()..gate = Completer<CompanionSteerResult>();
    await _boot(tester, harness);
    await _stageQuote(tester, 'SAME_TEXT');

    await _run(tester, harness);
    await tester.enterText(find.byType(TextField), '发一句');
    await _startSteer(tester);
    await tester.pump();

    await tester.tap(find.descendant(of: find.byKey(const ValueKey('removable-chip:引用：SAME_TEXT')), matching: find.byType(InkWell)));
    await tester.pump();
    expect(find.text('引用：SAME_TEXT'), findsNothing);

    await _stageQuote(tester, 'SAME_TEXT');

    harness.gate!.complete(
      const CompanionSteerResult(accepted: true, reason: null, duplicate: false),
    );
    await _settle(tester);

    // Same text, different quote: it was never submitted, so it stays staged.
    expect(find.text('引用：SAME_TEXT'), findsOneWidget);
  });
}
