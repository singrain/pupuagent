// Regenerate with: scripts/flutterw test tool/generate_app_icon.dart
import 'dart:io';
import 'dart:ui' as ui;
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/pupu/pupu_artwork.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('Generate macOS icons from the approved thinking-pose artwork', () async {
    final codec = await ui.instantiateImageCodec(
      await File(PupuArtwork.stateAsset(PupuMood.think)).readAsBytes(),
    );
    final source = (await codec.getNextFrame()).image;
    codec.dispose();
    try {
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
        canvas.save();
        canvas.clipRRect(tile);
        canvas.drawRRect(
          tile,
          Paint()
            ..shader = const LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [Color(0xFFFFFCF7), Color(0xFFF6F1E9)],
            ).createShader(tile.outerRect),
        );
        canvas.drawOval(
          const Rect.fromLTWH(240, 760, 550, 24),
          Paint()
            ..color = const Color(0x201B3B58)
            ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 12),
        );
        canvas.drawImageRect(
          source,
          Rect.fromLTWH(
            0,
            0,
            source.width.toDouble(),
            source.height.toDouble(),
          ),
          const Rect.fromLTWH(100, 178, 824, 618),
          Paint()..filterQuality = FilterQuality.high,
        );
        canvas.restore();
        final picture = recorder.endRecording();
        final image = await picture.toImage(pixels, pixels);
        final png = await image.toByteData(format: ui.ImageByteFormat.png);
        await File(
          'macos/Runner/Assets.xcassets/AppIcon.appiconset/app_icon_$pixels.png',
        ).writeAsBytes(png!.buffer.asUint8List());
        if (pixels == 1024) {
          await File('assets/design/pupu-icon-source.png')
              .writeAsBytes(png.buffer.asUint8List());
        }
        if ([32, 256, 512].contains(pixels)) {
          final webName = pixels == 32 ? 'favicon-32.png' : 'icon-$pixels.png';
          await File('harness/remote-web/$webName')
              .writeAsBytes(png.buffer.asUint8List());
          if (pixels == 256) {
            await File('harness/remote-web/apple-touch-icon.png')
                .writeAsBytes(png.buffer.asUint8List());
          }
          if (pixels == 32) {
            final bytes = png.buffer.asUint8List();
            final header = ByteData(22)
              ..setUint16(2, 1, Endian.little)
              ..setUint16(4, 1, Endian.little)
              ..setUint8(6, 32)
              ..setUint8(7, 32)
              ..setUint16(10, 1, Endian.little)
              ..setUint16(12, 32, Endian.little)
              ..setUint32(14, bytes.length, Endian.little)
              ..setUint32(18, 22, Endian.little);
            await File('harness/remote-web/favicon.ico')
                .writeAsBytes([...header.buffer.asUint8List(), ...bytes]);
          }
        }
        image.dispose();
        picture.dispose();
      }
      // The web avatar is the same original thinking cutout as the desktop.
      await File('harness/remote-web/pupu.png').writeAsBytes(
        await File(PupuArtwork.stateAsset(PupuMood.think)).readAsBytes(),
      );
    } finally {
      source.dispose();
    }
  });
}
