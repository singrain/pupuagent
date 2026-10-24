import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/main.dart';
import 'package:pupu/agent/companion_harness.dart';

void main() {
  testWidgets(
    'island replaces desktop pet, preserves draft, expands and restores mode',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(380, 524);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.view.resetPhysicalSize);
      const channel = MethodChannel('pupu/desktop');
      var mode = 'desktop';
      var expanded = false;
      final harness = PreviewHarness();
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
            if (call.method == 'getDisplaySettings') {
              return {
                'mode': mode,
                'topInset': 28,
                'notchWidth': 180,
                'barHeight': 28,
              };
            }
            if (call.method == 'setDisplayMode') {
              mode = call.arguments as String;
              return {
                'mode': mode,
                'topInset': 28,
                'notchWidth': 180,
                'barHeight': 28,
              };
            }
            if (call.method == 'setExpanded') {
              expanded = call.arguments == true;
              tester.view.physicalSize = expanded
                  ? const Size(1060, 760)
                  : const Size(420, 448);
            }
            if (call.method == 'setRegions' && !expanded) {
              final open = (call.arguments as Map)['chat'] == true;
              tester.view.physicalSize = mode == 'island'
                  ? (open ? const Size(420, 448) : const Size(276, 28))
                  : const Size(380, 524);
            }
            return null;
          });
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(channel, null),
      );
      await tester.pumpWidget(PupuApp(harness: harness));
      await tester.pump();
      await tester.tapAt(const Offset(190, 464));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));
      await tester.enterText(find.byType(TextField), '保留草稿');
      await tester.tap(find.byTooltip('设置'));
      await tester.pump();
      await tester.ensureVisible(find.text('灵动岛'));
      await tester.pump();
      await tester.tap(find.text('灵动岛'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));
      expect(mode, 'island');
      expect(find.byKey(const ValueKey('desktop-pet')), findsNothing);
      expect(find.byKey(const ValueKey('island-header')), findsOneWidget);
      await tester.tap(find.byTooltip('返回聊天'));
      await tester.pump();
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        '保留草稿',
      );
      await tester.tap(find.byTooltip('收起').last);
      await tester.pump();
      expect(find.byType(TextField), findsNothing);
      expect(tester.view.physicalSize, const Size(276, 28));
      final face = tester.getRect(find.byKey(const ValueKey('island-face')));
      final camera = tester.getRect(
        find.byKey(const ValueKey('island-camera-gap')),
      );
      expect(face.right, lessThanOrEqualTo(camera.left));
      expect(camera.width, 180);
      expect(camera.top, 0);
      expect(camera.bottom, 28);
      expect(
        tester.getSize(find.byKey(const ValueKey('island-header'))).height,
        28,
      );
      await tester.tapAt(const Offset(24, 14));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));
      expect(find.byType(TextField), findsOneWidget);
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        '保留草稿',
      );
      await tester.tap(find.byTooltip('展开窗口'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));
      expect(find.text('新对话'), findsWidgets);
      await tester.tap(find.byTooltip('回到桌面'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));
      expect(find.byKey(const ValueKey('island-header')), findsOneWidget);
      expect(find.byKey(const ValueKey('desktop-pet')), findsNothing);
      await tester.tap(find.byTooltip('收起').last);
      await tester.pump();
      harness.onNotice?.call(
        const CompanionNotice(
          id: 'island-test',
          title: '喝水',
          text: '灵动岛提醒测试',
          kind: 'reminder',
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));
      expect(find.text('灵动岛提醒测试'), findsOneWidget);
      expect(
        tester.widget<TextField>(find.byType(TextField)).focusNode!.hasFocus,
        false,
      );
      await tester.tap(find.text('知道了'));
      await tester.pump();
      await tester.tap(find.byTooltip('设置'));
      await tester.pump();
      await tester.tap(find.text('桌面宠物'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));
      expect(mode, 'desktop');
      expect(find.byKey(const ValueKey('desktop-pet')), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      mode = 'island';
      await tester.pumpWidget(PupuApp(harness: PreviewHarness()));
      await tester.pump();
      expect(find.byKey(const ValueKey('desktop-pet')), findsNothing);
      expect(find.byKey(const ValueKey('island-header')), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets('screen without notch uses only menu bar height', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(148, 24);
    addTearDown(tester.view.resetDevicePixelRatio);
    addTearDown(tester.view.resetPhysicalSize);
    const channel = MethodChannel('pupu/desktop');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
          if (call.method == 'getDisplaySettings') {
            return {
              'mode': 'island',
              'topInset': 0,
              'notchWidth': 0,
              'barHeight': 24,
            };
          }
          return null;
        });
    addTearDown(
      () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, null),
    );
    await tester.pumpWidget(PupuApp(harness: PreviewHarness()));
    await tester.pump();
    expect(
      tester.getSize(find.byKey(const ValueKey('island-header'))).height,
      24,
    );
    expect(
      tester.getSize(find.byKey(const ValueKey('island-camera-gap'))).width,
      0,
    );
    expect(find.byKey(const ValueKey('desktop-pet')), findsNothing);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });
}
