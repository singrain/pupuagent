import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// The plan must be visible: one glance at the top row shows progress.
class _PlanBook extends CompanionHarness {
  @override
  Future<CompanionReply> respond(String message) async =>
      const CompanionReply('好呀', PupuMood.idle);

  @override
  Future<CompanionHistory> listSessions() async => CompanionHistory(
    [CompanionSession(id: 'main', title: '主对话', isDefault: true)],
    'main',
    plan: const CompanionPlan('main', [
      CompanionPlanStep('修空值 NPE', 'completed'),
      CompanionPlanStep('AlarmManager 接管响铃', 'in_progress'),
      CompanionPlanStep('Play 后台配 SKU', 'blocked'),
    ]),
  );

  @override
  Future<CompanionHistoryPage> openSessionWindow(
    String id, {
    bool activate = false,
    int limit = 300,
    int offset = 0,
  }) async => const CompanionHistoryPage(messages: [], total: 0);
}

void main() {
  const desktop = MethodChannel('pupu/desktop');

  Future<void> pumpApp(WidgetTester tester) async {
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
    await tester.pumpWidget(PupuApp(harness: _PlanBook()));
    await tester.pump();
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    await tester.tap(find.byTooltip('展开窗口'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
  }

  testWidgets('the strip shows progress and the step being worked on', (
    tester,
  ) async {
    await pumpApp(tester);
    expect(find.text('清单 1/3 · AlarmManager 接管响铃'), findsOneWidget);
  });

  testWidgets('tapping the strip lists every step, blocked ones included', (
    tester,
  ) async {
    await pumpApp(tester);
    await tester.tap(find.textContaining('清单 1/3'));
    // The desktop mascot keeps breathing; pumpAndSettle never settles, so pump two frames.
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.text('任务清单'), findsOneWidget);
    expect(find.text('修空值 NPE'), findsOneWidget);
    expect(find.text('AlarmManager 接管响铃'), findsOneWidget);
    expect(find.text('Play 后台配 SKU'), findsOneWidget);
    await tester.tap(find.text('关闭'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.text('任务清单'), findsNothing);
  });
}
