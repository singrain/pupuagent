import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'attachments_ui_test.dart' show openChat;

class ScopeHarness extends CompanionHarness {
  final image = CompanionAttachmentDraft(name: 'not-submitted.png', mime: 'image/png', bytesBase64: 'AAA');
  final text = CompanionAttachmentDraft(name: 'submitted.txt', mime: 'text/plain', bytesBase64: 'BBB');
  List<CompanionAttachmentDraft> sent = [];
  @override
  bool get imageInputSupported => false;
  @override
  Future<List<CompanionAttachmentDraft>> chooseAttachments() async => [image, text];
  @override
  void stageAttachments(List<CompanionAttachmentDraft> drafts) { if(drafts.isNotEmpty) sent = drafts; }
  @override
  Future<CompanionReply> respond(String message) async => throw StateError('fixture refused');
}
void main() {
  testWidgets('failed text send does not rewrite an image excluded from that send', (tester) async {
    final harness = ScopeHarness();
    await openChat(tester, harness);
    await tester.tap(find.byTooltip('添加图片或文件'));
    await tester.pump(); await tester.pump(const Duration(milliseconds:300));
    await tester.enterText(find.byType(TextField).first, 'fixture message');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump(); await tester.pump(const Duration(milliseconds:300));
    // ADAPTED (Pupu, 2026-10-18): this line used to tap "text only" in the capability dialog. The
    // user asked for that dialog to be removed (it cannot be right for every model, and it claimed
    // a CSV was unreadable), so the send now proceeds on its own. Nothing else in this fixture is
    // changed and the original point is still asserted below.
    expect(harness.sent.map((d)=>d.id), [harness.text.id]);
    expect(harness.text.status, 'failed');
    expect(harness.image.status, 'pending', reason: 'excluded attachment must not be marked failed by this request');
  });
}
