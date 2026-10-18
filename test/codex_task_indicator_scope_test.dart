import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';

import 'attachments_ui_test.dart' show openChat;
import 'task_view_running_indicator_test.dart' show TaskViewHarness;

class HistoryHarness extends TaskViewHarness {
  @override
  Future<CompanionHistory> listSessions() async => CompanionHistory(const [
    CompanionSession(id: 'live', title: '当前会话', isDefault: true),
    CompanionSession(id: 'old-a', title: '昨天已完成的记录', kind: 'task'),
    CompanionSession(id: 'old-b', title: '上周已完成的记录', kind: 'task'),
  ], 'live');
}

Future<HistoryHarness> setup(WidgetTester tester) async {
  final harness = HistoryHarness();
  await openChat(tester, harness);
  await tester.enterText(find.byType(TextField), '一个新的当前任务');
  await tester.testTextInput.receiveAction(TextInputAction.send);
  await tester.pump();
  await tester.tap(find.byTooltip('展开窗口'));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
  await tester.tap(find.byTooltip('展开任务记录'));
  await tester.pump();
  await tester.tap(find.text('昨天已完成的记录'));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
  return harness;
}

void main() {
  testWidgets(
    'unrelated completed records must not become running when current chat works',
    (tester) async {
      final h = await setup(tester);
      expect(find.text('正在浏览；任务仍在进行，完成后可在此继续对话'), findsOneWidget);
      final row = find.ancestor(
        of: find.text('上周已完成的记录'),
        matching: find.byType(ListTile),
      );
      final label = tester.widget<ListTile>(row).subtitle as Text;
      final actual = label.data;
      h.replies.removeAt(0).complete(const CompanionReply('完成', PupuMood.idle));
      await tester.pump();
      await tester.pump();
      await tester.pumpWidget(const SizedBox());
      expect(
        actual,
        '任务记录 · 只读',
        reason: 'current chat activity is not the status of unrelated historical records',
      );
    },
  );
  testWidgets('running indication disappears when current work finishes', (
    tester,
  ) async {
    final h = await setup(tester);
    h.replies.removeAt(0).complete(const CompanionReply('完成', PupuMood.idle));
    await tester.pump();
    await tester.pump();
    expect(find.textContaining('仍在进行'), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });
}
