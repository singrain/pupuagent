import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// A harness whose replies are completed by the test, so a turn can be held open
/// while more input arrives.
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
  Future<void> cancel() async => cancelled = true;

  // If the expanded window asks for sessions, answer with a live session and no
  // history, so the UI keeps rendering the thread it is actually building.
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

  Future<void> pumpApp(WidgetTester tester, _QueueHarness harness) async {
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
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
  }

  Future<void> send(WidgetTester tester, String text) async {
    await tester.enterText(find.byType(TextField), text);
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
  }

  String inputText(WidgetTester tester) =>
      tester.widget<TextField>(find.byType(TextField)).controller!.text;

  testWidgets('a queued message can be edited or removed before it is sent', (
    tester,
  ) async {
    final harness = _QueueHarness();
    await pumpApp(tester, harness);

    await send(tester, '第一条');
    await send(tester, '写错的');
    expect(find.text('写错的'), findsOneWidget, reason: '排队区里能看到它');

    // 改：取回输入框，排队区里就不能再剩一条。
    await tester.tap(find.byTooltip('改这条'));
    await tester.pump();
    expect(inputText(tester), '写错的');
    expect(find.byTooltip('改这条'), findsNothing);

    // 重新排一条，再删掉：不能真的发出去。
    await tester.enterText(find.byType(TextField), '');
    await send(tester, '要删的');
    expect(find.text('要删的'), findsOneWidget);
    await tester.tap(find.byTooltip('删掉这条'));
    await tester.pump();
    expect(find.text('要删的'), findsNothing);

    harness.replies
        .removeAt(0)
        .complete(const CompanionReply('第一条的回复', PupuMood.idle));
    await tester.pump();
    await tester.pump();
    expect(
      harness.received,
      ['第一条'],
      reason: '删掉的不能发，改回输入框的也不能自作主张发出去',
    );
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a message sent mid-turn is queued and then sent automatically', (
    tester,
  ) async {
    final harness = _QueueHarness();
    await pumpApp(tester, harness);

    await send(tester, '第一条');
    expect(harness.received, ['第一条']);
    expect(find.byTooltip('停止'), findsOneWidget, reason: 'the turn is running');

    await send(tester, '第二条');
    expect(harness.received, [
      '第一条',
    ], reason: 'a queued message must not interrupt the running turn');
    expect(find.textContaining('已排队 1 条'), findsOneWidget);
    // 排队中就该只出现在输入框上方那一行，不能当成一条已经说过的话出现在消息里。
    expect(find.byTooltip('删掉这条'), findsOneWidget);

    harness.replies
        .removeAt(0)
        .complete(const CompanionReply('第一条的回复', PupuMood.idle));
    await tester.pump();
    await tester.pump();
    expect(harness.received, [
      '第一条',
      '第二条',
    ], reason: 'the queue is handed over in order');
    // The compact card shows the turn that is running now, so the earlier reply is no
    // longer its visible line. That is the existing compact-card behaviour, not a lost
    // reply; the messages themselves are kept in the thread.
    expect(find.textContaining('第二条'), findsWidgets);
    // 队列已交出去，上方那行就没了。
    expect(find.byTooltip('删掉这条'), findsNothing);
    expect(find.byTooltip('停止'), findsOneWidget);

    harness.replies
        .removeAt(0)
        .complete(const CompanionReply('第二条的回复', PupuMood.idle));
    await tester.pump();
    await tester.pump();
    expect(harness.received, [
      '第一条',
      '第二条',
    ], reason: 'nothing may be sent twice');
    expect(find.byTooltip('发送'), findsOneWidget, reason: 'the queue drained');
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the automatic hand-over keeps a draft typed meanwhile', (
    tester,
  ) async {
    final harness = _QueueHarness();
    await pumpApp(tester, harness);

    await send(tester, '第一条');
    await send(tester, '第二条');
    await tester.enterText(find.byType(TextField), '第三条草稿');
    await tester.pump();

    harness.replies
        .removeAt(0)
        .complete(const CompanionReply('第一条的回复', PupuMood.idle));
    await tester.pump();
    await tester.pump();
    expect(harness.received, ['第一条', '第二条']);
    expect(
      inputText(tester),
      '第三条草稿',
      reason: 'sending a queued message must not clear an unrelated draft',
    );
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a key-shaped message queued mid-turn is masked in the thread', (
    tester,
  ) async {
    final harness = _QueueHarness();
    await pumpApp(tester, harness);

    await send(tester, '第一条');
    // Clearly fake; the test never uses a real credential.
    const fakeKey = 'sk-FAKE_REVIEW_ONLY_1234567890';
    await send(tester, fakeKey);
    expect(harness.received, [
      '第一条',
    ], reason: 'the second message is queued, not sent yet');

    await tester.tap(find.byTooltip('展开窗口'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    expect(find.text('密钥已安全提交'), findsOneWidget);
    expect(
      find.textContaining('sk-FAKE_REVIEW_ONLY'),
      findsNothing,
      reason: 'a key-shaped message must never appear verbatim in the thread',
    );
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'folding the card neither cancels the turn nor returns the queue',
    (tester) async {
      final harness = _QueueHarness();
      await pumpApp(tester, harness);

      await send(tester, '第一条');
      await send(tester, '第二条');

      await tester.tap(find.byTooltip('收起'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      expect(harness.cancelled, isFalse, reason: 'folding is not a cancel');
      // The default desktop pet is not the island, so an expanded-window button is not a
      // valid marker here; the chat card and its input being gone is.
      expect(
        find.byType(TextField),
        findsNothing,
        reason: 'the chat card is folded away',
      );

      harness.replies
          .removeAt(0)
          .complete(const CompanionReply('第一条的回复', PupuMood.idle));
      await tester.pump();
      await tester.pump();
      expect(harness.received, [
        '第一条',
        '第二条',
      ], reason: 'a folded card still delivers what the user queued');
      expect(harness.cancelled, isFalse);

      // Re-opening the chat shows that nothing was pushed back into the box.
      await tester.tapAt(const Offset(190, 464));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      expect(
        inputText(tester),
        '',
        reason: 'folding must not push queued or already-sent text back into the box',
      );
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('stopping returns only the queued text, never what was sent', (
    tester,
  ) async {
    final harness = _QueueHarness();
    await pumpApp(tester, harness);

    await send(tester, '第一条');
    await send(tester, '第二条');
    await tester.enterText(find.byType(TextField), '第三条草稿');
    await tester.pump();

    await tester.tap(find.byTooltip('停止'));
    await tester.pump();
    expect(harness.cancelled, isTrue);
    expect(
      inputText(tester),
      '第三条草稿\n第二条',
      reason: 'the queued text comes back after the draft, and the sent message does not',
    );

    harness.replies
        .removeAt(0)
        .complete(const CompanionReply('好，先停在这里。', PupuMood.listen));
    await tester.pump();
    await tester.pump();
    expect(harness.received, [
      '第一条',
    ], reason: 'a cancelled queue must not be executed afterwards');
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('returning from a detail page keeps the draft and the queue', (
    tester,
  ) async {
    final harness = _QueueHarness();
    await pumpApp(tester, harness);

    await send(tester, '授权文件夹');
    expect(harness.received, ['授权文件夹']);
    await send(tester, 'queued question');
    expect(harness.received, [
      '授权文件夹',
    ], reason: 'the second message waits behind the running turn');
    await tester.enterText(find.byType(TextField), 'unsent draft');
    await tester.pump();

    await tester.tap(find.byTooltip('返回聊天'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    expect(harness.cancelled, isTrue);
    expect(
      inputText(tester),
      'unsent draft\nqueued question',
      reason: 'both the draft and the queued message survive, in that order',
    );
    expect(harness.received, [
      '授权文件夹',
    ], reason: 'the cancelled queue is not re-sent on its own');
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('returning from a detail page keeps a draft even with no queue', (
    tester,
  ) async {
    final harness = _QueueHarness();
    await pumpApp(tester, harness);

    await send(tester, '授权文件夹');
    await tester.enterText(find.byType(TextField), 'only a draft');
    await tester.pump();

    await tester.tap(find.byTooltip('返回聊天'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    expect(
      inputText(tester),
      'only a draft',
      reason:
          'the snapshot clear must not wipe a draft when nothing was queued',
    );
    expect(harness.received, [
      '授权文件夹',
    ], reason: 'nothing extra is sent just because the draft came back');
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });
}
