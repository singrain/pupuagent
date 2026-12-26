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
  final staged = <List<String>>[];
  bool cancelled = false;
  bool failNext = false;
  CompanionAttachmentDraft? nextPaste;

  @override
  Future<CompanionReply> respond(String message) {
    received.add(message);
    if (failNext) {
      failNext = false;
      return Future<CompanionReply>.error(StateError('连接中断'));
    }
    final completer = Completer<CompanionReply>();
    replies.add(completer);
    return completer.future;
  }

  // What actually went out with each request, in the order it was staged.
  @override
  void stageAttachments(List<CompanionAttachmentDraft> drafts) {
    staged.add([for (final draft in drafts) draft.id]);
  }

  // Stopping has to end the open turn, not just flag it. The real harness sends an abort
  // down the pipe and the pending reply faults; the app only leaves its busy state when
  // that future settles. A stub that merely sets a flag leaves the turn running forever,
  // and the next send is queued instead of going out.
  // Settled as an error, not as a reply: a cancelled turn produced none.
  @override
  Future<void> cancel() async {
    cancelled = true;
    if (replies.isEmpty) return;
    final open = replies.removeLast();
    if (!open.isCompleted) open.completeError(StateError('已停止'));
  }

  // The model in this fiction can see images; without this the send path drops
  // every image before it reaches stageAttachments and the test proves nothing.
  @override
  bool get imageInputSupported => true;

  // One image is "in the pasteboard" when a test asks for it.
  @override
  Future<List<CompanionAttachmentDraft>> clipboardAttachments() async {
    final draft = nextPaste;
    nextPaste = null;
    return draft == null ? const [] : [draft];
  }

  // The composer's attachment button hands the chosen files back through this,
  // exactly like the native panel would.
  @override
  Future<List<CompanionAttachmentDraft>> chooseAttachments() async {
    final draft = nextPaste;
    nextPaste = null;
    return draft == null ? const [] : [draft];
  }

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

  CompanionAttachmentDraft image(String id) => CompanionAttachmentDraft(
    id: id,
    name: '$id.png',
    mime: 'image/png',
    bytesBase64: 'AAAA',
  );

  /// Attaches [draft] through the composer's own attachment button, so the test
  /// exercises the route a user takes instead of poking at the list directly.
  Future<void> attach(
    WidgetTester tester,
    _QueueHarness harness,
    CompanionAttachmentDraft draft,
  ) async {
    harness.nextPaste = draft;
    await tester.tap(find.byTooltip('添加图片或文件'));
    await tester.pump();
    await tester.pump();
  }

  testWidgets('a recovered draft stays editable without being sent', (tester) async {
    const draft = '1、创建运营目录\n2、查询报表';
    final harness = _QueueHarness()..recoveredDraft = draft;
    await pumpApp(tester, harness);
    expect(inputText(tester), draft);
    expect(harness.received, isEmpty);
    expect(harness.recoveredDraft, isNull);
  });

  testWidgets('unavailable steering and stop both give feedback', (tester) async {
    final harness = _QueueHarness();
    await pumpApp(tester, harness);
    await send(tester, '创建运营目录');
    await send(tester, '查询报表');
    await tester.tap(find.byTooltip('改成引导'));
    await tester.pump();
    expect(find.text('当前任务暂时不能插入消息，这条仍在排队。'), findsOneWidget);
    expect(harness.received, ['创建运营目录']);
    await tester.tap(find.byTooltip('停止'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(harness.cancelled, isTrue);
    expect(inputText(tester), '查询报表');
    expect(find.byTooltip('停止'), findsNothing);
    expect(find.text('已请求停止，正在等待任务结束。'), findsOneWidget);
  });

  testWidgets('a queued message can be edited or removed before it is sent', (
    tester,
  ) async {
    final harness = _QueueHarness();
    await pumpApp(tester, harness);

    await send(tester, '第一条');
    await send(tester, '写错的');
    expect(find.text('写错的'), findsOneWidget, reason: '排队区里能看到它');

    // Edit: back to the composer, the queued row is gone.
    await tester.tap(find.byTooltip('改这条'));
    await tester.pump();
    expect(inputText(tester), '写错的');
    expect(find.byTooltip('改这条'), findsNothing);

    // Queue again then delete: must not send.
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
    // While queued it shows only in the row above the composer, not in the stream.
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
    // Queue handed off: the row above is gone.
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

    // The stub's cancel already settled the open turn, the way an aborted backend does;
    // there is no reply left to deliver for this later checks.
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

  testWidgets('an image pasted mid-turn travels with the queued message', (
    tester,
  ) async {
    final harness = _QueueHarness();
    await pumpApp(tester, harness);

    await send(tester, '第一条');
    expect(harness.received, ['第一条']);

    final draft = image('att-queued');
    await attach(tester, harness, draft);
    expect(
      find.text('att-queued.png'),
      findsOneWidget,
      reason: 'the chip proves the paste reached the composer',
    );
    await send(tester, '带图这条');
    expect(
      harness.received,
      ['第一条'],
      reason: 'the second message waits behind the running turn',
    );

    harness.replies
        .removeAt(0)
        .complete(const CompanionReply('好。', PupuMood.idle));
    await tester.pump();
    await tester.pump();

    expect(harness.received, ['第一条', '带图这条']);
    expect(
      harness.staged.last,
      ['att-queued'],
      reason: 'the image the user attached must ride the queued send',
    );
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('editing a queued message keeps its image in the composer', (
    tester,
  ) async {
    final harness = _QueueHarness();
    await pumpApp(tester, harness);

    await send(tester, '第一条');
    final draft = image('att-edit');
    await attach(tester, harness, draft);
    await send(tester, '写错的');

    harness.staged.clear();
    await tester.tap(find.byTooltip('改这条'));
    await tester.pump();
    expect(inputText(tester), '写错的');

    // The retyped message still carries the image that was attached to it.
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();

    harness.replies
        .removeAt(0)
        .complete(const CompanionReply('好。', PupuMood.idle));
    await tester.pump();
    await tester.pump();

    expect(
      harness.staged.where((batch) => batch.contains('att-edit')),
      isNotEmpty,
      reason: 'fixing a typo must not throw the attached image away',
    );
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('stopping a turn returns the queued image to the composer', (
    tester,
  ) async {
    final harness = _QueueHarness();
    await pumpApp(tester, harness);

    await send(tester, '第一条');
    final draft = image('att-stop');
    await attach(tester, harness, draft);
    await send(tester, '第二条');

    await tester.tap(find.byTooltip('停止'));
    await tester.pump();
    expect(harness.cancelled, isTrue);

    // Send the returned message again: the image has to still be there.
    // The composer is empty after a send, so type something first — the point is that
    // the restored image rides along, not that the field retypes itself.
    harness.staged.clear();
    expect(
      find.text('att-stop.png'),
      findsOneWidget,
      reason: 'the stopped queue came back to the composer, image included',
    );
    await tester.enterText(find.byType(TextField), '再发一次');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();

    expect(
      harness.staged.where((batch) => batch.contains('att-stop')),
      isNotEmpty,
      reason: 'an image queued behind a stopped turn is not lost',
    );
    expect(tester.takeException(), isNull);

    harness.replies
        .removeAt(0)
        .complete(const CompanionReply('好。', PupuMood.idle));
    await tester.pump();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a failed send keeps the image so a retry still carries it', (
    tester,
  ) async {
    final harness = _QueueHarness();
    harness.failNext = true;
    await pumpApp(tester, harness);

    final draft = image('att-retry');
    await attach(tester, harness, draft);
    await send(tester, '先发一次');
    expect(harness.received, ['先发一次']);

    harness.staged.clear();
    await tester.enterText(find.byType(TextField), '再发一次');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump();

    expect(harness.received, ['先发一次', '再发一次']);
    expect(
      harness.staged.where((batch) => batch.contains('att-retry')),
      isNotEmpty,
      reason: 'a send that threw must not drop what the user attached',
    );
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });
}
