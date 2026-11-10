import 'dart:ui' as ui;

import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/pupu/pupu_artwork.dart';
import 'package:pupu/pupu/pupu_face_sprite.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('native contours stay closed, protect the face and antialias at screen scale', () async {
    for (final key in [...PupuMood.values.map((m) => m.name), 'working']) {
      final mood = key == 'working'
          ? PupuMood.think
          : PupuMood.values.byName(key);
      final texture = await PupuArtwork.loadArtwork(key);
      final outline = PupuArtwork.outlineForArtwork(key);
      for (final point in PupuArtwork.protectedForArtwork(key)) {
        expect(outline.contains(point), isTrue);
      }
      expect(outline.computeMetrics().single.isClosed, isTrue);
      for (final eye in PupuArtwork.eyesForArtwork(key)) {
        for (final point in [
          eye.topLeft,
          eye.topRight,
          eye.bottomLeft,
          eye.bottomRight,
        ]) {
          expect(outline.contains(point), isTrue);
        }
      }
      for (final ratio in [1, 2]) {
        final recorder = ui.PictureRecorder();
        PupuFacePainter(
          image: texture,
          artworkKey: key,
          outline: outline,
          mood: mood,
          look: const ui.Offset(3, -2),
          blink: .4,
        ).paint(ui.Canvas(recorder), ui.Size(140.0 * ratio, 126.0 * ratio));
        final picture = recorder.endRecording();
        final image = await picture.toImage(140 * ratio, 126 * ratio);
        final bytes = (await image.toByteData(
          format: ui.ImageByteFormat.rawRgba,
        ))!;
        expect(
          bytes.getUint8(3),
          0,
        ); // Opaque texture must not leak past the curve.
        expect(
          bytes.getUint8(((63 * ratio) * (140 * ratio) + 70 * ratio) * 4 + 3),
          255,
        );
        var fractional = 0;
        for (var index = 3; index < bytes.lengthInBytes; index += 4) {
          final alpha = bytes.getUint8(index);
          if (alpha > 0 && alpha < 255) fractional++;
        }
        expect(fractional, greaterThan(0));
        image.dispose();
        picture.dispose();
      }
    }
  });
}
