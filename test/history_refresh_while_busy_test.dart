import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// While the backend is busy, refreshing the session list must not do an activate read.
///
/// It queues behind the running turn and times out (session list update failed).
/// Pin activate to false when busy.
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
          // On expand the native layer makes the window large; the UI reads that as big window.
          if (call.method == 'setMode' || call.method == 'setRegions') {
            tester.view.physicalSize = const Size(1280, 900);
          }
          return null;
        });
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.pump();
    // Click the pet to open the input card.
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

    // From here on work is running; every refresh must be read-only.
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

    // Background tasks (not chat turns) hold the same backend queue;
    // blocking only chat still times out.
    harness.working = true;
    harness.activates.clear();

    await tester.tap(find.byTooltip('展开窗口'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    expect(harness.activates, isNot(contains(true)),
        reason: '后台任务占着后端，激活读一样会排在后面');
  });
}
