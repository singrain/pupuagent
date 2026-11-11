import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/ui/pupu_ui.dart';
import 'package:pupu/widgets/pupu_icon.dart';

Widget gallery(
  BuildContext context, {
  required WidgetStatesController states,
  required VoidCallback onAction,
}) => Column(
  crossAxisAlignment: CrossAxisAlignment.stretch,
  children: [
    Text('Pupu · 界面组件', style: PupuType.title(context)),
    const SizedBox(height: 8),
    const PupuHint('统一文字、颜色与交互状态，让每个入口都像同一个产品。'),
    const SizedBox(height: 16),
    PupuPanel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('按钮与状态', style: PupuType.section(context)),
          const SizedBox(height: 12),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              FilledButton(onPressed: onAction, child: const Text('主要操作')),
              TextButton(
                statesController: states,
                onPressed: onAction,
                child: const Text('次要操作'),
              ),
              const TextButton(onPressed: null, child: Text('暂不可用')),
              IconButton(
                tooltip: '复制',
                onPressed: onAction,
                icon: const PupuIcon(PupuSymbol.copy),
              ),
            ],
          ),
          const SizedBox(height: 12),
          const Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              PupuBadge('待执行'),
              PupuBadge('运行中', tone: PupuTone.information),
              PupuBadge('已完成', tone: PupuTone.success),
              PupuBadge('失败', tone: PupuTone.error),
            ],
          ),
        ],
      ),
    ),
    const SizedBox(height: 16),
    PupuPanel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('输入与焦点', style: PupuType.section(context)),
          const SizedBox(height: 12),
          const TextField(
            decoration: InputDecoration(
              labelText: '连接地址',
              hintText: 'https://…',
            ),
          ),
          const SizedBox(height: 12),
          const PupuInputSurface(
            child: Padding(
              padding: EdgeInsets.symmetric(horizontal: 12),
              child: TextField(
                key: ValueKey('gallery-composer'),
                minLines: 1,
                maxLines: 3,
                decoration: InputDecoration(
                  hintText: '跟 pupu 说句话…',
                  border: InputBorder.none,
                  enabledBorder: InputBorder.none,
                  focusedBorder: InputBorder.none,
                  filled: false,
                ),
              ),
            ),
          ),
        ],
      ),
    ),
    const SizedBox(height: 16),
    const PupuHint('连接暂时没完成，已保留你输入的内容。', tone: PupuTone.error),
    const SizedBox(height: 8),
    const PupuHint('设置已保存。', tone: PupuTone.success),
    const SizedBox(height: 8),
    const PupuHint('提示用于解释下一步，不占用聊天回复。', tone: PupuTone.information),
  ],
);

void main() {
  testWidgets(
    'shared controls keep stable bounds on hover; focus preserves multiline input',
    (tester) async {
      tester.view.physicalSize = const Size(900, 880);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final states = WidgetStatesController();
      addTearDown(states.dispose);
      var calls = 0;
      await tester.pumpWidget(
        MaterialApp(
          theme: PupuTheme.light(),
          home: Scaffold(
            body: SingleChildScrollView(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Builder(
                  builder: (context) =>
                      gallery(context, states: states, onAction: () => calls++),
                ),
              ),
            ),
          ),
        ),
      );
      final button = find.widgetWithText(TextButton, '次要操作');
      final bounds = tester.getRect(button);
      final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
      await mouse.addPointer(location: Offset.zero);
      addTearDown(mouse.removePointer);
      await mouse.moveTo(tester.getCenter(button));
      await tester.pump(const Duration(milliseconds: 160));
      expect(states.value.contains(WidgetState.hovered), true);
      expect(tester.getRect(button), bounds);
      await tester.tap(button);
      await tester.pump();
      expect(calls, 1);
      final disabled = tester.widget<TextButton>(
        find.widgetWithText(TextButton, '暂不可用'),
      );
      expect(disabled.onPressed, isNull);
      final input = find.byKey(const ValueKey('gallery-composer'));
      await tester.enterText(input, '第一行\n第二行');
      await tester.pump(const Duration(milliseconds: 160));
      expect(
        tester
            .widget<EditableText>(
              find.descendant(of: input, matching: find.byType(EditableText)),
            )
            .controller
            .text,
        '第一行\n第二行',
      );
      final surface = find.descendant(
        of: find.byType(PupuInputSurface),
        matching: find.byType(AnimatedContainer),
      );
      final decoration =
          tester.widget<AnimatedContainer>(surface).decoration!
              as BoxDecoration;
      expect((decoration.border! as Border).top.color, PupuColors.of(tester.element(surface)).focus);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('component gallery fits compact and expanded widths', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetDevicePixelRatio);
    addTearDown(tester.view.resetPhysicalSize);
    await tester.runAsync(() async {
      final font = FontLoader('.AppleSystemUIFont');
      font.addFont(
        Future.value(
          ByteData.sublistView(
            await File('/System/Library/Fonts/STHeiti Light.ttc').readAsBytes(),
          ),
        ),
      );
      await font.load();
    });
    final states = WidgetStatesController();
    addTearDown(states.dispose);
    for (final width in [340.0, 920.0]) {
      tester.view.physicalSize = Size(width, 960);
      final boundary = GlobalKey();
      await tester.pumpWidget(
        MaterialApp(
          theme: PupuTheme.light(),
          home: Scaffold(
            body: RepaintBoundary(
              key: boundary,
              child: Material(
                color: PupuColors.light.surface,
                child: SingleChildScrollView(
                  child: Padding(
                    padding: const EdgeInsets.all(20),
                    child: Builder(
                      builder: (context) =>
                          gallery(context, states: states, onAction: () {}),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      final render =
          boundary.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      await tester.runAsync(() async {
        final image = await render.toImage(pixelRatio: 1.5);
        final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
        await File('.dev/qa/ui-system-${width.toInt()}.png')
            .writeAsBytes(bytes!.buffer.asUint8List());
        image.dispose();
      });
      await tester.pumpWidget(const SizedBox());
    }
  });
}
