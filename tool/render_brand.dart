// Visual QA only. Does not launch Pupu or connect to its backend.
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';
import 'package:pupu/pupu/pupu_artwork.dart';
import 'package:pupu/pupu/pupu_character.dart';
import 'package:pupu/pupu/pupu_painter.dart';
import 'package:pupu/pupu/pupu_wordmark.dart';

void main() {
  testWidgets('render all brand states on light and dark surfaces', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1100, 780);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.runAsync(() async {
      await PupuArtwork.loadBody();
    });
    await tester.runAsync(() async {
      final font = FontLoader('BrandPreview');
      font.addFont(
        Future.value(
          ByteData.sublistView(
            await File('/System/Library/Fonts/Helvetica.ttc').readAsBytes(),
          ),
        ),
      );
      await font.load();
    });
    final boundary = GlobalKey();
    Widget character(PupuMood mood, {String? side}) => SizedBox(
      width: 142,
      height: 148,
      child: Column(
        children: [
          PupuCharacter(
            size: const Size(140, 126),
            time: 1,
            mood: mood,
            dockSide: side,
          ),
          Text(side ?? mood.name, style: const TextStyle(fontSize: 13)),
        ],
      ),
    );
    await tester.pumpWidget(
      MaterialApp(
        home: RepaintBoundary(
          key: boundary,
          child: Column(
            children: [
              for (final dark in [false, true])
                Expanded(
                  child: ColoredBox(
                    color: dark
                        ? const Color(0xFF182132)
                        : const Color(0xFFF9F8F5),
                    child: DefaultTextStyle(
                      style: TextStyle(
                        fontFamily: 'BrandPreview',
                        color: dark ? Colors.white : const Color(0xFF243044),
                      ),
                      child: Padding(
                        padding: const EdgeInsets.all(20),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                CustomPaint(
                                  size: const Size(26, 23),
                                  painter: PupuPainter(
                                    time: 0,
                                    mood: PupuMood.think,
                                    gaze: Offset.zero,
                                    press: 0,
                                    tint: dark
                                        ? Colors.white
                                        : const Color(0xFF243044),
                                  ),
                                ),
                                const SizedBox(width: 8),
                                PupuWordmark(
                                  width: 90,
                                  color: dark
                                      ? Colors.white
                                      : const Color(0xFF243044),
                                ),
                                const SizedBox(width: 36),
                                const Text(
                                  'Brand / desktop / island / edge preview',
                                ),
                              ],
                            ),
                            const SizedBox(height: 14),
                            Row(
                              children: [
                                for (final mood in PupuMood.values)
                                  character(mood),
                                const SizedBox(width: 12),
                                const PupuCharacter(
                                  size: Size(140, 126),
                                  time: 1,
                                  mood: PupuMood.think,
                                  working: true,
                                ),
                              ],
                            ),
                            Row(
                              children: [
                                character(PupuMood.idle, side: 'left'),
                                character(PupuMood.idle, side: 'right'),
                                for (final width in [20.0, 32.0, 64.0])
                                  Padding(
                                    padding: const EdgeInsets.all(12),
                                    child: PupuCharacter(
                                      size: Size(width, width * .9),
                                      time: 1,
                                      mood: PupuMood.think,
                                    ),
                                  ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
    await tester.pump();
    await tester.runAsync(() async {
      await Future<void>.delayed(const Duration(milliseconds: 100));
    });
    await tester.pump();
    expect(tester.takeException(), isNull);
    final render =
        boundary.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    await tester.runAsync(() async {
      final image = await render.toImage(pixelRatio: 2);
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      final file = File('.dev/qa/brand-refresh.png');
      await file.parent.create(recursive: true);
      await file.writeAsBytes(bytes!.buffer.asUint8List());
      image.dispose();
    });
    await tester.pumpWidget(const SizedBox());

    // Expanded-window fixture: preview harness + mocked window channel only.
    // Never launch the desktop application or contact the real backend.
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
    const desktop = MethodChannel('pupu/desktop');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (call) async {
          if (call.method == 'setExpanded') {
            tester.view.physicalSize = const Size(1000, 720);
          }
          return null;
        });
    addTearDown(
      () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, null),
    );
    tester.view.physicalSize = const Size(380, 524);
    final expanded = GlobalKey();
    await tester.pumpWidget(
      RepaintBoundary(
        key: expanded,
        child: PupuApp(harness: PreviewHarness()),
      ),
    );
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    await tester.tap(find.byTooltip('展开窗口'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    expect(find.byType(PupuWordmark), findsOneWidget);
    expect(tester.takeException(), isNull);
    final expandedRender =
        expanded.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    await tester.runAsync(() async {
      final image = await expandedRender.toImage(pixelRatio: 2);
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      await File('.dev/qa/pupu-expanded-brand.png')
          .writeAsBytes(bytes!.buffer.asUint8List());
      image.dispose();
    });
    await tester.pumpWidget(const SizedBox());
  });
}
