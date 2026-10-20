import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/main.dart';
import 'package:pupu/agent/companion_harness.dart';

class _TaskPagePreview extends PreviewHarness {
  @override
  List<String> get suggestions => const ['查看任务'];
  @override
  Future<CompanionHistory> listSessions() async =>
      const CompanionHistory([], 'fixture');
  @override
  Future<CompanionTaskPage> listTasks({int offset = 0, int limit = 50}) async =>
      CompanionTaskPage(
        tasks: [
          CompanionTask(
            id: 'soon',
            title: '下班前提醒我整理今天的进度',
            kind: 'reminder',
            dueAt: DateTime.now().add(const Duration(hours: 1)),
            status: 'pending',
          ),
          const CompanionTask(
            id: 'old',
            title: '以前完成的测试任务',
            status: 'completed',
            result: '不会默认铺满页面',
          ),
        ],
        total: 2,
      );
}

void main() {
  testWidgets('render the desktop-size interaction card without overflow', (
    tester,
  ) async {
    const desktop = MethodChannel('pupu/desktop');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (_) async => null);
    addTearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, null);
    });
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.runAsync(() async {
      final textFont = FontLoader('.AppleSystemUIFont');
      textFont.addFont(
        Future.value(
          ByteData.sublistView(
            await File('/System/Library/Fonts/STHeiti Light.ttc').readAsBytes(),
          ),
        ),
      );
      await textFont.load();
      final icons = FontLoader('MaterialIcons');
      icons.addFont(
        Future.value(
          ByteData.sublistView(
            await File(
              '.dev/flutter/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
            ).readAsBytes(),
          ),
        ),
      );
      await icons.load();
    });
    final boundary = GlobalKey();
    await tester.pumpWidget(
      RepaintBoundary(
        key: boundary,
        child: PupuApp(harness: PreviewHarness()),
      ),
    );
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 220));
    expect(find.byType(TextField), findsOneWidget);
    expect(tester.takeException(), isNull);
    final render =
        boundary.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    await tester.runAsync(() async {
      final image = await render.toImage(pixelRatio: 2);
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      final file = File('.dev/qa/pupu-interaction-preview.png');
      await file.parent.create(recursive: true);
      await file.writeAsBytes(bytes!.buffer.asUint8List());
      image.dispose();
    });
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets(
    'compact task page uses the full content area and folds completed records',
    (tester) async {
      tester.view.physicalSize = const Size(380, 524);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      const desktop = MethodChannel('pupu/desktop');
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, (_) async => null);
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(desktop, null),
      );
      final boundary = GlobalKey();
      await tester.pumpWidget(
        RepaintBoundary(
          key: boundary,
          child: PupuApp(harness: _TaskPagePreview()),
        ),
      );
      await tester.tapAt(const Offset(190, 464));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      await tester.tap(find.text('查看任务'));
      await tester.pump();
      expect(find.byType(TextField), findsNothing);
      expect(find.byKey(const ValueKey('quick-actions')), findsNothing);
      expect(find.text('以前完成的测试任务'), findsNothing);
      expect(find.text('已结束 · 1'), findsOneWidget);
      expect(tester.takeException(), isNull);
      final render =
          boundary.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      await tester.runAsync(() async {
        final image = await render.toImage(pixelRatio: 2);
        final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
        await File('.dev/qa/task-page-compact-fixed.png')
            .writeAsBytes(bytes!.buffer.asUint8List());
        image.dispose();
      });
      await tester.tap(find.text('已结束 · 1'));
      await tester.pump();
      expect(find.text('以前完成的测试任务'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    },
  );
}
