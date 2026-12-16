import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// Whether a sentence was a plan turn or a triple-think turn is restored from one marker
/// after storage; in the seconds before, the bubble needs its tag or it looks like an
/// ordinary question.
class _BadgeBook extends CompanionHarness {
  String? last;

  @override
  List<String> get suggestions => const ['计划', '三思'];

  @override
  Future<CompanionReply> respond(String message) async {
    last = message;
    return const CompanionReply('好', PupuMood.idle);
  }

  @override
  Future<CompanionHistory> listSessions() async => CompanionHistory([
    CompanionSession(id: 'main', title: '主对话', isDefault: true),
  ], 'main');

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async => const [];
}

void main() {
  const desktop = MethodChannel('pupu/desktop');

  Future<_BadgeBook> pumpExpanded(WidgetTester tester) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (call) async {
          if (call.method == 'setMode' || call.method == 'setRegions') {
            tester.view.physicalSize = const Size(1280, 900);
          }
          return null;
        });
    final harness = _BadgeBook();
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.pump();
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    await tester.tap(find.byTooltip('展开窗口'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    return harness;
  }

  testWidgets('a plan turn wears its badge the moment it is sent', (
    tester,
  ) async {
    final harness = await pumpExpanded(tester);

    await tester.tap(find.text('计划'), warnIfMissed: false);
    await tester.pump();
    // Confirm the tap really attached the mode: the chip hit area is bigger than the text.
    expect(find.text('#计划'), findsOneWidget);
    await tester.enterText(find.byType(TextField).last, '看看这个方案');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));

    expect(harness.last, '看看这个方案');
    // Before any history re-read, this sentence must carry its own tag.
    expect(find.byKey(const ValueKey('mode-badge-plan')), findsOneWidget);
    expect(find.byKey(const ValueKey('mode-badge-think')), findsNothing);
    // The composer chip is removed as usual; only the bubble one stays.
    expect(find.text('#计划'), findsOneWidget);
  });

  testWidgets('a triple-think turn wears its own badge, not the plan one', (
    tester,
  ) async {
    final harness = await pumpExpanded(tester);

    await tester.tap(find.text('三思'), warnIfMissed: false);
    await tester.pump();
    expect(find.text('#三思'), findsOneWidget);
    await tester.enterText(find.byType(TextField).last, '这个方案再想想');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));

    expect(harness.last, '这个方案再想想');
    // Each turn wears its own: triple-think is not plan and vice versa.
    expect(find.byKey(const ValueKey('mode-badge-think')), findsOneWidget);
    expect(find.byKey(const ValueKey('mode-badge-plan')), findsNothing);
    expect(find.text('#三思'), findsOneWidget);
  });
}
