// Offline animation QA. Uses the real character widget, no app/backend launch.
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/pupu/pupu_artwork.dart';
import 'package:pupu/pupu/pupu_character.dart';

void main() {
  testWidgets(
    'render idle, attention, press, release and completion animation',
    (tester) async {
      tester.view.physicalSize = const Size(600, 360);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.runAsync(() async {
        final font = FontLoader('PupuMotionPreview');
        font.addFont(
          Future.value(
            ByteData.sublistView(
              await File('/System/Library/Fonts/Helvetica.ttc').readAsBytes(),
            ),
          ),
        );
        await font.load();
        for (final mood in PupuMood.values) {
          await PupuArtwork.loadState(mood);
        }
        await PupuArtwork.loadArtwork('working');
        await Directory('.dev/qa/pupu-motion').create(recursive: true);
      });
      final boundary = GlobalKey();
      final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
      await mouse.addPointer(location: const Offset(20, 20));
      for (var frame = 0; frame < 360; frame++) {
        final time = frame / 20;
        final stage = time < 5
            ? 'IDLE / natural blink'
            : time < 7.5
            ? 'ATTENTION / noticing you'
            : time < 8
            ? 'PRESS / hello'
            : time < 10
            ? 'RELEASE / a small response'
            : time < 12
            ? 'THINK / looking up'
            : time < 15
            ? 'WORK / small typing bursts'
            : 'DONE / one happy response';
        final pointerStep = (frame - 100).clamp(0, 49);
        final pointer = Offset(350 + pointerStep * .4, 145 + pointerStep * .35);
        final mood = time < 10
            ? PupuMood.idle
            : time < 15
            ? PupuMood.think
            : PupuMood.happy;
        await tester.pumpWidget(
          MaterialApp(
            home: RepaintBoundary(
              key: boundary,
              child: Material(
                color: const Color(0xFFF7F8FA),
                child: Stack(
                  children: [
                    const Positioned(
                      left: 28,
                      top: 24,
                      child: Text(
                        'pupu / motion preview',
                        style: TextStyle(
                          fontFamily: 'PupuMotionPreview',
                          fontSize: 17,
                          color: Color(0xFF233348),
                        ),
                      ),
                    ),
                    Positioned(
                      left: 210,
                      top: 85,
                      child: PupuCharacter(
                        size: const Size(180, 162),
                        time: time,
                        mood: mood,
                        working: time >= 12 && time < 15,
                        press: time >= 7.5 && time < 8 ? 1 : 0,
                      ),
                    ),
                    if (time >= 5 && time < 9)
                      Positioned(
                        left: pointer.dx,
                        top: pointer.dy,
                        child: IgnorePointer(
                          child: CustomPaint(
                            size: const Size(20, 25),
                            painter: _PreviewCursor(
                              pressed: time >= 7.5 && time < 8,
                            ),
                          ),
                        ),
                      ),
                    Positioned(
                      left: 28,
                      bottom: 28,
                      child: Text(
                        stage,
                        style: const TextStyle(
                          fontFamily: 'PupuMotionPreview',
                          fontSize: 15,
                          color: Color(0xFF526277),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        );
        if (frame == 100) await mouse.moveTo(const Offset(350, 145));
        if (frame > 100 && frame < 150) {
          await mouse.moveTo(
            Offset(350 + (frame - 100) * .4, 145 + (frame - 100) * .35),
          );
        }
        if (frame == 180) await mouse.moveTo(const Offset(20, 20));
        await tester.pump(const Duration(milliseconds: 50));
        expect(tester.takeException(), isNull);
        final render =
            boundary.currentContext!.findRenderObject()!
                as RenderRepaintBoundary;
        await tester.runAsync(() async {
          final image = await render.toImage();
          final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
          await File(
            '.dev/qa/pupu-motion/frame-${frame.toString().padLeft(3, '0')}.png',
          ).writeAsBytes(bytes!.buffer.asUint8List());
          image.dispose();
        });
      }
      await mouse.removePointer();
      await tester.pumpWidget(const SizedBox());
    },
  );
}

class _PreviewCursor extends CustomPainter {
  const _PreviewCursor({required this.pressed});
  final bool pressed;
  @override
  void paint(Canvas canvas, Size size) {
    if (pressed) {
      canvas.drawCircle(
        const Offset(2, 2),
        10,
        Paint()..color = const Color(0x4460A9E7),
      );
    }
    final path = Path()
      ..moveTo(0, 0)
      ..lineTo(0, 18)
      ..lineTo(4, 14)
      ..lineTo(8, 22)
      ..lineTo(12, 20)
      ..lineTo(8, 12)
      ..lineTo(15, 12)
      ..close();
    canvas.drawPath(path, Paint()..color = Colors.white);
    canvas.drawPath(
      path,
      Paint()
        ..color = const Color(0xFF243044)
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.1,
    );
  }

  @override
  bool shouldRepaint(covariant _PreviewCursor old) => pressed != old.pressed;
}
