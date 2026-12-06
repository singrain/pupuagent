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
                // 上次是关在大窗。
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
      // 大窗独有的两处：侧栏的「新对话」和分组标题。小窗、岛都没有。
      expect(find.text('新对话'), findsOneWidget);
      expect(find.text('一起聊过的'), findsOneWidget);
    },
  );
}
