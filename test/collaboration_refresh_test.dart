import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

class _IdleHarness extends CompanionHarness {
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
}

void main() {
  const desktop = MethodChannel('pupu/desktop');

  testWidgets('a collaboration turn started outside the app refreshes the card', (
    tester,
  ) async {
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
    final harness = _IdleHarness();
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));

    // Only the Codex bridge can start this; the app never sent a request for it, so
    // the card has to follow the collaboration events on its own.
    harness.onCollaboration!(
      const CompanionCollaboration(
        id: 'review-1',
        sessionId: 'live',
        phase: 'start',
        text: '[本机协作通知｜发送者：Codex｜回执 review-1]\n正文',
      ),
    );
    await tester.pump();
    expect(
      find.textContaining('本机协作通知', findRichText: true),
      findsOneWidget,
      reason: 'the card must show the incoming collaboration message',
    );
    expect(
      find.textContaining('正文', findRichText: true),
      findsNothing,
      reason: 'only the heading labels the card; the body stays in the session',
    );

    harness.onCollaboration!(
      const CompanionCollaboration(
        id: 'review-1',
        sessionId: 'live',
        phase: 'delta',
        text: '正在核对',
      ),
    );
    await tester.pump();
    expect(find.textContaining('正在核对', findRichText: true), findsOneWidget);

    harness.onCollaboration!(
      const CompanionCollaboration(
        id: 'review-1',
        sessionId: 'live',
        phase: 'done',
        text: '核对完成',
      ),
    );
    await tester.pump();
    expect(find.textContaining('核对完成', findRichText: true), findsOneWidget);
    expect(
      find.textContaining('正在核对', findRichText: true),
      findsNothing,
      reason: 'the streamed partial is replaced by the final reply',
    );
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a failed collaboration turn stops waiting without showing text', (
    tester,
  ) async {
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
    final harness = _IdleHarness();
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));

    harness.onCollaboration!(
      const CompanionCollaboration(
        id: 'review-2',
        sessionId: 'live',
        phase: 'start',
        text: '[本机协作通知｜发送者：Codex｜回执 review-2]',
      ),
    );
    await tester.pump();
    harness.onCollaboration!(
      const CompanionCollaboration(
        id: 'review-2',
        sessionId: 'live',
        phase: 'failed',
      ),
    );
    await tester.pump();
    expect(
      find.textContaining('正在处理 Codex 的协作消息'),
      findsNothing,
      reason: 'a failed delivery must stop the waiting state',
    );
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });
}
