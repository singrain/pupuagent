import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// Long session plus an endlessly appended message, to see whether the view follows new messages.
class _LongHarness extends CompanionHarness {
  String active = 'main';
  final messages = <String, List<CompanionMessage>>{};

  _LongHarness() {
    messages['main'] = [
      for (var i = 0; i < 400; i++)
        CompanionMessage(i.isEven ? 'user' : 'assistant', '第 $i 条消息，用来把列表撑长'),
    ];
  }

  @override
  Future<CompanionHistory> listSessions() async => CompanionHistory(
    const [CompanionSession(id: 'main', title: '长会话', isDefault: true)],
    active,
  );

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async => [...messages[id]!];

  @override
  Future<CompanionReply> respond(String message) async {
    final list = messages['main']!;
    list.add(CompanionMessage('user', message));
    list.add(const CompanionMessage('assistant', '这是新回复'));
    return const CompanionReply('这是新回复', PupuMood.idle);
  }
}

Future<_LongHarness> _openLong(WidgetTester tester) async {
  const desktop = MethodChannel('pupu/desktop');
  tester.view.physicalSize = const Size(380, 524);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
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
  final harness = _LongHarness();
  await tester.pumpWidget(PupuApp(harness: harness));
  await tester.tapAt(const Offset(190, 464));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
  await tester.tap(find.byTooltip('展开窗口'));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
  return harness;
}

void main() {
  testWidgets('after a long history loads, the newest message is on screen', (
    tester,
  ) async {
    await _openLong(tester);
    // The list is reversed (newest at bottom): scroll offset 0 means followed to the end.
    final scrollable = find.byType(Scrollable).last;
    final position = tester.state<ScrollableState>(scrollable).position;
    expect(
      position.pixels,
      0,
      reason: 'a freshly opened chat must sit at the newest message',
    );
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a new turn scrolls to its own messages, not an old spot', (
    tester,
  ) async {
    await _openLong(tester);
    await tester.enterText(find.byType(TextField), '刚发的一句');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    await tester.pump(const Duration(milliseconds: 240));

    expect(
      find.text('这是新回复'),
      findsOneWidget,
      reason: 'the reply just arrived, so it has to be in view',
    );
    await tester.pumpWidget(const SizedBox());
  });
}
