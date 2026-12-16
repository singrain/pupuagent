import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// An emoji-only reply in history hangs on the user message (react field). When the
/// model also writes the emoji in the reply, that bubble must be pulled back — show once.
class _ReactHarness extends CompanionHarness {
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
  ], 'live');

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async => const [];
}

void main() {
  const desktop = MethodChannel('pupu/desktop');

  Future<_ReactHarness> pumpChat(WidgetTester tester) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (_) async => null);
    addTearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, null);
    });
    final harness = _ReactHarness();
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    return harness;
  }

  Future<void> send(WidgetTester tester, String text) async {
    await tester.enterText(find.byType(TextField), text);
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
  }

  testWidgets('a reaction replaces the emoji bubble the model also wrote', (
    tester,
  ) async {
    final harness = await pumpChat(tester);
    await send(tester, 'ok');
    // The model says the emoji as text first, react lands later.
    harness.onAssistantMessage!('👌');
    await tester.pump();
    expect(
      find.text('👌'),
      findsOneWidget,
      reason: '正文里的表情此时还是一条普通回复',
    );
    expect(
      tester.widget<Text>(find.text('👌')).style?.fontSize,
      isNot(18),
      reason: '气泡里的正文，不是挂在消息下的表情',
    );

    harness.onReact!(const CompanionReact(emoji: '👌'));
    await tester.pump();

    expect(
      find.text('👌'),
      findsNothing,
      reason: '表情已经挂在你说的话下面了，小窗不该再多一个气泡重复它',
    );
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });
}
