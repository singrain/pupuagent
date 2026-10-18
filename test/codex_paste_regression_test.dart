import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'attachments_ui_test.dart' show openChat;
class CredentialHarness extends CompanionHarness {
 @override
 Future<CompanionReply> respond(String text) async => const CompanionReply('fixture',PupuMood.idle);
 @override
 bool get sensitiveInput => true;
}
void main(){
 testWidgets('command paste still works when entering a model credential',(tester) async {
  await openChat(tester,CredentialHarness());
  await tester.tap(find.byType(TextField).first); await tester.pump();
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform,
    (call) async=>call.method=='Clipboard.getData'?<String,dynamic>{'text':'fixture-not-a-real-key'}:null);
  addTearDown(()=>TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform,null));
  await tester.sendKeyDownEvent(LogicalKeyboardKey.meta,platform:'macos');
  await tester.sendKeyEvent(LogicalKeyboardKey.keyV,platform:'macos');
  await tester.sendKeyUpEvent(LogicalKeyboardKey.meta,platform:'macos');
  await tester.pump(); await tester.pump(const Duration(milliseconds:300));
  final value=tester.widget<TextField>(find.byType(TextField).first).controller!.text;
  await tester.pumpWidget(const SizedBox());
  expect(value,'fixture-not-a-real-key',reason:'intercepting attachment paste must not swallow model credential text');
 });
}
