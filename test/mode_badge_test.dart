import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// 一句话是「计划轮」还是「三思轮」，落盘以后靠一行标记还原；
/// 可刚发出去那几秒它还没落盘，气泡上要是没有标签，看着就跟普通提问一模一样——
/// 计划轮尤其容易被当成「没说清就动手了」。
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
    // 先确认这一下真把模式挂上了：chip 的命中区比文字大，点偏一格也会落到父级，
    // 所以不许拿“没报错”当挂上了。
    expect(find.text('#计划'), findsOneWidget);
    await tester.enterText(find.byType(TextField).last, '看看这个方案');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));

    expect(harness.last, '看看这个方案');
    // 还没重读历史，这一句就得自己带着标签。
    expect(find.byKey(const ValueKey('mode-badge-plan')), findsOneWidget);
    expect(find.byKey(const ValueKey('mode-badge-think')), findsNothing);
    // 输入框里那枚照规矩摘下，只留下气泡上这一枚。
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
    // 两种轮各自贴自己的：三思轮不能被当成计划轮，反过来也不行。
    expect(find.byKey(const ValueKey('mode-badge-think')), findsOneWidget);
    expect(find.byKey(const ValueKey('mode-badge-plan')), findsNothing);
    expect(find.text('#三思'), findsOneWidget);
  });
}
