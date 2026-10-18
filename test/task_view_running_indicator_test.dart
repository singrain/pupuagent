// The user reported that opening a task record mid-turn looked like the turn had been interrupted.
// It was never a cancel (the turn keeps running) — the view simply never said so: the screen showed
// a task record with no sign of activity. These assertions pin the two places that are actually
// rendered while a task is previewed, so the fix cannot silently land on a branch nobody draws.
//
// Located by probing the real widget flow (enumerating the rendered Text widgets) rather than by
// guessing line numbers: the flow goes through the preview session, not through _viewingTask.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';

import 'attachments_ui_test.dart' show openChat;

class TaskViewHarness extends CompanionHarness {
  final replies = <Completer<CompanionReply>>[];

  @override
  Future<CompanionReply> respond(String message) {
    final completer = Completer<CompanionReply>();
    replies.add(completer);
    return completer.future;
  }

  @override
  Future<CompanionHistory> listSessions() async => CompanionHistory(const [
    CompanionSession(id: 'live', title: '当前会话', isDefault: true),
    CompanionSession(id: 'task', title: '任务记录样本', kind: 'task'),
  ], 'live');

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async => const [CompanionMessage('assistant', '后台任务结果')];
}

Future<TaskViewHarness> _openTaskWhileRunning(WidgetTester tester) async {
  final harness = TaskViewHarness();
  await openChat(tester, harness);

  await tester.enterText(find.byType(TextField), '开始一个长任务');
  await tester.testTextInput.receiveAction(TextInputAction.send);
  await tester.pump();

  await tester.tap(find.byTooltip('展开窗口'));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
  await tester.tap(find.byTooltip('展开任务记录'));
  await tester.pump();
  await tester.tap(find.text('任务记录样本'));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
  return harness;
}

void main() {
  testWidgets('a previewed task says the turn is still running', (
    tester,
  ) async {
    final harness = await _openTaskWhileRunning(tester);

    // The content-area line the user reads while a task record is open.
    expect(
      find.text('正在浏览；任务仍在进行，完成后可在此继续对话'),
      findsOneWidget,
      reason: 'the preview must say the turn is still running, not only that it will finish',
    );
    // Ownership matters: the running indication belongs to this view, not to the task rows. An old
    // completed record must not be labelled from the global busy flag.
    expect(
      find.text('任务记录 · 只读'),
      findsOneWidget,
      reason:
          'a task row says what it is, not whether some other turn is running',
    );
    expect(
      find.textContaining('仍在进行'),
      findsOneWidget,
      reason: 'exactly one place claims activity, and it is the browse hint',
    );

    harness.replies
        .removeAt(0)
        .complete(const CompanionReply('结束', PupuMood.idle));
    await tester.pump();
    await tester.pump();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('once the turn ends nothing claims it is still running', (
    tester,
  ) async {
    final harness = await _openTaskWhileRunning(tester);

    harness.replies
        .removeAt(0)
        .complete(const CompanionReply('结束', PupuMood.idle));
    await tester.pump();
    await tester.pump();

    // Asserted as behaviour rather than as one exact string: the wording may change, but the fact
    // that something is still running must not survive the turn.
    expect(
      find.textContaining('仍在进行'),
      findsNothing,
      reason: 'the indication must track the real turn state, whatever the exact wording',
    );
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });
}
