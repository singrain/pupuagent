import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// 后台正忙的时候，刷新会话列表不能发起「激活读」。
///
/// 激活读要写「当前会话 / 已读位置」，后端故意不让它插队——那份状态运行中的那一轮也在读。
/// 于是它会排到模型跑完为止，长回答下直接超时，界面上就是「会话列表更新失败」。
/// 这里把 activate 的取值钉住：忙的时候只能是 false。
class _RecordingHarness extends CompanionHarness {
  final activates = <bool>[];
  bool working = false;

  @override
  bool get backgroundBusy => working;

  @override
  Future<CompanionReply> respond(String message) async =>
      const CompanionReply('好呀', PupuMood.idle);

  @override
  Future<CompanionHistory> listSessions() async => CompanionHistory(const [
    CompanionSession(id: 'live', title: '当前会话', isDefault: true),
  ], 'live');

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async {
    activates.add(activate);
    return const [];
  }
}

void main() {
  const desktop = MethodChannel('pupu/desktop');

  late _RecordingHarness harness;

  Future<void> pumpApp(WidgetTester tester) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (call) async {
          // 展开时原生层会把窗口变大；这层变化是 UI 判「到大窗口了」的依据。
          if (call.method == 'setMode' || call.method == 'setRegions') {
            tester.view.physicalSize = const Size(1280, 900);
          }
          return null;
        });
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.pump();
    // 点一下宠物，把输入卡片打开。
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
  }

  setUp(() {
    harness = _RecordingHarness();
  });

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, null);
  });

  testWidgets('idle: opening the window does mark the session read', (tester) async {
    await pumpApp(tester);
    await tester.tap(find.byTooltip('展开窗口'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    expect(harness.activates, contains(true),
        reason: '空闲时打开会话就是看过了，该标已读');
  });

  testWidgets('busy: opening the window never activates the session', (tester) async {
    await pumpApp(tester);

    // 从这一刻起后台有活，之后每一次刷新都只能只读。
    harness.working = true;
    harness.activates.clear();

    await tester.tap(find.byTooltip('展开窗口'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    expect(harness.activates, isNot(contains(true)),
        reason: '忙的时候只读预览，不替用户标已读——否则会排在模型后面超时');
  });

  testWidgets('a background job blocks the read even when the composer is idle',
      (tester) async {
    await pumpApp(tester);

    // 后台任务（不是聊天那一轮）也占着后端同一条单例。
    // 只堵聊天那一轮的话，这种时候刷新照样会超时。
    harness.working = true;
    harness.activates.clear();

    await tester.tap(find.byTooltip('展开窗口'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    expect(harness.activates, isNot(contains(true)),
        reason: '后台任务占着后端，激活读一样会排在后面');
  });
}
