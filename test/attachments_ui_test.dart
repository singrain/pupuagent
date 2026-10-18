import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

// Attachment UI assertions. A fake harness supplies the drafts (the real picker is a native
// panel, which must not be invoked from a widget test) and records what was actually staged,
// so these check the submitted content rather than merely that a button was tapped.

class _AttachHarness extends CompanionHarness {
  _AttachHarness({this.images = false, this.fail = false});

  final bool images;
  final bool fail;
  final staged = <List<CompanionAttachmentDraft>>[];
  final sent = <String>[];

  @override
  bool get imageInputSupported => images;

  @override
  Future<List<CompanionAttachmentDraft>> chooseAttachments() async => [
        CompanionAttachmentDraft(name: 'photo.png', mime: 'image/png', bytesBase64: 'AAA'),
        CompanionAttachmentDraft(name: 'doc.pdf', mime: 'application/pdf', bytesBase64: 'BBB'),
      ];

  @override
  void stageAttachments(List<CompanionAttachmentDraft> drafts) => staged.add(drafts);

  @override
  Future<CompanionReply> respond(String message) async {
    sent.add(message);
    if (fail) throw StateError('后端拒绝了这次发送');
    return const CompanionReply('收到', PupuMood.idle);
  }
}

Future<void> openChat(WidgetTester tester, CompanionHarness harness) async {
  // The composer only exists once the card is expanded, and the tap below only lands on the
  // right widget when the view has a real size — both copied from the existing UI tests
  // rather than guessed (a guess is exactly what made this fail the first time).
  tester.view.physicalSize = const Size(380, 524);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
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
  addTearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, null);
  });
  await tester.pumpWidget(PupuApp(harness: harness));
  await tester.tapAt(const Offset(190, 464));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
}

void main() {
  testWidgets('a text-only model says so plainly and keeps everything staged', (tester) async {
    final harness = _AttachHarness(images: false);
    await openChat(tester, harness);

    await tester.tap(find.byTooltip('添加图片或文件'));
    await tester.pump(); await tester.pump(const Duration(milliseconds: 300));

    expect(find.textContaining('图片内容无法解析'), findsOneWidget,
        reason: 'the model cannot see images, so the UI must say so rather than pretend');
    expect(find.textContaining('photo.png'), findsOneWidget, reason: 'nothing is discarded');
    expect(find.textContaining('doc.pdf'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('removing one chip changes what is actually submitted', (tester) async {
    final harness = _AttachHarness(images: true);
    await openChat(tester, harness);

    await tester.tap(find.byTooltip('添加图片或文件'));
    await tester.pump(); await tester.pump(const Duration(milliseconds: 300));

    // Delete the pdf chip only; the png must remain staged for the send.
    final chip = find.ancestor(
      of: find.textContaining('doc.pdf'),
      matching: find.byType(Chip),
    );
    await tester.tap(find.descendant(of: chip, matching: find.byType(Icon)));
    await tester.pump(); await tester.pump(const Duration(milliseconds: 300));

    await tester.enterText(find.byType(TextField).first, '看看这张');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump(); await tester.pump(const Duration(milliseconds: 300));

    expect(harness.sent, ['看看这张']);
    // The send stages the pending files first and clears the staging once it succeeds, so the
    // staged list ends with an empty entry — assert on the dispatch that actually carried them,
    // not on the last call.
    final dispatched = harness.staged.firstWhere((drafts) => drafts.isNotEmpty,
        orElse: () => const <CompanionAttachmentDraft>[]);
    expect(dispatched.map((d) => d.name).toList(), ['photo.png'],
        reason: 'the removed file must not be sent');
  });

  testWidgets('a failed send keeps every file and reports the real reason per item', (tester) async {
    final harness = _AttachHarness(images: true, fail: true);
    await openChat(tester, harness);

    await tester.tap(find.byTooltip('添加图片或文件'));
    await tester.pump(); await tester.pump(const Duration(milliseconds: 300));

    await tester.enterText(find.byType(TextField).first, '发一下');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    // The failure is handled further up the chain, so this test asserts the observable state
    // instead of the exception: what matters is that nothing was thrown away and the reason is
    // visible. The rethrown error still surfaces from a microtask, so it is drained after an
    // extra pump — taking it too early returned null and then failed the run.
    await tester.pump(const Duration(seconds: 1));
    tester.takeException();

    // Kept, not cleared: the user decided what to send and a failure must not throw it away.
    expect(find.textContaining('photo.png'), findsOneWidget);
    expect(find.textContaining('doc.pdf'), findsOneWidget);
    expect(find.textContaining('后端拒绝了这次发送'), findsWidgets,
        reason: 'the real reason is shown, not a vague failure');
    expect(tester.takeException(), isNull);
  });

  testWidgets('a per-item delivery result decides what leaves the composer', (tester) async {
    final harness = _AttachHarness(images: true);
    await openChat(tester, harness);

    await tester.tap(find.byTooltip('添加图片或文件'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    await tester.enterText(find.byType(TextField).first, '发一下');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    // The backend reports per item, identified by the stable id this send actually carried — not by
    // name, which two files can share. Completion state says nothing about either, which is exactly
    // why the UI must not infer from it.
    final dispatched = harness.staged.firstWhere((drafts) => drafts.isNotEmpty,
        orElse: () => const <CompanionAttachmentDraft>[]);
    final photo = dispatched.firstWhere((draft) => draft.name == 'photo.png');
    final doc = dispatched.firstWhere((draft) => draft.name == 'doc.pdf');
    harness.onAttachmentResult?.call([
      {'id': photo.id, 'name': 'photo.png', 'delivered': true, 'status': 'delivered'},
      {'id': doc.id, 'name': 'doc.pdf', 'delivered': false, 'status': 'rejected', 'reason': '暂不支持这种类型'},
    ]);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    expect(find.textContaining('doc.pdf'), findsOneWidget,
        reason: 'the refused file stays visible so the user can decide what to do with it');
    expect(find.textContaining('暂不支持这种类型'), findsOneWidget,
        reason: 'with the reason the backend gave, not a vague failure');
  });

  testWidgets('cancelling the image question loses nothing and does not stick in busy', (tester) async {
    final harness = _AttachHarness(images: false);
    await openChat(tester, harness);

    await tester.tap(find.byTooltip('添加图片或文件'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    const draft = '这段文字不应丢失';
    await tester.enterText(find.byType(TextField).first, draft);
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    await tester.tap(find.text('取消'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    // The reviewer's repro: the question used to be asked after the draft was already committed,
    // so cancelling emptied the box and left the composer busy (nothing could be typed again).
    expect(harness.sent, isEmpty, reason: 'cancelling must not send anything');
    expect(find.text(draft), findsOneWidget, reason: 'and the text the user typed must still be there');

    // Not stuck: a normal send still works afterwards.
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await tester.tap(find.text('只发文字'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(harness.sent, [draft], reason: 'the composer recovered and nothing was lost');
  });

  testWidgets('an unsupported image asks first instead of silently degrading', (tester) async {
    final harness = _AttachHarness(images: false);
    await openChat(tester, harness);

    await tester.tap(find.byTooltip('添加图片或文件'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    await tester.enterText(find.byType(TextField).first, '看看这张');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    // Asked, not assumed: the choice is the user's, and nothing has been sent yet.
    // The inline notice and the dialog title both say this, so more than one match is correct.
    expect(find.textContaining('当前模型看不到图片'), findsWidgets);
    expect(harness.sent, isEmpty, reason: 'nothing goes out before the user chooses');

    await tester.tap(find.text('只发文字'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    expect(harness.sent, ['看看这张'], reason: 'the text goes out under the user choice');
    // The picture was never dispatched, so it must still be sitting there rather than vanishing.
    expect(find.textContaining('photo.png'), findsOneWidget,
        reason: 'a text-only send must not carry the image away');
  });

  testWidgets('attachments alone can be sent without any text', (tester) async {
    final harness = _AttachHarness(images: true);
    await openChat(tester, harness);

    await tester.tap(find.byTooltip('添加图片或文件'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    expect(harness.sent.length, 1, reason: 'an attachment-only turn is a real send, not a dead button');
    expect(harness.staged.expand((drafts) => drafts).map((d) => d.name), contains('photo.png'));
  });
}
