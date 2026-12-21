import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/widgets/windows_chat.dart';

class _Chat extends CompanionHarness {
  bool secret = true;
  bool closed = false;
  final sent = <String>[];

  @override
  bool get sensitiveInput => secret;
  @override
  String get initialReply => 'Enter key';
  @override
  List<String> get suggestions => const [];

  @override
  Future<CompanionHistory> listSessions() async => const CompanionHistory([
    CompanionSession(id: 'active', title: 'First'),
    CompanionSession(id: 'second', title: 'Second'),
  ], 'active');

  @override
  Future<CompanionTaskPage> listTasks({int offset = 0, int limit = 50}) async =>
      const CompanionTaskPage(
        tasks: [CompanionTask(id: 'one', title: 'Daily news')],
      );

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async {
    if (id == 'second') {
      expect(activate, isTrue);
      return const [CompanionMessage('user', 'Another conversation')];
    }
    expect(id, 'active');
    return const [CompanionMessage('user', 'Previous message')];
  }

  @override
  Future<CompanionReply> respond(String message) async {
    sent.add(message);
    secret = false;
    return const CompanionReply('OK', PupuMood.idle);
  }

  @override
  void dispose() => closed = true;
}

void main() {
  testWidgets('Windows sessions isolate drafts and expose saved tasks', (
    tester,
  ) async {
    final chat = _Chat()..secret = false;
    await tester.pumpWidget(MaterialApp(home: WindowsChat(harness: chat)));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'first draft');
    for (final title in ['Second', 'First']) {
      await tester.tap(find.byIcon(Icons.forum_outlined));
      await tester.pumpAndSettle();
      await tester.tap(find.text(title));
      await tester.pumpAndSettle();
      if (title == 'Second') {
        expect(find.text('first draft'), findsNothing);
        expect(find.text('Another conversation'), findsOneWidget);
      }
    }
    expect(find.text('first draft'), findsOneWidget);
    await tester.tap(find.byIcon(Icons.more_horiz));
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.alarm_outlined));
    await tester.pumpAndSettle();
    expect(find.text('Daily news'), findsOneWidget);
  });

  testWidgets('Restores history and never echoes the key into the chat', (
    tester,
  ) async {
    final chat = _Chat();
    await tester.pumpWidget(MaterialApp(home: WindowsChat(harness: chat)));
    await tester.pumpAndSettle();
    final field = find.byType(TextField);
    expect(find.text('Previous message'), findsOneWidget);
    expect(tester.widget<TextField>(field).obscureText, isTrue);
    await tester.enterText(field, 'sample-secret');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pumpAndSettle();
    expect(
      find.textContaining('sample-secret', findRichText: true),
      findsNothing,
    );
    expect(tester.widget<TextField>(field).obscureText, isFalse);
    await tester.enterText(field, '你好');
    await tester.tap(find.byIcon(Icons.arrow_upward_rounded));
    await tester.pumpAndSettle();
    expect(chat.sent, ['sample-secret', '你好']);
    expect(find.text('你好'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    expect(chat.closed, isTrue);
  });
}
