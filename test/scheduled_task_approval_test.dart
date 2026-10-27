import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';

import 'attachments_ui_test.dart' show openChat;

class ApprovalHarness extends CompanionHarness {
  @override
  Future<CompanionReply> respond(String message) async =>
      const CompanionReply('fixture', PupuMood.idle);
  @override
  List<String> get suggestions => ['查看任务'];
  final actions = <Map<String, dynamic>>[];
  @override
  Future<CompanionTaskPage> listTasks({int offset = 0, int limit = 50}) async =>
      CompanionTaskPage(
        total: 1,
        tasks: [
          CompanionTask(
            id: 'fixture-task',
            title: 'PUBLIC scheduled fixture',
            status: 'waiting_approval',
            approval: {
              'id': 'approval-id',
              'version': 'frozen-version',
              'title': 'PUBLIC action',
              'detail': 'Exact fixture scope',
              'canTrust': true,
              'expiresAt': DateTime.now().millisecondsSinceEpoch + 60000,
              'windows': [
                {'windowId': 7, 'title': 'Fixture one'},
                {'windowId': 8, 'title': 'Fixture two'},
              ],
            },
          ),
        ],
      );
  @override
  Future<void> taskAction(
    String action, {
    String? taskId,
    Map<String, dynamic>? decision,
  }) async {
    actions.add({'action': action, 'taskId': taskId, 'decision': decision});
  }
}

void main() {
  testWidgets(
    'scheduled approval does not guess among windows and sends frozen decision identity',
    (tester) async {
      final harness = ApprovalHarness();
      await openChat(tester, harness);
      await tester.tap(find.text('查看任务'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      await tester.tap(find.text('查看并确认'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(
        tester
            .widget<TextButton>(find.widgetWithText(TextButton, '确认这次操作'))
            .onPressed,
        isNull,
      );
      await tester.tap(find.byType(DropdownButton<int>));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      await tester.tap(find.textContaining('Fixture two').last);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      await tester.tap(find.text('确认这次操作'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(harness.actions.single['decision'], {
        'taskId': 'fixture-task',
        'approvalId': 'approval-id',
        'version': 'frozen-version',
        'approved': true,
        'windowId': 8,
      });
      await tester.pumpWidget(const SizedBox());
    },
  );
}
