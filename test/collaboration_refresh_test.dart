import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

class _IdleHarness extends CompanionHarness {
  List<CompanionMessage> messages = const [];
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
  }) async => messages;
}

class _BackgroundHarness extends _IdleHarness {
  bool working = true;
  @override
  bool get backgroundBusy => working;
}

/// The session identity is not available until the test releases it, which is what a
/// cold compact start looks like before the first catalog answer arrives.
class _SlowIdentityHarness extends _IdleHarness {
  final identity = Completer<CompanionHistory>();

  @override
  Future<CompanionHistory> listSessions() => identity.future;
}

/// Every query gets its own deferred answer, and the test can answer them in any order —
/// which is what concurrent callers would see if the app issued one query per event.
class _RacingIdentityHarness extends _IdleHarness {
  final queries = <Completer<CompanionHistory>>[];

  @override
  Future<CompanionHistory> listSessions() {
    final completer = Completer<CompanionHistory>();
    queries.add(completer);
    return completer.future;
  }
}

void main() {
  const desktop = MethodChannel('pupu/desktop');

  Future<void> pumpApp(WidgetTester tester, CompanionHarness harness) async {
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
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
  }

  CompanionHistory liveCatalog() => CompanionHistory(const [
    CompanionSession(id: 'live', title: '当前会话', isDefault: true),
  ], 'live');

  testWidgets('background tasks disable shortcuts without a foreground send', (
    tester,
  ) async {
    final harness = _BackgroundHarness();
    await pumpApp(tester, harness);
    final chips = find.descendant(
      of: find.byKey(const ValueKey('quick-actions')),
      matching: find.byType(ActionChip),
    );
    expect(
      tester
          .widgetList<ActionChip>(chips)
          .every((chip) => chip.onPressed == null),
      isTrue,
    );
    harness.working = false;
    harness.onActivity!();
    await tester.pump();
    expect(
      tester
          .widgetList<ActionChip>(chips)
          .every((chip) => chip.onPressed != null),
      isTrue,
    );
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'phone messages stream into compact chat, preserve drafts and stay in their session',
    (tester) async {
      final harness = _IdleHarness();
      await pumpApp(tester, harness);
      harness.onCollaboration!(
        const CompanionCollaboration(
          id: 'phone-other',
          sessionId: 'other',
          phase: 'start',
          text: 'foreign phone prompt',
          remoteUser: true,
        ),
      );
      await tester.pump();
      expect(find.textContaining('foreign phone prompt'), findsNothing);
      harness.onCollaboration!(
        const CompanionCollaboration(
          id: 'phone',
          sessionId: 'live',
          phase: 'start',
          text: 'phone prompt',
          remoteUser: true,
        ),
      );
      await tester.pump();
      expect(find.textContaining('phone prompt'), findsWidgets);
      harness.onCollaboration!(
        const CompanionCollaboration(
          id: 'phone',
          sessionId: 'live',
          phase: 'delta',
          text: 'phone streaming reply',
          remoteUser: true,
        ),
      );
      await tester.pump();
      expect(find.textContaining('phone streaming reply'), findsWidgets);
      harness.onCollaboration!(
        const CompanionCollaboration(
          id: 'phone',
          sessionId: 'live',
          phase: 'message',
          text: 'phone full reply',
          remoteUser: true,
        ),
      );
      harness.onCollaboration!(
        const CompanionCollaboration(
          id: 'phone',
          sessionId: 'live',
          phase: 'done',
          text: 'phone full reply',
          remoteUser: true,
        ),
      );
      await tester.pump();
      expect(find.textContaining('phone full reply'), findsWidgets);
      expect(find.textContaining('foreign phone prompt'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('collaboration disables every quick action until its turn ends', (
    tester,
  ) async {
    final harness = _IdleHarness();
    await pumpApp(tester, harness);
    final chips = find.descendant(
      of: find.byKey(const ValueKey('quick-actions')),
      matching: find.byType(ActionChip),
    );
    expect(
      tester
          .widgetList<ActionChip>(chips)
          .every((chip) => chip.onPressed != null),
      isTrue,
    );
    harness.onCollaboration!(
      const CompanionCollaboration(
        id: 'busy-fixture',
        sessionId: 'live',
        phase: 'start',
        text: 'collaboration fixture',
      ),
    );
    await tester.pump();
    expect(
      tester
          .widgetList<ActionChip>(chips)
          .every((chip) => chip.onPressed == null),
      isTrue,
    );
    harness.onCollaboration!(
      const CompanionCollaboration(
        id: 'busy-fixture',
        sessionId: 'live',
        phase: 'done',
        text: 'done',
      ),
    );
    await tester.pump();
    expect(
      tester
          .widgetList<ActionChip>(chips)
          .every((chip) => chip.onPressed != null),
      isTrue,
    );
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'a collaboration turn started outside the app refreshes the card',
    (tester) async {
      final harness = _IdleHarness();
      await pumpApp(tester, harness);

      // The compact card never opens the expanded window here, which is the normal path.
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
        findsOneWidget,
        reason: 'the full incoming body is readable in the compact card',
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
    },
  );

  testWidgets(
    'full Codex input survives compact expansion and history refresh',
    (tester) async {
      final harness = _IdleHarness();
      await pumpApp(tester, harness);
      const body = '我是 Codex。\n第一项：保留完整消息。\n第二项：不要丢掉最后一段。';
      const stored = '[本机协作通知｜发送者：Codex｜回执 full-input]\n$body';
      const start = CompanionCollaboration(
        id: 'full-input',
        sessionId: 'live',
        phase: 'start',
        text: body,
        historyText: stored,
      );
      harness.onCollaboration!(start);
      await tester.pump();
      final compact = tester.widget<SelectableText>(
        find.byWidgetPredicate(
          (widget) =>
              widget is SelectableText &&
              (widget.data?.contains('第二项：') ?? false),
        ),
      );
      expect(compact.data, contains(body));
      expect(
        compact.maxLines,
        isNull,
        reason: 'the input must not be line-clipped',
      );
      // A repeated start must not append the same input again.
      harness.onCollaboration!(start);
      harness.messages = const [CompanionMessage('user', stored)];
      tester.view.physicalSize = const Size(1000, 800);
      await tester.tap(find.byTooltip('展开窗口'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(find.textContaining('第二项：'), findsOneWidget);
      expect(find.textContaining('回执 full-input'), findsOneWidget);
      harness.onCollaboration!(
        const CompanionCollaboration(
          id: 'full-input',
          sessionId: 'live',
          phase: 'done',
          text: '收到完整内容',
        ),
      );
      await tester.pump();
      expect(find.textContaining('第二项：'), findsOneWidget);
      expect(find.textContaining('收到完整内容', findRichText: true), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('intermediate replies stay visible before done', (tester) async {
    final harness = _IdleHarness();
    await pumpApp(tester, harness);
    void emit(String phase, String text) => harness.onCollaboration!(
      CompanionCollaboration(
        id: 'progress-1',
        sessionId: 'live',
        phase: phase,
        text: text,
      ),
    );
    emit('start', 'Codex');
    await tester.pump();
    emit('delta', '第一步');
    emit('message', '第一步完成');
    emit('delta', '第二步');
    await tester.pump();
    expect(find.textContaining('第一步完成', findRichText: true), findsOneWidget);
    expect(find.textContaining('第二步', findRichText: true), findsOneWidget);
    await tester.pump();
    expect(find.textContaining('第一步完成', findRichText: true), findsOneWidget);
    emit('message', '第二步完成');
    emit('done', '第二步完成');
    await tester.pump();
    expect(find.textContaining('第二步完成', findRichText: true), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'a collaboration turn for another chat never touches this thread',
    (tester) async {
      final harness = _IdleHarness();
      await pumpApp(tester, harness);

      // The CLI can hand a collaboration message to a chat that is not on screen, and it
      // never activates it, so nothing from that turn may appear on this card.
      harness.onCollaboration!(
        const CompanionCollaboration(
          id: 'foreign-1',
          sessionId: 'another-chat',
          phase: 'start',
          text: 'FOREIGN_SESSION_START',
        ),
      );
      await tester.pump();
      expect(
        find.textContaining('FOREIGN_SESSION_START', findRichText: true),
        findsNothing,
      );
      harness.onCollaboration!(
        const CompanionCollaboration(
          id: 'foreign-1',
          sessionId: 'another-chat',
          phase: 'done',
          text: 'FOREIGN_SESSION_RESULT',
        ),
      );
      await tester.pump();
      expect(
        find.textContaining('FOREIGN_SESSION_RESULT', findRichText: true),
        findsNothing,
        reason: 'another chat result must not land in the visible thread',
      );
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'an unresolved identity waits instead of guessing, then renders',
    (tester) async {
      final harness = _SlowIdentityHarness();
      await pumpApp(tester, harness);

      harness.onCollaboration!(
        const CompanionCollaboration(
          id: 'review-3',
          sessionId: 'live',
          phase: 'start',
          text: '[本机协作通知｜发送者：Codex｜回执 review-3]',
        ),
      );
      await tester.pump();
      expect(
        find.textContaining('本机协作通知', findRichText: true),
        findsNothing,
        reason: 'nothing may be rendered before the identity is known',
      );

      // The catalog answers late: this card belongs to `live`, so the turn becomes visible
      // without the user ever opening the expanded window.
      harness.identity.complete(liveCatalog());
      await tester.pump();
      await tester.pump();
      expect(
        find.textContaining('本机协作通知', findRichText: true),
        findsOneWidget,
        reason:
            'the real session must still refresh once the identity resolves',
      );
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('a stale delta from an earlier turn cannot overwrite the card', (
    tester,
  ) async {
    final harness = _IdleHarness();
    await pumpApp(tester, harness);

    harness.onCollaboration!(
      const CompanionCollaboration(
        id: 'first',
        sessionId: 'live',
        phase: 'start',
        text: '[本机协作通知｜发送者：Codex｜回执 first]',
      ),
    );
    await tester.pump();
    harness.onCollaboration!(
      const CompanionCollaboration(
        id: 'first',
        sessionId: 'live',
        phase: 'done',
        text: '第一轮结果',
      ),
    );
    await tester.pump();

    // No turn is running now, so this belongs to nothing that is on screen.
    harness.onCollaboration!(
      const CompanionCollaboration(
        id: 'stale',
        sessionId: 'live',
        phase: 'delta',
        text: '过期串台文本',
      ),
    );
    await tester.pump();
    expect(
      find.textContaining('过期串台文本', findRichText: true),
      findsNothing,
      reason: 'an unknown turn id must be ignored',
    );
    expect(find.textContaining('第一轮结果', findRichText: true), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'a failed collaboration turn stops waiting without showing text',
    (tester) async {
      final harness = _IdleHarness();
      await pumpApp(tester, harness);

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
    },
  );

  testWidgets(
    'a burst of events shares one identity query and keeps the result',
    (tester) async {
      final harness = _RacingIdentityHarness();
      await pumpApp(tester, harness);

      // start, delta and done arrive while the identity is still unknown. If each event
      // issued its own query, the answers could return in any order and a late `done`
      // would be dropped with the card left waiting forever.
      harness.onCollaboration!(
        const CompanionCollaboration(
          id: 'race-1',
          sessionId: 'live',
          phase: 'start',
          text: '[本机协作通知｜发送者：Codex｜回执 race-1]',
        ),
      );
      harness.onCollaboration!(
        const CompanionCollaboration(
          id: 'race-1',
          sessionId: 'live',
          phase: 'delta',
          text: '正在核对',
        ),
      );
      harness.onCollaboration!(
        const CompanionCollaboration(
          id: 'race-1',
          sessionId: 'live',
          phase: 'done',
          text: '核对完成',
        ),
      );
      await tester.pump();
      expect(
        harness.queries.length,
        1,
        reason: 'concurrent events must share a single identity query',
      );

      // Answer it late: the burst is still applied in arrival order.
      harness.queries.single.complete(liveCatalog());
      await tester.pump();
      await tester.pump();
      expect(
        find.textContaining('核对完成', findRichText: true),
        findsOneWidget,
        reason: 'the terminal event must not be lost',
      );
      expect(
        find.textContaining('正在核对', findRichText: true),
        findsNothing,
        reason: 'the final reply replaces the streamed partial',
      );
      expect(
        find.textContaining('正在处理 Codex 的协作消息'),
        findsNothing,
        reason: 'the card must not be left waiting after a done',
      );
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );
}
