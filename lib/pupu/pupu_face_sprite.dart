import 'dart:ui' as ui;

import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import 'pupu_artwork.dart';

/// Original interior texture, clipped by a smooth native cubic silhouette.
/// Eye movement and an idle yawn use the original face landmarks.
/// Adjacent pixels from the SAME image restore the tiny covered skin region.
/// No alternate body, new face proportions or replacement eye design.
class PupuFaceSprite extends StatelessWidget {
  const PupuFaceSprite({
    super.key,
    required this.mood,
    required this.size,
    required this.look,
    required this.blink,
    this.yawn = 0,
    this.artworkKey,
  });
  final PupuMood mood;
  final Size size;
  final Offset look;
  final double blink, yawn;
  final String? artworkKey;

  @override
  Widget build(BuildContext context) {
    final key = artworkKey ?? mood.name;
    final cached = PupuArtwork.loadedArtwork(key);
    if (cached != null) {
      return CustomPaint(
        size: size,
        painter: PupuFacePainter(
          image: cached,
          artworkKey: key,
          outline: PupuArtwork.outlineForArtwork(key),
          mood: mood,
          look: look,
          blink: blink,
          yawn: yawn,
        ),
      );
    }
    return FutureBuilder<ui.Image>(
      future: PupuArtwork.loadArtwork(key),
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done ||
            !snapshot.hasData) {
          return Image.asset(
            PupuArtwork.artworkAsset(key),
            width: size.width,
            height: size.height,
            fit: BoxFit.contain,
            gaplessPlayback: true,
          );
        }
        return CustomPaint(
          size: size,
          painter: PupuFacePainter(
            image: snapshot.data!,
            artworkKey: key,
            outline: PupuArtwork.outlineForArtwork(key),
            mood: mood,
            look: look,
            blink: blink,
            yawn: yawn,
          ),
        );
      },
    );
  }
}

class PupuFacePainter extends CustomPainter {
  const PupuFacePainter({
    required this.image,
    required this.outline,
    required this.mood,
    required this.look,
    required this.blink,
    this.yawn = 0,
    this.artworkKey,
  });
  final ui.Image image;
  final ui.Path outline;
  final PupuMood mood;
  final Offset look;
  final double blink, yawn;
  final String? artworkKey;

  static List<Rect> eyesFor(PupuMood mood) =>
      PupuArtwork.eyesForArtwork(mood.name);

  @override
  void paint(Canvas canvas, Size size) {
    final fitted = applyBoxFit(BoxFit.contain, const Size(480, 360), size);
    final dst = Alignment.center.inscribe(
      fitted.destination,
      Offset.zero & size,
    );
    final paint = Paint()..filterQuality = FilterQuality.high;
    canvas.save();
    canvas.translate(dst.left, dst.top);
    canvas.scale(dst.width / 480, dst.height / 360);
    // Native cubic clipping creates the final edge at the actual screen scale.
    // The texture has opaque bleed, so old pixel alpha cannot reintroduce spikes.
    canvas.clipPath(outline, doAntiAlias: true);
    canvas.drawImage(image, Offset.zero, paint);
    if (yawn > 0 && mood == PupuMood.sleep && artworkKey == 'sleep') {
      // Open the middle of the sleepy smile on the registered 480×360 texture.
      canvas.drawOval(
        Rect.fromCenter(
          center: const Offset(241, 166),
          width: 25 * yawn,
          height: 23 * yawn,
        ),
        Paint()..color = const Color(0xFF051D39),
      );
    }
    if (look.distance > .01 || blink > .001) {
      for (final eye in PupuArtwork.eyesForArtwork(artworkKey ?? mood.name)) {
        final cover = eye.inflate(3);
        canvas.save();
        canvas.clipPath(Path()..addOval(cover));
        // A narrow strip immediately beside the eye carries the original
        // vertical light/shade variation. No painted-over face color is used.
        canvas.drawImageRect(
          image,
          Rect.fromLTRB(eye.left - 12, cover.top, eye.left - 4, cover.bottom),
          cover,
          paint,
        );
        canvas.restore();
        final height = (eye.height + 2) * (1 - blink * .94);
        canvas.drawImageRect(
          image,
          eye.inflate(1),
          Rect.fromCenter(
            center: eye.center + look,
            width: eye.width + 2,
            height: height,
          ),
          paint,
        );
      }
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(covariant PupuFacePainter old) =>
      image != old.image ||
      artworkKey != old.artworkKey ||
      outline != old.outline ||
      mood != old.mood ||
      look != old.look ||
      yawn != old.yawn ||
      blink != old.blink;
}
