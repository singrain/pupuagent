import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

// Attachment UI assertions. A fake harness supplies the drafts (the real picker is a native
// panel, which must not be invoked from a widget test) and records what was actually staged,
// so these check the submitted content rather than merely that a button was tapped.

class _AttachHarness extends CompanionHarness {
  _AttachHarness({this.images = false, this.fail = false, this.clipboard = false});

  final bool images;
  final bool fail;
  final bool clipboard;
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
  Future<List<CompanionAttachmentDraft>> clipboardAttachments() async => clipboard
      ? [CompanionAttachmentDraft(name: 'clip.png', mime: 'image/png', bytesBase64: 'CCC')]
      : const [];

  @override
  Future<CompanionReply> respond(String message) async {
    sent.add(message);
    if (fail) throw StateError('后端拒绝了这次发送');
    return const CompanionReply('收到', PupuMood.idle);
  }
}

// Holds the send open so a per-item result can arrive *while the turn is in flight* — the order the
// real backend uses ("prepared" first, then the outcome). Poking results in only after completion
// would hide the defect this file now guards: "prepared" being painted as a failure before the
// model had even started replying. It stages a single file so an absence assertion means something.
// A text-only model and nothing but an image: the one case where filtering the image out leaves
// neither text nor attachment to send.
class _ImageOnlyHarness extends _AttachHarness {
  _ImageOnlyHarness() : super(images: false);

  @override
  Future<List<CompanionAttachmentDraft>> chooseAttachments() async => [
        CompanionAttachmentDraft(name: 'photo.png', mime: 'image/png', bytesBase64: 'AAA'),
      ];
}

// A text-only model and a normal, successful text send: the image is filtered out of the request,
// so the one thing the user must still be told is that it never went out.
class _TextOnlyWithImageHarness extends _AttachHarness {
  _TextOnlyWithImageHarness() : super(images: false);

  @override
  Future<List<CompanionAttachmentDraft>> chooseAttachments() async => [
        CompanionAttachmentDraft(name: 'photo.png', mime: 'image/png', bytesBase64: 'AAA'),
      ];
}

class _GatedHarness extends _AttachHarness {
  _GatedHarness() : super(images: true);

  final release = Completer<void>();

  @override
  Future<List<CompanionAttachmentDraft>> chooseAttachments() async => [
        CompanionAttachmentDraft(name: 'photo.png', mime: 'image/png', bytesBase64: 'AAA'),
      ];

  @override
  Future<CompanionReply> respond(String message) async {
    sent.add(message);
    await release.future;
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
  testWidgets('⌘V attaches what the pasteboard holds and still pastes text', (tester) async {
    final harness = _AttachHarness(clipboard: true);
    await openChat(tester, harness);
    await tester.tap(find.byType(TextField).first);
    await tester.pump();

    // Text on the same pasteboard must not be lost: the handler intercepts the key before the field
    // sees it, so it pastes the text itself. Losing ordinary paste would be a regression dressed up
    // as a feature.
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async => call.method == 'Clipboard.getData'
          ? <String, dynamic>{'text': '粘贴的文字'}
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

    expect(find.textContaining('clip.png'), findsOneWidget,
        reason: 'the file on the pasteboard is staged for sending');
    expect(find.text('粘贴的文字'), findsOneWidget,
        reason: 'and the text still lands in the box, exactly as a plain paste would');
    // The attachment row above the composer already says it: another toast is
    // duplicate and covers the screen.
    expect(find.textContaining('已把剪贴板里的'), findsNothing,
        reason: 'staging an attachment says nothing extra — the chip already shows it');
  });

  testWidgets('staged files stay put even when the model cannot use images', (tester) async {
    final harness = _AttachHarness(images: false);
    await openChat(tester, harness);

    await tester.tap(find.byTooltip('添加图片或文件'));
    await tester.pump(); await tester.pump(const Duration(milliseconds: 300));

    // There is deliberately no up-front capability notice any more: it cannot be right for every
    // model and it told the user a CSV was unreadable, which was plainly wrong. What is still
    // guaranteed is that staging never silently discards what the user picked.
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
    final chip = find.byKey(const ValueKey('removable-chip:doc.pdf'));
    await tester.tap(find.descendant(of: chip, matching: find.byType(InkWell)));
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

  testWidgets('an unsupported image does not hold up the text and is not dispatched', (tester) async {
    final harness = _AttachHarness(images: false);
    await openChat(tester, harness);

    await tester.tap(find.byTooltip('添加图片或文件'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    // There is no question any more: the send goes out at once and the unusable image is filtered
    // out of the request instead of the whole turn waiting on a decision. The truth is reported
    // afterwards, per item, from what actually entered the request.
    const draft = '这段文字不应丢失';
    await tester.enterText(find.byType(TextField).first, draft);
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    expect(harness.sent, [draft], reason: 'the text is sent without waiting for a decision');
    expect(find.textContaining('photo.png'), findsOneWidget,
        reason: 'the unusable image stays staged instead of being thrown away');
    expect(tester.takeException(), isNull);
  });

  testWidgets('an unsupported image is left out of the request, not faked in', (tester) async {
    final harness = _AttachHarness(images: false);
    await openChat(tester, harness);

    await tester.tap(find.byTooltip('添加图片或文件'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    await tester.enterText(find.byType(TextField).first, '看看这张');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    expect(find.textContaining('当前模型看不到图片'), findsNothing,
        reason: 'no up-front claim about what the model can do: it would be wrong for a vision model '
            'and it contradicted a readable CSV');
    expect(harness.sent, ['看看这张'], reason: 'the text goes out');
    final dispatched = harness.staged.firstWhere((drafts) => drafts.isNotEmpty,
        orElse: () => const <CompanionAttachmentDraft>[]);
    expect(dispatched.where((d) => d.mime.startsWith('image/')), isEmpty,
        reason: 'the image must not enter a request the model cannot use it in');
    expect(find.textContaining('photo.png'), findsOneWidget,
        reason: 'it is kept, so it is still there once a model that can read it is configured');
  });

  testWidgets('an image-only send to a text-only model is refused instead of sending nothing', (
    tester,
  ) async {
    final harness = _ImageOnlyHarness();
    await openChat(tester, harness);

    await tester.tap(find.byTooltip('添加图片或文件'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    // Counting an unusable image as a reason to send produced a turn with no text and no
    // attachment: the composer cleared, nothing arrived, and it read as a message that silently
    // went nowhere. Nothing goes out now, and the reason sits on the chip it belongs to.
    expect(harness.sent, isEmpty, reason: 'an empty turn must not be sent');
    final toast = tester.widget<SnackBar>(find.byType(SnackBar));
    expect(toast.showCloseIcon, isTrue);
    expect(toast.width, lessThanOrEqualTo(420));
    expect(toast.duration, const Duration(seconds: 4));
    expect(find.textContaining('当前模型不支持图片'), findsWidgets,
        reason: 'the user is told why, instead of watching a message vanish');
    expect(find.textContaining('photo.png'), findsOneWidget,
        reason: 'the file stays staged for a model that can read it');
  });

  testWidgets('an image left out of a text-only send says so instead of looking queued', (
    tester,
  ) async {
    final harness = _TextOnlyWithImageHarness();
    await openChat(tester, harness);

    await tester.tap(find.byTooltip('添加图片或文件'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    await tester.enterText(find.byType(TextField).first, '看看这张');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    // The text turn succeeds, which used to leave the image sitting in the composer with no mark
    // at all: it read as "still about to be sent" while it had already been filtered out.
    expect(harness.sent, ['看看这张'], reason: 'the text goes out on its own');
    expect(find.textContaining('当前模型不支持图片'), findsWidgets,
        reason: 'the image carries the reason it did not go out');
    expect(find.textContaining('photo.png'), findsOneWidget,
        reason: 'the file stays available for a model that can read it');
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

  testWidgets('prepared is not a failure, and a later delivery wins', (tester) async {
    final harness = _GatedHarness();
    await openChat(tester, harness);

    await tester.tap(find.byTooltip('添加图片或文件'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await tester.enterText(find.byType(TextField).first, '发一下');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    final dispatched = harness.staged.firstWhere((drafts) => drafts.isNotEmpty,
        orElse: () => const <CompanionAttachmentDraft>[]);
    final photo = dispatched.firstWhere((draft) => draft.name == 'photo.png');

    // Remove from the composer on send: it is still in your hands until then.
    expect(find.textContaining('photo.png'), findsNothing,
        reason: '附件一发出就离开输入框，不等后端逐条确认');

    // The request exists but the provider has not been observed accepting it yet: a long prompt
    // can pre-fill for a while, and that is not a failure. This is the reported symptom.
    harness.onAttachmentResult?.call([
      {'id': photo.id, 'name': 'photo.png', 'delivered': false, 'status': 'prepared'},
    ]);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.textContaining('没有确认送达'), findsNothing,
        reason: 'an in-flight attachment must not be announced as undelivered');

    harness.onAttachmentResult?.call([
      {'id': photo.id, 'name': 'photo.png', 'delivered': true, 'status': 'delivered'},
    ]);
    harness.release.complete();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.textContaining('photo.png'), findsNothing,
        reason: 'a delivered attachment leaves the composer instead of looking unsent');
    expect(find.textContaining('没有确认送达'), findsNothing);
  });

  testWidgets('prepared followed by a real refusal shows the backend reason', (tester) async {
    final harness = _GatedHarness();
    await openChat(tester, harness);

    await tester.tap(find.byTooltip('添加图片或文件'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await tester.enterText(find.byType(TextField).first, '发一下');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    final dispatched = harness.staged.firstWhere((drafts) => drafts.isNotEmpty,
        orElse: () => const <CompanionAttachmentDraft>[]);
    final photo = dispatched.firstWhere((draft) => draft.name == 'photo.png');

    harness.onAttachmentResult?.call([
      {'id': photo.id, 'name': 'photo.png', 'delivered': false, 'status': 'prepared'},
    ]);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.textContaining('没有确认送达'), findsNothing, reason: 'still in flight');

    harness.onAttachmentResult?.call([
      {'id': photo.id, 'name': 'photo.png', 'delivered': false, 'status': 'rejected',
        'reason': '文件太大（300KB，上限 256KB）'},
    ]);
    harness.release.complete();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.textContaining('文件太大（300KB，上限 256KB）'), findsOneWidget,
        reason: 'a real refusal reports the reason the backend gave');
    expect(find.textContaining('没有确认送达（任务完成不代表附件已被接收）'), findsNothing,
        reason: 'and a stated reason is never overwritten by the no-confirmation fallback');
  });

  testWidgets('a turn that ends with no confirmation still says so', (tester) async {
    final harness = _GatedHarness();
    await openChat(tester, harness);

    await tester.tap(find.byTooltip('添加图片或文件'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await tester.enterText(find.byType(TextField).first, '发一下');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    // No per-item result ever arrives, including no "prepared" one: the turn simply ends.
    harness.release.complete();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.textContaining('没有确认送达（任务完成不代表附件已被接收）'), findsOneWidget,
        reason: 'the fallback still applies when the backend confirms nothing');
    expect(find.textContaining('photo.png'), findsOneWidget,
        reason: 'and the file stays for a deliberate retry');
  });
}
