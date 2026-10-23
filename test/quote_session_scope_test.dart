import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';
import 'package:pupu/widgets/message_markdown.dart';

class Fixture extends PreviewHarness {
  String active = 'two';
  final opened = <String>[];

  @override
  Future<CompanionHistory> listSessions() async => CompanionHistory(const [
    CompanionSession(id: 'one', title: '旧会话'),
    CompanionSession(id: 'two', title: '当前会话', isDefault: true),
  ], active);

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async {
    opened.add(id);
    if (activate) active = id;
    return [CompanionMessage('assistant', 'Reply for $id')];
  }
}

Future<void> _boot(WidgetTester tester, Fixture harness) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(380, 524);
  addTearDown(tester.view.resetDevicePixelRatio);
  addTearDown(tester.view.resetPhysicalSize);
  const desktop = MethodChannel('pupu/desktop');
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
      .setMockMethodCallHandler(desktop, (call) async {
        if (call.method == 'setExpanded') {
          tester.view.physicalSize = call.arguments == true
              ? const Size(1000, 720)
              : const Size(380, 524);
        }
        return null;
      });
  addTearDown(
    () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, null),
  );
  await tester.pumpWidget(PupuApp(harness: harness));
  await tester.tapAt(const Offset(190, 464));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
  await tester.tap(find.byTooltip('展开窗口'));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
}

void main() {
  testWidgets('quotes belong to the conversation they were taken in', (
    tester,
  ) async {
    final harness = Fixture();
    await _boot(tester, harness);

    tester
        .widget<MessageMarkdown>(find.byType(MessageMarkdown).first)
        .onQuote!('QUOTE_FROM_TWO');
    await tester.pump();
    expect(find.text('引用：QUOTE_FROM_TWO'), findsOneWidget);

    await tester.tap(find.text('旧会话'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    expect(
      find.text('引用：QUOTE_FROM_TWO'),
      findsNothing,
      reason: 'Other conversation must not inherit a staged quote',
    );

    // Coming back must restore the draft the quote belongs to.
    await tester.tap(find.text('当前会话'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    expect(find.text('引用：QUOTE_FROM_TWO'), findsOneWidget);
  });
}
