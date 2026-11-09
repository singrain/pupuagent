import 'dart:ui' as ui;

import 'package:flutter/services.dart';

/// Shared decoded body layer; the app owns it for its lifetime.
/// Expressions and hands remain procedural so gaze/blink/press keep working.
abstract final class PupuArtwork {
  static Future<ui.Image>? _body;

  static Future<ui.Image> loadBody() => _body ??= _decodeBody();

  static Future<ui.Image> _decodeBody() async {
    final bytes = await rootBundle.load('assets/design/pupu-body.png');
    final codec = await ui.instantiateImageCodec(
      bytes.buffer.asUint8List(bytes.offsetInBytes, bytes.lengthInBytes),
    );
    try {
      return (await codec.getNextFrame()).image;
    } finally {
      codec.dispose();
    }
  }

  // The solid body bounds, excluding transparent canvas padding.
  static const bodySource = ui.Rect.fromLTWH(113, 145, 1118, 867);
}
