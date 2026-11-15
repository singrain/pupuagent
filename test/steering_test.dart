import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// Drives the guidance events by hand: the backend is the only source of truth for
/// queued/adopted/interrupted, so the UI is tested against exactly those events.
class _SteeringHarness extends CompanionHarness {
  CompanionSteerResult steerResult = const CompanionSteerResult(
    accepted: true,
    reason: null,
    duplicate: false,
  );
  int steerCalls = 0;
  List<CompanionAttachmentDraft> steeredAttachments = const [];

  @override
  Future<CompanionReply> respond(String message) async =>
      const CompanionReply('好呀', PupuMood.idle);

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
    steerCalls++;
    steeredAttachments = [...attachments];
    return steerResult;
  }
}

void main() {
  const desktop = MethodChannel('pupu/desktop');

  Future<_SteeringHarness> pumpChat(WidgetTester tester) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (_) async => null);
    addTearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, null);
    });
    final harness = _SteeringHarness();
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    harness.onRun!(
      const CompanionRun(requestId: 'r1', sessionId: 'live', epoch: 1),
    );
    await tester.pump();
    return harness;
  }

  String inputText(WidgetTester tester) =>
      tester.widget<TextField>(find.byType(TextField)).controller!.text;

  testWidgets('queued guidance is visible and adopted clears the pending state', (
    tester,
  ) async {
    final harness = await pumpChat(tester);

    harness.onGuidance!(
      const CompanionGuidance(
        phase: 'queued',
        guidanceId: 'g1',
        text: '引导一',
        sessionId: 'live',
        targetRunId: 'r1',
      ),
    );
    await tester.pump();
    expect(
      find.textContaining('已引导 1 条'),
      findsOneWidget,
      reason: 'queued is not adoption, so it must be visible as pending',
    );

    harness.onGuidance!(
      const CompanionGuidance(
        phase: 'adopted',
        guidanceId: 'g1',
        text: '引导一',
        sessionId: 'live',
        targetRunId: 'r1',
      ),
    );
    await tester.pump();
    expect(
      find.textContaining('已引导'),
      findsNothing,
      reason: 'once adopted it is no longer pending',
    );
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('interrupted guidance hands its text back to the input box', (
    tester,
  ) async {
    final harness = await pumpChat(tester);

    harness.onGuidance!(
      const CompanionGuidance(
        phase: 'queued',
        guidanceId: 'g2',
        text: '会被中断',
        sessionId: 'live',
        targetRunId: 'r1',
      ),
    );
    await tester.pump();
    expect(find.textContaining('已引导 1 条'), findsOneWidget);

    harness.onGuidance!(
      const CompanionGuidance(
        phase: 'interrupted',
        guidanceId: 'g2',
        text: '会被中断',
        sessionId: 'live',
        targetRunId: 'r1',
      ),
    );
    await tester.pump();
    expect(
      inputText(tester),
      '会被中断',
      reason: 'unconsumed guidance must never vanish',
    );
    expect(find.textContaining('已引导'), findsNothing);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('guidance from another session or an older run is ignored', (
    tester,
  ) async {
    final harness = await pumpChat(tester);

    // Another chat's interrupted delivery must not land in this box.
    harness.onGuidance!(
      const CompanionGuidance(
        phase: 'interrupted',
        guidanceId: 'foreign',
        text: '别的会话的文字',
        sessionId: 'another-chat',
        targetRunId: 'r1',
      ),
    );
    await tester.pump();
    expect(inputText(tester), '', reason: 'foreign session text is not ours');

    // An older run of this session must not either.
    harness.onGuidance!(
      const CompanionGuidance(
        phase: 'interrupted',
        guidanceId: 'stale',
        text: '旧回合的文字',
        sessionId: 'live',
        targetRunId: 'r0-old',
      ),
    );
    await tester.pump();
    expect(inputText(tester), '', reason: 'a stale run id is not the current run');

    // The current run's own delivery still works.
    harness.onGuidance!(
      const CompanionGuidance(
        phase: 'interrupted',
        guidanceId: 'mine',
        text: '本回合的文字',
        sessionId: 'live',
        targetRunId: 'r1',
      ),
    );
    await tester.pump();
    expect(inputText(tester), '本回合的文字');
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a draft typed while the steer ACK is in flight survives', (
    tester,
  ) async {
    final harness = await pumpChat(tester);

    await tester.enterText(find.byType(TextField), '先写一句');
    await tester.pump();
    await tester.sendKeyDownEvent(LogicalKeyboardKey.meta);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.meta);
    await tester.pump();
    expect(harness.steerCalls, 1, reason: '⌘+Enter steers the running turn');

    // While the ACK was pending the user kept typing; nothing may eat that draft.
    await tester.enterText(find.byType(TextField), '先写一句再加两句');
    await tester.pump();
    expect(inputText(tester), '先写一句再加两句');
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('multi-line guidance survives as text, not as a second message', (
    tester,
  ) async {
    final harness = await pumpChat(tester);

    harness.onGuidance!(
      const CompanionGuidance(
        phase: 'interrupted',
        guidanceId: 'g3',
        text: '第一行\n第二行',
        sessionId: 'live',
        targetRunId: 'r1',
      ),
    );
    await tester.pump();
    expect(inputText(tester), '第一行\n第二行');
    expect(harness.steerCalls, 0, reason: 'no steering request was made here');
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });
}
