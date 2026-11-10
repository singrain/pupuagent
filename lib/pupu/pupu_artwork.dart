import 'dart:ui' as ui;
import 'dart:convert';

import 'package:flutter/services.dart';

import '../agent/companion_harness.dart';

/// One approved character family. Images, outlines and facial landmarks share
/// the same registration and are decoded once for the app lifetime.
abstract final class PupuArtwork {
  static final Map<String, Future<ui.Image>> _decoded = {};
  static final Map<String, ui.Image> _images = {};
  static final Map<String, ui.Path> _outlines = {};
  static final Map<String, List<ui.Rect>> _eyes = {};
  static final Map<String, List<ui.Offset>> _protected = {};
  static Future<void>? _outlineLoad;

  static ui.Path outlineFor(PupuMood mood) => outlineForArtwork(mood.name);
  static ui.Path outlineForArtwork(String key) => _outlines[key]!;
  static List<ui.Rect> eyesForArtwork(String key) => _eyes[key] ?? const [];
  static List<ui.Offset> protectedForArtwork(String key) =>
      _protected[key] ?? const [];
  static ui.Image? loadedState(PupuMood mood) => loadedArtwork(mood.name);
  static ui.Image? loadedArtwork(String key) => _images[key];
  static Future<ui.Image> loadState(PupuMood mood) => loadArtwork(mood.name);
  static String stateAsset(PupuMood mood) => artworkAsset(mood.name);
  static String artworkAsset(String key) =>
      'assets/design/pupu-states/$key.png';
  static String textureAsset(String key) =>
      'assets/design/pupu-states/$key-texture.png';

  static Future<void> _loadOutlines() => _outlineLoad ??= (() async {
    final data = jsonDecode(
      await rootBundle.loadString('assets/design/pupu-states/contours.json'),
    ) as Map<String, dynamic>;
    for (final item in data.entries) {
      final entry = item.value as Map<String, dynamic>;
      final start = (entry['start'] as List).cast<num>();
      final path = ui.Path()..moveTo(start[0].toDouble(), start[1].toDouble());
      for (final curve in entry['curves'] as List) {
        final c = (curve as List).cast<num>();
        path.cubicTo(
          c[0].toDouble(),
          c[1].toDouble(),
          c[2].toDouble(),
          c[3].toDouble(),
          c[4].toDouble(),
          c[5].toDouble(),
        );
      }
      _outlines[item.key] = path..close();
      _eyes[item.key] = [
        for (final rect in entry['eyes'] as List)
          ui.Rect.fromLTRB(
            (rect[0] as num).toDouble(),
            (rect[1] as num).toDouble(),
            (rect[2] as num).toDouble(),
            (rect[3] as num).toDouble(),
          ),
      ];
      _protected[item.key] = [
        for (final point in entry['protectedPoints'] as List)
          ui.Offset((point[0] as num).toDouble(), (point[1] as num).toDouble()),
      ];
    }
  })();

  static Future<ui.Image> loadArtwork(String key) =>
      _decoded.putIfAbsent(key, () async {
        await _loadOutlines();
        final bytes = await rootBundle.load(textureAsset(key));
        final codec = await ui.instantiateImageCodec(
          bytes.buffer.asUint8List(bytes.offsetInBytes, bytes.lengthInBytes),
        );
        try {
          final image = (await codec.getNextFrame()).image;
          _images[key] = image;
          return image;
        } finally {
          codec.dispose();
        }
      });
}
