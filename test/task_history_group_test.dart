import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'attachments_ui_test.dart' show openChat;
class GroupHarness extends CompanionHarness {
 @override
 Future<CompanionReply> respond(String message) async => const CompanionReply('fixture',PupuMood.idle);
 @override
 Future<CompanionHistory> listSessions() async=>CompanionHistory(const[
  CompanionSession(id:'chat',title:'普通聊天',isDefault:true),
  CompanionSession(id:'task-a',title:'第一次执行记录',kind:'task'),
  CompanionSession(id:'task-b',title:'第二次执行记录',kind:'task'),
 ],'chat');
}
void main(){
 testWidgets('task records start collapsed and can be expanded without hiding chats',(tester)async{
  await openChat(tester,GroupHarness());
  await tester.tap(find.byTooltip('展开窗口'));await tester.pump();await tester.pump(const Duration(milliseconds:240));
  expect(find.text('普通聊天'),findsOneWidget);
  expect(find.text('任务记录 · 2'),findsOneWidget);
  expect(find.text('第一次执行记录'),findsNothing);
  await tester.tap(find.byTooltip('展开任务记录'));await tester.pump();
  expect(find.text('第一次执行记录'),findsOneWidget);expect(find.text('第二次执行记录'),findsOneWidget);
  await tester.tap(find.byTooltip('收起任务记录'));await tester.pump();
  expect(find.text('第一次执行记录'),findsNothing);expect(find.text('普通聊天'),findsOneWidget);
  await tester.pumpWidget(const SizedBox());
 });
}
