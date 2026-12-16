import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// Two things about queued messages:
///
/// 1) once sent they must appear in the stream (used to vanish);
/// 2) their attachments must go with them (used to be lost on clear).
class _QueueHarness extends CompanionHarness {
  final received = <String>[];
  final stagedBatches = <List<CompanionAttachmentDraft>>[];
  final replies = <Completer<CompanionReply>>[];

  @override
  bool get imageInputSupported => true;

  @override
  void stageAttachments(List<CompanionAttachmentDraft> attachments) {
    stagedBatches.add(List.of(attachments));
  }

  @override
  Future<List<CompanionAttachmentDraft>> clipboardAttachments() async => [
    CompanionAttachmentDraft(
      name: 'clip.png',
      mime: 'image/png',
      bytesBase64: 'CCC',
    ),
  ];

  @override
  Future<CompanionReply> respond(String message) {
    received.add(message);
    final completer = Completer<CompanionReply>();
    replies.add(completer);
    return completer.future;
  }

  @override
  Future<void> cancel() async {}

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

  Future<void> pumpApp(WidgetTester tester, CompanionHarness harness) async {
    // Start from the small window then open the card: the composer only exists after it opens.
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

  Future<void> pasteAttachment(WidgetTester tester) async {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
          SystemChannels.platform,
          (call) async => call.method == 'Clipboard.getData'
              ? <String, dynamic>{'text': ''}
              : null,
        );
    addTearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, null);
    });
    await tester.sendKeyDownEvent(LogicalKeyboardKey.meta, platform: 'macos');
    await tester.sendKeyEvent(LogicalKeyboardKey.keyV, platform: 'macos');
    await tester.sendKeyUpEvent(LogicalKeyboardKey.meta, platform: 'macos');
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
  }

  Future<void> expand(WidgetTester tester) async {
    await tester.tap(find.byTooltip('展开窗口'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
  }

  testWidgets('a queued message joins the thread once it is actually sent', (
    tester,
  ) async {
    final harness = _QueueHarness();
    await pumpApp(tester, harness);
    await expand(tester);

    await send(tester, '第一条');
    expect(harness.received, ['第一条']);

    await send(tester, '第二条');
    expect(harness.received, ['第一条'], reason: '排队中，还没发');
    // While queued it must not be in the stream (the row above the card is its place).
    expect(find.textContaining('已排队'), findsOneWidget);

    // After the first turn the queue sends the second automatically.
    harness.replies
        .removeAt(0)
        .complete(const CompanionReply('第一条的回复', PupuMood.idle));
    await tester.pump();
    await tester.pump();

    expect(harness.received, ['第一条', '第二条']);
    // Once sent it must be findable in the conversation.
    expect(find.text('第二条'), findsWidgets,
        reason: '发出去了却找不到自己说过什么，回看时就像凭空冒出来');
    expect(tester.takeException(), isNull);
  });

  testWidgets('an attachment queued with a message travels with it', (
    tester,
  ) async {
    final harness = _QueueHarness();
    await pumpApp(tester, harness);

    // Occupy this turn so later messages queue.
    await send(tester, '第一条');
    expect(harness.received, ['第一条']);

    // Attach an image and a sentence: both queue together.
    await tester.tap(find.byType(TextField));
    await tester.pump();
    await pasteAttachment(tester);
    expect(find.textContaining('clip.png'), findsOneWidget,
        reason: '图贴上了');

    await send(tester, '带图的一条');
    expect(harness.received, ['第一条'], reason: '这一条还在排队');

    // While queued the image has left the composer with the message.
    expect(find.textContaining('clip.png'), findsNothing,
        reason: '附件已交给排队消息，不该还挂在输入框上方');

    harness.replies
        .removeAt(0)
        .complete(const CompanionReply('第一条的回复', PupuMood.idle));
    await tester.pump();
    await tester.pump();

    expect(harness.received, ['第一条', '带图的一条']);
    // On dequeue the attachment really entered the request.
    final lastBatch = harness.stagedBatches.isEmpty
        ? const <CompanionAttachmentDraft>[]
        : harness.stagedBatches.last;
    expect(
      lastBatch.map((draft) => draft.name),
      contains('clip.png'),
      reason: '排队时贴的图必须跟着这条消息发出去，不能凭空消失',
    );
    // Also confirm it became a turn of its own (not swallowed).
    expect(harness.received, ['第一条', '带图的一条']);
    expect(tester.takeException(), isNull);
  });
}
