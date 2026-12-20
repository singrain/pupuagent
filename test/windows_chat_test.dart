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
  Future<CompanionHistory> listSessions() async =>
      const CompanionHistory([], 'active');

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async {
    expect(id, 'active');
    expect(activate, isFalse);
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
