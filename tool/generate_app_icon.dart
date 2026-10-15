// Regenerate with: scripts/flutterw test tool/generate_app_icon.dart
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/pupu/pupu_painter.dart';

void main() {
  test('Generate macOS icon assets from the desktop character', () async {
    for (final pixels in [16, 32, 64, 128, 256, 512, 1024]) {
      final recorder = ui.PictureRecorder();
      final canvas = Canvas(recorder)..scale(pixels / 1024);
      final tile = RRect.fromRectAndRadius(
        const Rect.fromLTWH(100, 100, 824, 824),
        const Radius.circular(184),
      );
      canvas.drawRRect(
        tile.shift(const Offset(0, 12)),
        Paint()
          ..color = const Color(0x260C294D)
          ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 14),
      );
      canvas.drawRRect(
        tile,
        Paint()
          ..shader = const LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [Color(0xFFF8FCFF), Color(0xFFE3F0FF)],
          ).createShader(tile.outerRect),
      );
      canvas.save();
      canvas.translate(126, 150);
      PupuPainter(
        time: 0,
        mood: PupuMood.idle,
        gaze: Offset.zero,
        press: 0,
      ).paint(canvas, const Size(772, 695));
      canvas.restore();
      final picture = recorder.endRecording();
      final image = await picture.toImage(pixels, pixels);
      final png = await image.toByteData(format: ui.ImageByteFormat.png);
      await File(
        'macos/Runner/Assets.xcassets/AppIcon.appiconset/app_icon_$pixels.png',
      ).writeAsBytes(png!.buffer.asUint8List());
      image.dispose();
      picture.dispose();
    }
  });
}
