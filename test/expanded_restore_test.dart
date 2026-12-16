import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

void main() {
  testWidgets(
    'a launch that quit from the large window reopens expanded',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1060, 760);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.view.resetPhysicalSize);
      const channel = MethodChannel('pupu/desktop');
      var expandedCalls = <bool>[];
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
            if (call.method == 'getDisplaySettings') {
              return <String, dynamic>{
                'mode': 'desktop',
                'topInset': 0,
                'notchWidth': 0,
                'barHeight': 24,
                // Last closed as a big window.
                'expanded': true,
              };
            }
            if (call.method == 'setExpanded') {
              expandedCalls.add(call.arguments == true);
            }
            return null;
          });
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(channel, null),
      );

      await tester.pumpWidget(PupuApp(harness: PreviewHarness()));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 120));
      await tester.pump(const Duration(milliseconds: 120));

      expect(
        expandedCalls.contains(true),
        isTrue,
        reason: 'the window has to be told to expand during launch',
      );
      // Two big-window-only items: New chat and group titles. None in mini window or island.
      expect(find.text('新对话'), findsOneWidget);
      expect(find.text('一起聊过的'), findsOneWidget);
    },
  );

  testWidgets('the restored window loads its transcript once the harness is up',
      (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1060, 760);
    addTearDown(tester.view.resetDevicePixelRatio);
    addTearDown(tester.view.resetPhysicalSize);
    const channel = MethodChannel('pupu/desktop');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
          if (call.method == 'getDisplaySettings') {
            return <String, dynamic>{
              'mode': 'island',
              'topInset': 28,
              'notchWidth': 180,
              'barHeight': 28,
              'expanded': true,
            };
          }
          return null;
        });
    addTearDown(
      () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, null),
    );

    await tester.pumpWidget(PupuApp(harness: _HistoryHarness()));
    await tester.pump();
    for (var i = 0; i < 10; i++) {
      await tester.pump(const Duration(milliseconds: 120));
    }

    // Last closed as a big window while displayMode is still island: still restore the big window with history.
    expect(find.text('新对话'), findsOneWidget);
    expect(find.text('历史里的那句话', findRichText: true), findsOneWidget);
  });
}

class _HistoryHarness extends CompanionHarness {
  @override
  Future<void> initialize() async {}

  @override
  Future<CompanionHistory> listSessions() async => const CompanionHistory([
        CompanionSession(id: 's1', title: '会话一', isDefault: true),
      ], 's1');

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
    int? limit,
  }) async =>
      const [CompanionMessage('assistant', '历史里的那句话')];

  @override
  Future<CompanionReply> respond(String message) async =>
      const CompanionReply('好。', PupuMood.idle);
}
